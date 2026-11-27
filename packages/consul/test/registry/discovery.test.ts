import { background, withCancelCause } from "@go-like/core/context"
import type { ServiceInstance } from "@go-like/core/registry"
import { expect, test } from "bun:test"

import { encodeRegistration } from "../../src/registry/codec"
import { newConsulRegistry } from "../../src/registry/index"
import { eventually, fakeAgent } from "./helpers"
import { newConsulClient, type ConsulClientOptions } from "../../src/index"
type ConsulFetch = ConsulClientOptions["fetch"]

/** Creates one deterministic public ServiceInstance revision. */
function instance(revision: string, id = "orders-1"): ServiceInstance {
  return {
    id,
    name: "orders",
    version: "v1",
    metadata: { revision },
    endpoints: [`http://127.0.0.1:${revision === "updated" ? 8081 : 8080}/`]
  }
}

/** Creates one provider with short deterministic blocking-query timings. */
function registry(agent = fakeAgent(), watchBufferSize = 128) {
  return newConsulRegistry(
    newConsulClient({
      fetch: agent.fetch,
      address: "https://consul.example"
    }),
    {
      waitMs: 20,
      minimumQueryIntervalMs: 2,
      retryInitialMs: 2,
      retryMaximumMs: 10,
      watchBufferSize,
      ttlMs: 2_000
    }
  )
}

/** Converts one encoded registration body to a detached health Service carrier. */
function carrier(body: string): Readonly<Record<string, unknown>> {
  const value: unknown = JSON.parse(body)
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("encoded registration body is invalid")
  }
  const record = value as Readonly<Record<string, unknown>>
  return {
    ID: record.ID,
    Service: record.Name,
    Address: record.Address,
    Port: record.Port,
    Tags: record.Tags,
    Meta: record.Meta
  }
}

/** Creates a short-timing provider around one exact Fetch boundary. */
function registryWith(fetch: ConsulFetch) {
  return newConsulRegistry(
    newConsulClient({
      fetch,
      address: "https://consul.example"
    }),
    {
      waitMs: 20,
      minimumQueryIntervalMs: 2,
      retryInitialMs: 2,
      retryMaximumMs: 10,
      ttlMs: 2_000
    }
  )
}

test("getService exposes only immutable ServiceInstance snapshots", async () => {
  const provider = registry()
  await provider.register(background(), instance("initial"))
  const services = await provider.getService(background(), "orders")
  expect(services).toEqual([instance("initial")])
  expect(Object.isFrozen(services)).toBe(true)
  expect(Object.isFrozen(services[0])).toBe(true)
  await provider.deregister(background(), instance("initial"))
})

test("watch returns only complete replacement snapshots and owns stop", async () => {
  const provider = registry()
  const watcher = await provider.watch(background(), "orders")
  expect(Object.keys(watcher).sort()).toEqual(["next", "stop"])

  await provider.register(background(), instance("initial"))
  expect(await watcher.next(background())).toEqual([instance("initial")])

  await provider.register(background(), instance("updated"))
  expect(await watcher.next(background())).toEqual([instance("updated")])

  await provider.register(background(), instance("second", "orders-2"))
  expect(await watcher.next(background())).toEqual([
    instance("updated"),
    instance("second", "orders-2")
  ])

  await provider.deregister(background(), instance("updated"))
  expect(await watcher.next(background())).toEqual([instance("second", "orders-2")])
  await provider.deregister(background(), instance("second", "orders-2"))
  expect(await watcher.next(background())).toEqual([])

  await watcher.stop(background())
  await expect(watcher.next(background())).rejects.toMatchObject({
    code: "GO_LIKE_WATCHER_STOPPED"
  })
})

test("watch first next returns an already-present complete snapshot", async () => {
  const provider = registry()
  await provider.register(background(), instance("initial"))
  const watcher = await provider.watch(background(), "orders")
  expect(await watcher.next(background())).toEqual([instance("initial")])
  await watcher.stop(background())
  await provider.deregister(background(), instance("initial"))
})

test("canceling one next abandons only that wait and preserves the watcher", async () => {
  const provider = registry()
  const watcher = await provider.watch(background(), "orders")
  const [ctx, cancel] = withCancelCause(background())
  const failure = new Error("caller abandoned next")
  const waiting = watcher.next(ctx)
  cancel(failure)
  await expect(waiting).rejects.toBe(failure)
  await provider.register(background(), instance("initial"))
  expect(await watcher.next(background())).toEqual([instance("initial")])
  await watcher.stop(background())
  await provider.deregister(background(), instance("initial"))
})

test("watch buffer overflow is a stable terminal provider error", async () => {
  const provider = registry(fakeAgent(), 1)
  const watcher = await provider.watch(background(), "orders")
  await provider.register(background(), instance("initial"))
  await eventually(async () => (await provider.getService(background(), "orders")).length === 1)
  await provider.register(background(), instance("updated"))
  await Bun.sleep(50)
  await expect(watcher.next(background())).rejects.toMatchObject({
    code: "GO_LIKE_WATCHER_OVERFLOW",
    bufferSize: 1
  })
  await watcher.stop(background())
  await provider.deregister(background(), instance("updated"))
})

test("discovery rejects invalid names, missing cursors, and unavailable queries", async () => {
  const provider = registry()
  await expect(provider.getService(background(), "")).rejects.toThrow("non-empty")
  await expect(provider.watch(background(), "")).rejects.toThrow("non-empty")

  const missingCursor = registryWith(async function queryWithoutCursor(): Promise<Response> {
    return Response.json([])
  })
  await expect(missingCursor.getService(background(), "orders")).rejects.toThrow(
    "decimal X-Consul-Index"
  )

  const unavailable = registryWith(async function unavailableQuery(): Promise<Response> {
    return new Response(null, { status: 503 })
  })
  await expect(unavailable.watch(background(), "orders")).rejects.toMatchObject({
    code: "GO_LIKE_CONSUL_HTTP",
    status: 503
  })
})

test("discovery rejects conflicting records for one logical identity", async () => {
  const first = await encodeRegistration(instance("initial"), 2_000, 60_000)
  const second = await encodeRegistration(instance("updated"), 2_000, 60_000)
  const provider = registryWith(async function conflictingHealth(): Promise<Response> {
    return Response.json([{ Service: carrier(first.body) }, { Service: carrier(second.body) }], {
      headers: { "X-Consul-Index": "1" }
    })
  })

  await expect(provider.getService(background(), "orders")).rejects.toThrow("identity collision")
})

test("watch rejects a pending caller with one terminal non-retryable failure", async () => {
  const blocked = Promise.withResolvers<Response>()
  const provider = registryWith(async function terminalWatch(request: Request): Promise<Response> {
    return new URL(request.url).searchParams.has("index")
      ? blocked.promise
      : Response.json([], { headers: { "X-Consul-Index": "1" } })
  })
  const watcher = await provider.watch(background(), "orders")
  const caller = withCancelCause(background())
  const waiting = watcher.next(caller[0])
  blocked.resolve(new Response(null, { status: 400 }))

  await expect(waiting).rejects.toMatchObject({ code: "GO_LIKE_CONSUL_HTTP", status: 400 })
  await watcher.stop(background())
})

test("watch stops cleanly while backing off a retryable failure", async () => {
  let watchCalls = 0
  const provider = registryWith(async function retryingWatch(request: Request): Promise<Response> {
    if (!new URL(request.url).searchParams.has("index")) {
      return Response.json([], { headers: { "X-Consul-Index": "1" } })
    }
    watchCalls += 1
    return new Response(null, { status: 503 })
  })
  const watcher = await provider.watch(background(), "orders")
  await eventually(() => watchCalls > 0)
  await watcher.stop(background())
})

test("watch resets a regressed Consul cursor before its next blocking query", async () => {
  const indexes: string[] = []
  const provider = registryWith(async function regressedWatch(request: Request): Promise<Response> {
    const index = new URL(request.url).searchParams.get("index")
    if (index === null) {
      return Response.json([], { headers: { "X-Consul-Index": "2" } })
    }
    indexes.push(index)
    if (index === "2") {
      return Response.json([], { headers: { "X-Consul-Index": "1" } })
    }
    return new Promise<Response>(
      /** Retains the final blocking query until watcher ownership is stopped. */
      function blocked(_resolve, reject): void {
        request.signal.addEventListener(
          "abort",
          /** Rejects with the exact watcher stop cause. */
          function aborted(): void {
            reject(request.signal.reason)
          },
          { once: true }
        )
      }
    )
  })
  const watcher = await provider.watch(background(), "orders")
  await eventually(() => indexes.includes("0"))
  expect(indexes.slice(0, 2)).toEqual(["2", "0"])
  await watcher.stop(background())
})

test("watch retries temporary failures before emitting a recovered snapshot", async () => {
  const agent = fakeAgent()
  let watchCalls = 0
  const provider = registryWith(async (request: Request) => {
    if (new URL(request.url).searchParams.has("index")) {
      watchCalls += 1
      if (watchCalls <= 2) return new Response(null, { status: 503 })
    }
    return agent.fetch(request)
  })
  const watcher = await provider.watch(background(), "orders")
  const current = instance("recovered")
  try {
    await provider.register(background(), current)
    await eventually(() => watchCalls >= 3)
    expect(await watcher.next(background())).toEqual([current])
  } finally {
    await watcher.stop(background())
    await provider.deregister(background(), current)
  }
})

for (const status of [408, 425, 429]) {
  test(`watch retries HTTP ${status} and emits the recovered snapshot`, async () => {
    const agent = fakeAgent()
    let indexed = 0
    const provider = registryWith(async function availabilityWatch(
      request: Request
    ): Promise<Response> {
      if (new URL(request.url).searchParams.has("index")) {
        indexed += 1
        if (indexed === 1) return new Response(null, { status })
      }
      return agent.fetch(request)
    })
    const watcher = await provider.watch(background(), "orders")
    const current = instance("recovered")
    try {
      await provider.register(background(), current)
      expect(await watcher.next(background())).toEqual([current])
      expect(indexed).toBeGreaterThanOrEqual(2)
    } finally {
      await watcher.stop(background())
      await provider.deregister(background(), current)
    }
  })
}

test("watch rejects HTTP 403 without retrying the blocking query", async () => {
  let indexed = 0
  const provider = registryWith(async function forbiddenWatch(request: Request): Promise<Response> {
    if (new URL(request.url).searchParams.has("index")) {
      indexed += 1
      return new Response(null, { status: 403 })
    }
    return Response.json([], { headers: { "X-Consul-Index": "1" } })
  })
  const watcher = await provider.watch(background(), "orders")
  await expect(watcher.next(background())).rejects.toMatchObject({
    code: "GO_LIKE_CONSUL_HTTP",
    status: 403
  })
  expect(indexed).toBe(1)
  await watcher.stop(background())
})

test("watch clamps a zero Consul index to one on the next blocking queries", async () => {
  const indexes: string[] = []
  const provider = registryWith(async function zeroIndexWatch(request: Request): Promise<Response> {
    const index = new URL(request.url).searchParams.get("index")
    if (index === null) {
      return Response.json([], { headers: { "X-Consul-Index": "0" } })
    }
    indexes.push(index)
    if (indexes.length < 2) {
      return Response.json([], { headers: { "X-Consul-Index": "0" } })
    }
    return new Promise<Response>(
      /** Retains the final blocking query until watcher ownership is stopped. */
      function blocked(_resolve, reject): void {
        request.signal.addEventListener(
          "abort",
          /** Rejects with the exact watcher stop cause. */
          function aborted(): void {
            reject(request.signal.reason)
          },
          { once: true }
        )
      }
    )
  })
  const watcher = await provider.watch(background(), "orders")
  try {
    await eventually(() => indexes.length >= 2)
    expect(indexes.slice(0, 2)).toEqual(["1", "1"])
  } finally {
    await watcher.stop(background())
  }
})
