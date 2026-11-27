/// <reference lib="es2024.promise" />

import { readdir } from "node:fs/promises"

import { expect, test } from "bun:test"

import { name, newApp, resources, server } from "@go-like/core"
import { background, withCancel } from "@go-like/core/context"
import type { StoreRecord } from "@go-like/core/store"

import { newFileStore, type FileStoreHost } from "../src/store/index"
import { newNodeFileStoreHost } from "../src/store/node"
import { delay, startStore, stopStore, withTempDirectory } from "./helpers"

test("concurrent writes are serialized before atomic rename on a real filesystem", async () => {
  await withTempDirectory(async (directory) => {
    const node = newNodeFileStoreHost()
    let activeRenames = 0
    let maximumActiveRenames = 0
    const host: FileStoreHost = {
      async acquire(ctx, selected) {
        const handle = await node.acquire(ctx, selected)
        return {
          close: (closeCtx) => handle.close(closeCtx),
          read: (readCtx, name) => handle.read(readCtx, name),
          write: (writeCtx, name, bytes) => handle.write(writeCtx, name, bytes),
          remove: (removeCtx, name) => handle.remove(removeCtx, name),
          async rename(renameCtx, source, target) {
            activeRenames += 1
            maximumActiveRenames = Math.max(maximumActiveRenames, activeRenames)
            try {
              await delay(2)
              await handle.rename(renameCtx, source, target)
            } finally {
              activeRenames -= 1
            }
          }
        }
      }
    }
    const store = newFileStore(host, directory)
    const handle = await startStore(store)
    const writes: Promise<StoreRecord>[] = []
    for (let index = 0; index < 12; index += 1) {
      writes.push(
        store.write(background(), {
          key: `key/${String(index).padStart(2, "0")}`,
          value: new Uint8Array([index])
        })
      )
    }
    const records = await Promise.all(writes)
    expect(maximumActiveRenames).toBe(1)
    expect(new Set(records.map(({ revision }) => revision)).size).toBe(12)
    await stopStore(handle)

    const restarted = newFileStore(newNodeFileStoreHost(), directory)
    const restartedHandle = await startStore(restarted)
    expect((await restarted.list(background())).records).toHaveLength(12)
    await stopStore(restartedHandle)
  })
})

test("cancellation after temp write never commits and graceful stop removes the temp", async () => {
  await withTempDirectory(async (directory) => {
    const node = newNodeFileStoreHost()
    const [ctx, cancel] = withCancel(background())
    const host: FileStoreHost = {
      async acquire(startCtx, selected) {
        const handle = await node.acquire(startCtx, selected)
        return {
          close: (closeCtx) => handle.close(closeCtx),
          read: (readCtx, name) => handle.read(readCtx, name),
          async write(writeCtx, name, bytes) {
            await handle.write(writeCtx, name, bytes)
            cancel()
          },
          rename: (renameCtx, source, target) => handle.rename(renameCtx, source, target),
          remove: (removeCtx, name) => handle.remove(removeCtx, name)
        }
      }
    }
    const store = newFileStore(host, directory)
    const handle = await startStore(store)
    const failure = await store
      .write(ctx, { key: "canceled-after-temp", value: new Uint8Array([1]) })
      .catch((value: unknown) => value)
    expect(failure).toBe(ctx.err())
    await stopStore(handle)
    expect(await readdir(directory)).toEqual([])
  })
})

test("shutdown preserves ordered remove and close cleanup failures", async () => {
  const removeFailure = new Error("remove failed")
  const closeFailure = new Error("close failed")
  let removes = 0
  const host: FileStoreHost = {
    async acquire() {
      return {
        async close() {
          throw closeFailure
        },
        async read() {
          return null
        },
        async write() {},
        async rename() {},
        async remove() {
          removes += 1
          if (removes === 1) return false
          throw removeFailure
        }
      }
    }
  }
  const handle = await startStore(newFileStore(host, "controlled"))
  const failure = await handle.store.stop(background()).catch((value: unknown) => value)
  if (!(failure instanceof AggregateError)) throw new Error("expected aggregate shutdown failure")
  expect(failure.errors).toEqual([removeFailure, closeFailure])
  expect(removes).toBe(2)
  await expect(handle.running).resolves.toBeUndefined()
})

test("stop during startup drains the admitted directory before settling both calls", async () => {
  const reading = Promise.withResolvers<void>()
  const releaseRead = Promise.withResolvers<null>()
  const events: string[] = []
  const host: FileStoreHost = {
    async acquire() {
      return {
        async close() {
          events.push("close")
        },
        async read() {
          events.push("read")
          reading.resolve()
          return releaseRead.promise
        },
        async write() {},
        async rename() {},
        async remove() {
          events.push("remove")
          return false
        }
      }
    }
  }
  const store = newFileStore(host, "controlled")
  const starting = store.start(background())
  await reading.promise
  const stopping = store.stop(background())
  expect(events).toEqual(["remove", "read"])

  releaseRead.resolve(null)
  await Promise.all([starting, stopping])

  expect(events).toEqual(["remove", "read", "remove", "close"])
  await expect(store.read(background(), "key")).rejects.toMatchObject({
    operation: "read",
    state: "stopped"
  })
})

test("startup rollback preserves admitted and malformed resource cleanup failures", async () => {
  const primary = new Error("read failed")
  const closeFailure = new Error("rollback close failed")
  const admittedHost: FileStoreHost = {
    async acquire() {
      return {
        async close() {
          throw closeFailure
        },
        async read() {
          throw primary
        },
        async write() {},
        async rename() {},
        async remove() {
          return false
        }
      }
    }
  }
  const admittedFailure = await newFileStore(admittedHost, "controlled")
    .start(background())
    .catch((value: unknown) => value)
  if (!(admittedFailure instanceof AggregateError)) {
    throw new Error("expected aggregate startup failure")
  }
  expect(admittedFailure.errors).toEqual([primary, closeFailure])

  const malformedHost = {
    async acquire() {
      return {}
    }
  }
  const malformedStore = Reflect.apply(newFileStore, undefined, [malformedHost, "controlled"])
  await expect(malformedStore.start(background())).rejects.toBeInstanceOf(AggregateError)

  const nonErrorHost = {
    async acquire() {
      throw marker
    }
  }
  const marker = Object.freeze({ operation: "acquire" })
  const nonErrorStore = Reflect.apply(newFileStore, undefined, [nonErrorHost, "controlled"])
  const failure = await nonErrorStore.start(background()).catch((value: unknown) => value)
  if (!(failure instanceof Error)) throw new Error("expected startup Error")
  expect(failure).toMatchObject({
    message: "File Store startup failed"
  })
  expect(failure.cause).toBe(marker)
})

test("start resolves before a downstream server reads the store", async () => {
  await withTempDirectory(async (directory) => {
    const store = newFileStore(newNodeFileStoreHost(), directory)
    let admitted = false
    const app = newApp(
      name("file-admission"),
      resources(store),
      server({
        async start(ctx) {
          admitted = (await store.read(ctx, "missing")) === null
        },
        async stop() {}
      })
    )
    const running = app.run()
    const deadline = Date.now() + 2_000
    while (!admitted) {
      if (Date.now() > deadline) throw new Error("downstream server did not start")
      await delay(5)
    }
    await app.stop()
    await running
  })
})

test("stop drains an admitted write before releasing the directory", async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const events: string[] = []
  let released = false
  const host: FileStoreHost = {
    async acquire() {
      return {
        async close() {
          released = true
          events.push("close")
        },
        async read() {
          events.push("read")
          return null
        },
        async write() {
          events.push("write")
          entered.resolve()
          await release.promise
          if (released) throw new Error("write after directory release")
        },
        async rename() {
          if (released) throw new Error("rename after directory release")
          events.push("rename")
        },
        async remove() {
          events.push("remove")
          return false
        }
      }
    }
  }
  const store = newFileStore(host, "controlled")
  const handle = await startStore(store)
  const written = store.write(background(), { key: "admitted", value: new Uint8Array([7]) })
  await entered.promise
  const stopping = store.stop(background())
  expect(events).toEqual(["remove", "read", "write"])

  release.resolve()
  const record = await written
  await stopping
  await handle.running

  expect(record.key).toBe("admitted")
  expect(record.value).toEqual(new Uint8Array([7]))
  expect(events).toEqual(["remove", "read", "write", "rename", "remove", "close"])
  await expect(store.read(background(), "admitted")).rejects.toMatchObject({
    operation: "read",
    state: "stopped"
  })
})

test("stop preserves an admitted write failure and aggregates directory cleanup failures", async () => {
  const writeFailure = new Error("write failed")
  const removeFailure = new Error("remove failed")
  const closeFailure = new Error("close failed")
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const events: string[] = []
  let removes = 0
  let released = false
  const host: FileStoreHost = {
    async acquire() {
      return {
        async close() {
          released = true
          events.push("close")
          throw closeFailure
        },
        async read() {
          events.push("read")
          return null
        },
        async write() {
          events.push("write")
          entered.resolve()
          await release.promise
          if (released) throw new Error("write after directory release")
          events.push("write-failed")
          throw writeFailure
        },
        async rename() {
          events.push("rename")
        },
        async remove() {
          removes += 1
          events.push("remove")
          if (removes === 1) return false
          throw removeFailure
        }
      }
    }
  }
  const store = newFileStore(host, "controlled")
  await startStore(store)
  const written = store.write(background(), { key: "admitted", value: new Uint8Array([1]) })
  await entered.promise
  const writeResult = written.catch((value: unknown) => value)
  const stopResult = store.stop(background()).catch((value: unknown) => value)
  expect(events).toEqual(["remove", "read", "write"])

  release.resolve()
  expect(await writeResult).toBe(writeFailure)
  const failure = await stopResult
  if (!(failure instanceof AggregateError)) throw new Error("expected aggregate shutdown failure")
  expect(failure.errors).toEqual([removeFailure, closeFailure])
  expect(events).toEqual(["remove", "read", "write", "write-failed", "remove", "close"])
  await expect(store.read(background(), "admitted")).rejects.toMatchObject({
    operation: "read",
    state: "failed"
  })
})
