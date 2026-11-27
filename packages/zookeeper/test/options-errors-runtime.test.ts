import { background, deadlineExceeded, withCancelCause, type Context } from "@go-like/core/context"
import { expect, test } from "bun:test"

import {
  boundaryError,
  isNoNode,
  isNotEmpty,
  isRetryable,
  newAuthenticationError,
  newOperationError
} from "../src/registry/errors"
import {
  captureOptions,
  clientOptions,
  operationOptions,
  zookeeperAddress,
  zookeeperRoot
} from "../src/registry/options"
import {
  completion,
  contextFailure,
  operationLease,
  signalFailure,
  waitForSignal
} from "../src/registry/runtime"
import { fakeZookeeper } from "./helpers"
import type { ZookeeperClientFactory, ZookeeperRegistryOptions } from "../src/registry/index"

/** Supplies the required client when a case is testing another option. */
function withClient(value: unknown, factory: ZookeeperClientFactory) {
  if (value === null || typeof value !== "object") return captureOptions(value as never)
  const record = value as { client?: ZookeeperClientFactory }
  const client = Object.hasOwn(record, "client") ? record.client : factory
  return captureOptions({
    ...(value as ZookeeperRegistryOptions),
    client: client as ZookeeperClientFactory
  })
}

test("ZooKeeper options validate addresses, roots, credentials, and bounded controls", () => {
  const factory = fakeZookeeper().factory
  expect(zookeeperAddress("localhost")).toBe("localhost")
  expect(zookeeperAddress("zk.example:02181")).toBe("zk.example:2181")
  for (const value of ["", "a,b", "host/path", "user@host", "host name", "x".repeat(513)]) {
    expect(() => zookeeperAddress(value)).toThrow("credentials-free")
  }
  expect(() => zookeeperAddress("bad!host:2181")).toThrow("host is invalid")
  for (const value of ["host:", "host:no", "host:0", "host:65536"]) {
    expect(() => zookeeperAddress(value)).toThrow("port is invalid")
  }
  expect(zookeeperRoot("/go-like/registry")).toBe("/go-like/registry")
  for (const value of ["/", "relative", "/tail/", "/two//parts", "/bad\u0000path"]) {
    expect(() => zookeeperRoot(value)).toThrow("absolute non-root")
  }
  expect(() => zookeeperRoot("/a/../b")).toThrow("relative path")
  expect(() => withClient(null as never, factory)).toThrow("must be an object")
  expect(() => withClient({ address: "fake:2181", auth: null as never }, factory)).toThrow(
    "auth must be an object"
  )
  expect(() =>
    withClient({ address: "fake:2181", auth: { scheme: "bad scheme", credential: "x" } }, factory)
  ).toThrow("scheme is invalid")
  expect(() =>
    withClient(
      { address: "fake:2181", auth: { scheme: "digest", credential: 1 as never } },
      factory
    )
  ).toThrow("string or Uint8Array")
  expect(() =>
    withClient({ address: "fake:2181", auth: { scheme: "digest", credential: "" } }, factory)
  ).toThrow("byte length")
  expect(() => withClient({ address: "fake:2181", acl: "creator" }, factory)).toThrow(
    "requires authentication"
  )
  expect(() => withClient({ address: "fake:2181", acl: "private" as never }, factory)).toThrow(
    "acl must be open or creator"
  )
  expect(() => withClient({ address: "fake:2181", client: 1 as never }, factory)).toThrow(
    "must be callable"
  )
  for (const options of [
    { sessionTimeoutMs: 1 },
    { spinDelayMs: 0 },
    { retries: -1 },
    { retryInitialMs: 0 },
    { retryInitialMs: 10, retryMaximumMs: 9 },
    { reconcileIntervalMs: 99 },
    { watchBufferSize: 0 },
    { watchBufferSize: 4_097 }
  ]) {
    expect(() => withClient({ address: "fake:2181", ...options }, factory)).toThrow(
      "must be an integer"
    )
  }
  const credential = new Uint8Array([1, 2, 3])
  const captured = withClient(
    {
      address: "fake:2181",
      root: "/custom",
      auth: { scheme: "digest", credential },
      acl: "creator",
      client: factory
    },
    factory
  )
  credential[0] = 9
  const scoped = operationOptions(captured, captured.common)
  expect(scoped.connectionString).toBe("fake:2181")
  expect(clientOptions(scoped).auth?.credential).toEqual(new Uint8Array([1, 2, 3]))
  expect(() => operationOptions(captured, captured.common, 0)).toThrow("operation timeoutMs")
})

test("errors and runtime helpers preserve stable identities and Context causes", async () => {
  const operation = newOperationError("children", -101, true)
  expect(operation).toMatchObject({
    code: "GO_LIKE_ZOOKEEPER_OPERATION",
    operation: "children",
    nativeCode: -101,
    retryable: true
  })
  expect(newAuthenticationError()).toMatchObject({
    code: "GO_LIKE_ZOOKEEPER_AUTHENTICATION"
  })
  expect(boundaryError("hidden", "safe").message).toBe("safe")
  expect(boundaryError(operation, "safe")).toBe(operation)
  expect(isRetryable(operation)).toBe(true)
  expect(isNoNode(operation)).toBe(true)
  expect(isNotEmpty(newOperationError("remove", -111, false))).toBe(true)

  const [ctx, cancel] = withCancelCause(background())
  const exact = new Error("exact")
  const lease = operationLease(ctx, null, 10_000)
  cancel(exact)
  expect(lease.signal.reason).toBe(exact)
  expect(contextFailure(ctx)).toBe(exact)
  expect(signalFailure(lease.signal, "fallback")).toBe(exact)
  lease.release()

  const owner = new AbortController()
  const ownedLease = operationLease(background(), owner.signal, 10_000)
  owner.abort(exact)
  expect(ownedLease.signal.reason).toBe(exact)
  ownedLease.release()

  const deadlineLease = operationLease(background(), null, 1)
  await Bun.sleep(5)
  expect(deadlineLease.signal.reason).toBe(deadlineExceeded)
  deadlineLease.release()

  const controller = new AbortController()
  const wait = waitForSignal(controller.signal, 10_000)
  controller.abort(exact)
  await expect(wait).rejects.toBe(exact)
  await expect(waitForSignal(new AbortController().signal, 1)).resolves.toBeUndefined()

  const terminal = completion()
  terminal.resolve()
  await terminal.promise
})

/** Counts abort subscriptions forwarded to one caller-owned signal. */
function countingAbortSignal(signal: AbortSignal): {
  readonly signal: AbortSignal
  added: number
  removed: number
} {
  const tracked = { signal: signal as AbortSignal, added: 0, removed: 0 }
  tracked.signal = {
    get aborted() {
      return signal.aborted
    },
    get reason() {
      return signal.reason
    },
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions
    ): void {
      if (type === "abort") tracked.added += 1
      if (options === undefined) signal.addEventListener(type, listener)
      else signal.addEventListener(type, listener, options)
    },
    removeEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions
    ): void {
      if (type === "abort") tracked.removed += 1
      if (options === undefined) signal.removeEventListener(type, listener)
      else signal.removeEventListener(type, listener, options)
    }
  } as AbortSignal
  return tracked
}

/** Exposes one signal through the Context methods operationLease reads. */
function contextForSignal(signal: AbortSignal): Context {
  return {
    deadline(): readonly [Date, boolean] {
      return [new Date(0), false]
    },
    done() {
      return signal
    },
    err() {
      return null
    },
    value() {
      return null
    }
  }
}

test("operationLease release removes linked abort listeners and the operation timer", async () => {
  const caller = new AbortController()
  const owner = new AbortController()
  const trackedCaller = countingAbortSignal(caller.signal)
  const trackedOwner = countingAbortSignal(owner.signal)
  const timeoutMs = 20
  const lease = operationLease(
    contextForSignal(trackedCaller.signal),
    trackedOwner.signal,
    timeoutMs
  )

  expect(trackedCaller.added).toBe(1)
  expect(trackedOwner.added).toBe(1)
  lease.release()
  expect(trackedCaller.removed).toBe(1)
  expect(trackedOwner.removed).toBe(1)

  const late = new Error("late cancellation")
  caller.abort(late)
  owner.abort(late)
  expect(lease.signal.aborted).toBe(false)

  const deadline = performance.now() + timeoutMs * 10
  while (performance.now() < deadline) {
    if (lease.signal.aborted) break
    await Bun.sleep(10)
  }
  expect(lease.signal.aborted).toBe(false)
})
