import { background, withCancelCause } from "@go-like/core/context"
import type { ServiceInstance } from "@go-like/core/registry"
import { expect, test } from "bun:test"

import { newEtcdRegistry } from "../../src/registry/index"
import { eventually, fakeEtcd } from "./helpers"
import { newEtcdClient } from "../../src/index"

/** Creates one complete ServiceInstance revision. */
function instance(revision: string, id = "orders-1"): ServiceInstance {
  return {
    id,
    name: "orders",
    version: "v1",
    metadata: { revision },
    endpoints: [`http://127.0.0.1:${revision === "one" ? "8080" : "8081"}/`]
  }
}

test("failed admission revokes its provisional lease and leaves no record", async () => {
  const etcd = fakeEtcd()
  const registry = newEtcdRegistry(
    newEtcdClient({ fetch: etcd.fetch, address: "https://etcd.example" })
  )
  etcd.failNext("/v3/kv/txn", 403)
  await expect(registry.register(background(), instance("one"))).rejects.toMatchObject({
    code: "GO_LIKE_ETCD_HTTP",
    status: 403
  })
  expect(etcd.keys()).toEqual([])
})

test("failed update keeps the prior accepted immutable record", async () => {
  const etcd = fakeEtcd()
  const registry = newEtcdRegistry(
    newEtcdClient({ fetch: etcd.fetch, address: "https://etcd.example" })
  )
  await registry.register(background(), instance("one"))
  etcd.failNext("/v3/kv/txn", 403)
  await expect(registry.register(background(), instance("two"))).rejects.toMatchObject({
    code: "GO_LIKE_ETCD_HTTP",
    status: 403
  })
  expect(await registry.getService(background(), "orders")).toEqual([instance("one")])
  await registry.deregister(background(), instance("one"))
})

test("heartbeat retries availability loss and keeps private ownership alive", async () => {
  const etcd = fakeEtcd()
  const registry = newEtcdRegistry(
    newEtcdClient({
      fetch: etcd.fetch,
      address: "https://etcd.example"
    }),
    {
      retryInitialMs: 2,
      retryMaximumMs: 4,
      ttlMs: 2_000
    }
  )
  etcd.failKeepAlive(1, 503)
  etcd.failKeepAlive(2, 503)
  await registry.register(background(), instance("one"))
  await eventually(
    () =>
      etcd.requests.filter(function keepAlive(request) {
        return new URL(request.url).pathname === "/v3/lease/keepalive"
      }).length >= 3,
    3_000
  )
  expect(await registry.getService(background(), "orders")).toEqual([instance("one")])
  await registry.deregister(background(), instance("one"))
})

test("deregistering a stale value uses the locally active generation", async () => {
  const etcd = fakeEtcd()
  const registry = newEtcdRegistry(
    newEtcdClient({ fetch: etcd.fetch, address: "https://etcd.example" })
  )
  await registry.register(background(), instance("one"))
  await registry.register(background(), instance("two"))
  await registry.deregister(background(), instance("one"))
  expect(await registry.getService(background(), "orders")).toEqual([])
})

test("caller cancellation after publish restores the prior local generation", async () => {
  const etcd = fakeEtcd()
  const [ctx, cancel] = withCancelCause(background())
  const failure = new Error("registration caller canceled")
  let cancelTransaction = false
  const registry = newEtcdRegistry(
    newEtcdClient({
      fetch: async function fetch(request: Request): Promise<Response> {
        const response = await etcd.fetch(request)
        if (cancelTransaction && new URL(request.url).pathname === "/v3/kv/txn") {
          cancelTransaction = false
          cancel(failure)
        }
        return response
      },
      address: "https://etcd.example"
    })
  )
  await registry.register(background(), instance("one"))
  cancelTransaction = true
  await expect(registry.register(ctx, instance("two"))).rejects.toBe(failure)
  expect(await registry.getService(background(), "orders")).toEqual([instance("one")])
  await registry.deregister(background(), instance("one"))
})

test("caller cancellation after first publish removes its unaccepted record", async () => {
  const etcd = fakeEtcd()
  const caller = withCancelCause(background())
  const failure = new Error("first registration caller canceled")
  let cancelTransaction = true
  const registry = newEtcdRegistry(
    newEtcdClient({
      address: "https://etcd.example",
      async fetch(request: Request): Promise<Response> {
        const response = await etcd.fetch(request)
        if (cancelTransaction && new URL(request.url).pathname === "/v3/kv/txn") {
          cancelTransaction = false
          caller[1](failure)
        }
        return response
      }
    })
  )

  await expect(registry.register(caller[0], instance("one"))).rejects.toBe(failure)
  expect(etcd.keys()).toEqual([])
})

test("registration aggregates a failed cleanup after caller cancellation", async () => {
  const etcd = fakeEtcd()
  etcd.failPathCall("/v3/kv/txn", 2, 403)
  const caller = withCancelCause(background())
  const primary = new Error("registration canceled after publish")
  let cancelTransaction = true
  const registry = newEtcdRegistry(
    newEtcdClient({
      address: "https://etcd.example",
      async fetch(request: Request): Promise<Response> {
        const response = await etcd.fetch(request)
        if (cancelTransaction && new URL(request.url).pathname === "/v3/kv/txn") {
          cancelTransaction = false
          caller[1](primary)
        }
        return response
      }
    })
  )

  const failure: unknown = await registry.register(caller[0], instance("one")).catch(
    /** Captures the exact ordered rollback failure. */
    function capture(value: unknown): unknown {
      return value
    }
  )
  expect(failure).toBeInstanceOf(AggregateError)
  expect((failure as AggregateError).errors[0]).toBe(primary)
  expect((failure as AggregateError).errors[1]).toMatchObject({
    code: "GO_LIKE_ETCD_HTTP",
    status: 403
  })
  expect(etcd.keys()).toEqual([])
})

test("best-effort lease retirement cannot fail a completed deregistration", async () => {
  const etcd = fakeEtcd()
  const registry = newEtcdRegistry(
    newEtcdClient({ fetch: etcd.fetch, address: "https://etcd.example" })
  )
  await registry.register(background(), instance("one"))
  etcd.failNext("/v3/lease/revoke", 503)

  await expect(registry.deregister(background(), instance("one"))).resolves.toBeUndefined()
  expect(etcd.keys()).toEqual([])
})

test("private ownership yields when an expired identity is claimed by another publisher", async () => {
  const etcd = fakeEtcd()
  const registry = newEtcdRegistry(
    newEtcdClient({
      fetch: etcd.fetch,
      address: "https://etcd.example"
    }),
    {
      ttlMs: 2_000
    }
  )
  await registry.register(background(), instance("one"))
  const key = etcd.keys()[0]
  if (key === undefined) throw new Error("registered etcd key is missing")
  etcd.expireLeases()
  etcd.putRaw(key, "foreign")

  await eventually(
    () =>
      etcd.requests.filter(function transaction(request) {
        return new URL(request.url).pathname === "/v3/kv/txn"
      }).length >= 2,
    2_500
  )
  await registry.deregister(background(), instance("one"))
  expect(etcd.entry(key)?.value).toBe("foreign")
})

test("private ownership reports replacement when another publisher overwrites a living lease", async () => {
  const etcd = fakeEtcd()
  const notifications: { readonly error: Error; readonly service: ServiceInstance }[] = []
  const keepaliveTtls: string[] = []
  const registry = newEtcdRegistry(
    newEtcdClient({
      address: "https://etcd.example",
      async fetch(request: Request): Promise<Response> {
        const response = await etcd.fetch(request)
        if (new URL(request.url).pathname !== "/v3/lease/keepalive") return response
        const body: unknown = await response.clone().json()
        const result =
          typeof body === "object" && body !== null && !Array.isArray(body)
            ? Object.getOwnPropertyDescriptor(body, "result")?.value
            : undefined
        const ttl =
          typeof result === "object" && result !== null && !Array.isArray(result)
            ? Object.getOwnPropertyDescriptor(result, "TTL")?.value
            : undefined
        if (typeof ttl === "string") keepaliveTtls.push(ttl)
        return response
      }
    }),
    {
      ttlMs: 2_000,
      onRegistrationError(error, service): void {
        notifications.push({ error, service })
      }
    }
  )
  await registry.register(background(), instance("one"))
  const key = etcd.keys()[0]
  if (key === undefined) throw new Error("registered etcd key is missing")
  const owned = etcd.entry(key)
  if (owned === null) throw new Error("registered etcd record is missing")
  etcd.putRaw(key, owned.value)
  const foreign = etcd.entry(key)
  if (foreign === null) throw new Error("foreign etcd record is missing")

  await eventually(function replacedOrRenewed(): boolean {
    return (
      notifications.length >= 1 ||
      etcd.requests.filter(function keepalive(request) {
        return new URL(request.url).pathname === "/v3/lease/keepalive"
      }).length >= 2
    )
  }, 4_000)

  expect(
    notifications.map(function message(notification) {
      return notification.error.message
    })
  ).toEqual(["etcd registration ownership was replaced"])
  expect(notifications[0]?.service).toEqual(instance("one"))
  expect(keepaliveTtls).toEqual(["5"])
  expect(etcd.entry(key)).toMatchObject({ value: owned.value, lease: foreign.lease })
  expect(foreign.lease).not.toBe(owned.lease)
  await registry.deregister(background(), instance("one"))
})

test("private lease renewal reports retryable and terminal failures without logger ownership", async () => {
  const retryEtcd = fakeEtcd()
  const terminalEtcd = fakeEtcd()
  retryEtcd.failKeepAlive(1, 503)
  terminalEtcd.failKeepAlive(1, 403)
  const retryNotifications: Error[] = []
  const terminalNotifications: { readonly error: Error; readonly service: ServiceInstance }[] = []
  const retrying = newEtcdRegistry(
    newEtcdClient({
      fetch: retryEtcd.fetch,
      address: "https://etcd.example"
    }),
    {
      retryInitialMs: 2,
      retryMaximumMs: 4,
      ttlMs: 2_000,
      onRegistrationError(error): void {
        retryNotifications.push(error)
      }
    }
  )
  const terminal = newEtcdRegistry(
    newEtcdClient({
      fetch: terminalEtcd.fetch,
      address: "https://etcd.example"
    }),
    {
      ttlMs: 2_000,
      onRegistrationError(error, service): Promise<void> {
        terminalNotifications.push({ error, service })
        return Promise.reject(new Error("borrowed terminal observer failed"))
      }
    }
  )
  await Promise.all([
    retrying.register(background(), instance("one")),
    terminal.register(background(), instance("one"))
  ])

  await eventually(
    () =>
      retryEtcd.requests.filter(
        (request) => new URL(request.url).pathname === "/v3/lease/keepalive"
      ).length >= 2 && terminalNotifications.length === 1,
    2_500
  )
  expect(retryNotifications).toEqual([])
  expect(terminalNotifications[0]?.error).toMatchObject({
    code: "GO_LIKE_ETCD_HTTP",
    status: 403
  })
  expect(terminalNotifications[0]?.service).toEqual(instance("one"))
  expect(Object.isFrozen(terminalNotifications[0]?.service)).toBe(true)
  await Promise.all([
    retrying.deregister(background(), instance("one")),
    terminal.deregister(background(), instance("one"))
  ])
})

test("a late retryable lease renewal from a retired generation cannot notify its replacement", async () => {
  const etcd = fakeEtcd()
  const oldRenewalStarted = Promise.withResolvers<void>()
  const continueOldRenewal = Promise.withResolvers<void>()
  const notifications: ServiceInstance[] = []
  let delayedOldRenewal = false
  let oldLease: string | null = null
  const registry = newEtcdRegistry(
    newEtcdClient({
      fetch: async function generationFetch(request: Request): Promise<Response> {
        if (new URL(request.url).pathname === "/v3/lease/keepalive") {
          const body: unknown = await request.clone().json()
          const lease =
            typeof body === "object" && body !== null && !Array.isArray(body)
              ? Object.getOwnPropertyDescriptor(body, "ID")?.value
              : undefined
          if (typeof lease !== "string") throw new Error("keepalive lease ID is missing")
          if (oldLease === null) oldLease = lease
          if (lease !== oldLease) return new Response(null, { status: 403 })
          if (!delayedOldRenewal) {
            delayedOldRenewal = true
            oldRenewalStarted.resolve()
            await continueOldRenewal.promise
            return new Response(null, { status: 503 })
          }
        }
        return etcd.fetch(request)
      },
      address: "https://etcd.example"
    }),
    {
      retryInitialMs: 2,
      retryMaximumMs: 4,
      ttlMs: 2_000,
      onRegistrationError(_error, service): void {
        notifications.push(service)
      }
    }
  )
  await registry.register(background(), instance("one"))
  await oldRenewalStarted.promise

  const replacement = registry.register(background(), instance("two"))
  expect(notifications).toEqual([])
  continueOldRenewal.resolve()
  await replacement

  await eventually(() => notifications.length === 1, 2_500)
  expect(notifications).toEqual([instance("two")])
  await registry.deregister(background(), instance("two"))
})

test("private lease keepalive starts halfway through the lease ttl", async () => {
  const etcd = fakeEtcd()
  const keepaliveAt: number[] = []
  const started = { ms: 0 }
  const registry = newEtcdRegistry(
    newEtcdClient({
      address: "https://etcd.example",
      async fetch(request: Request): Promise<Response> {
        if (new URL(request.url).pathname === "/v3/lease/keepalive") {
          keepaliveAt.push(Date.now() - started.ms)
        }
        return etcd.fetch(request)
      }
    }),
    { ttlMs: 2_000 }
  )
  await registry.register(background(), instance("one"))
  started.ms = Date.now()
  try {
    await Bun.sleep(500)
    expect(keepaliveAt).toEqual([])
    await eventually(() => keepaliveAt.length >= 1, 1_400)
    expect(keepaliveAt[0]).toBeGreaterThanOrEqual(500)
    expect(await registry.getService(background(), "orders")).toEqual([instance("one")])
  } finally {
    await registry.deregister(background(), instance("one"))
  }
})
