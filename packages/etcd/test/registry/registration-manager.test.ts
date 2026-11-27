import { background, withCancelCause } from "@go-like/core/context"
import type { ServiceInstance } from "@go-like/core/registry"
import { expect, test } from "bun:test"

import { encodeRecord } from "../../src/registry/codec"
import { newEtcdClient } from "../../src/index"
import { captureOptions, operationOptions } from "../../src/registry/options"
import { newRegistrationManager } from "../../src/registry/registration"
import { fakeEtcd } from "./helpers"
import type { Fetch } from "@go-like/core/fetch"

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

/** Captures long-lived registration options without starting test-time heartbeats. */
function registrationOptions(fetch: Fetch) {
  const provider = captureOptions(newEtcdClient({ fetch, address: "https://etcd.example" }), {
    ttlMs: 86_400_000
  })
  return operationOptions(provider, provider.common)
}

test("failed registrations release many distinct identity serializers", async () => {
  const etcd = fakeEtcd()
  const started = Promise.withResolvers<void>()
  const proceed = Promise.withResolvers<void>()
  let transactions = 0
  const fetch: Fetch = async function rejectedTransaction(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/v3/kv/txn") {
      transactions += 1
      if (transactions === 1) {
        started.resolve()
        await proceed.promise
      }
      return new Response(null, { status: 403 })
    }
    return etcd.fetch(request)
  }
  const registrations = newRegistrationManager()
  const options = registrationOptions(fetch)
  const first = registrations.register(background(), instance("failed-0", "orders-0"), options)

  await started.promise
  expect(registrations.identityCount()).toBe(1)
  proceed.resolve()
  await expect(first).rejects.toMatchObject({ code: "GO_LIKE_ETCD_HTTP", status: 403 })
  for (let index = 1; index < 32; index += 1) {
    await expect(
      registrations.register(background(), instance(`failed-${index}`, `orders-${index}`), options)
    ).rejects.toMatchObject({ code: "GO_LIKE_ETCD_HTTP", status: 403 })
  }
  expect(registrations.identityCount()).toBe(0)
})

test("unknown deregistrations release many distinct identity serializers", async () => {
  const etcd = fakeEtcd()
  const started = Promise.withResolvers<void>()
  const proceed = Promise.withResolvers<void>()
  let held = true
  const fetch: Fetch = async function heldTransaction(request: Request): Promise<Response> {
    if (held && new URL(request.url).pathname === "/v3/kv/txn") {
      held = false
      started.resolve()
      await proceed.promise
    }
    return etcd.fetch(request)
  }
  const registrations = newRegistrationManager()
  const options = registrationOptions(fetch)
  const first = registrations.deregister(background(), instance("unknown-0", "orders-0"), options)

  await started.promise
  expect(registrations.identityCount()).toBe(1)
  proceed.resolve()
  await first
  for (let index = 1; index < 32; index += 1) {
    await registrations.deregister(
      background(),
      instance(`unknown-${index}`, `orders-${index}`),
      options
    )
  }
  expect(registrations.identityCount()).toBe(0)
})

test("successful registration churn releases every identity serializer", async () => {
  const etcd = fakeEtcd()
  const registrations = newRegistrationManager()
  const options = registrationOptions(etcd.fetch)

  for (let index = 0; index < 32; index += 1) {
    const value = instance(`churn-${index}`, `orders-${index}`)
    await registrations.register(background(), value, options)
    if (index === 0) expect(registrations.identityCount()).toBe(1)
    await registrations.deregister(background(), value, options)
  }
  expect(etcd.keys()).toEqual([])
  expect(registrations.identityCount()).toBe(0)
})

test("queued same-identity replacement preserves rollback, FIFO, and generation ownership", async () => {
  const etcd = fakeEtcd()
  const deregisterStarted = Promise.withResolvers<void>()
  const continueDeregister = Promise.withResolvers<void>()
  let cancelReplacement: ((error: Error) => void) | null = null
  let holdDeregister = false
  let deregisterHeld = false
  let recordQueue = false
  let grantsWhileDeregisterHeld = 0
  const protocol: string[] = []
  const fetch: Fetch = async function controlledTransaction(request: Request): Promise<Response> {
    const pathname = new URL(request.url).pathname
    const transaction = pathname === "/v3/kv/txn"
    if (pathname === "/v3/lease/grant" && recordQueue) {
      protocol.push("grant")
      if (deregisterHeld) grantsWhileDeregisterHeld += 1
    }
    if (holdDeregister && transaction) {
      holdDeregister = false
      recordQueue = true
      deregisterHeld = true
      deregisterStarted.resolve()
      await continueDeregister.promise
      deregisterHeld = false
      protocol.push("deregister")
    } else if (recordQueue && transaction) {
      const body = await request.clone().text()
      protocol.push(body.includes("request_delete_range") ? "delete" : "publish")
    }
    const response = await etcd.fetch(request)
    if (cancelReplacement !== null && transaction) {
      const cancel = cancelReplacement
      cancelReplacement = null
      cancel(new Error("replacement canceled after publish"))
    }
    return response
  }
  const registrations = newRegistrationManager()
  const options = registrationOptions(fetch)
  const initial = instance("one")
  const updated = instance("two")
  const initialWire = await encodeRecord(options.prefix, initial)
  const updatedWire = await encodeRecord(options.prefix, updated)
  await registrations.register(background(), initial, options)
  expect(registrations.identityCount()).toBe(1)

  const caller = withCancelCause(background())
  const failure = new Error("replacement canceled after publish")
  cancelReplacement = caller[1]
  await expect(registrations.register(caller[0], updated, options)).rejects.toMatchObject({
    message: failure.message
  })
  expect(etcd.entry(initialWire.key)?.value).toBe(initialWire.value)

  holdDeregister = true
  const deregistration = registrations.deregister(background(), initial, options)
  await deregisterStarted.promise
  const replacement = registrations.register(background(), updated, options)
  expect(etcd.entry(initialWire.key)?.value).toBe(initialWire.value)
  expect(registrations.identityCount()).toBe(1)
  await Bun.sleep(50)
  expect(grantsWhileDeregisterHeld).toBe(0)
  expect(etcd.entry(initialWire.key)?.value).toBe(initialWire.value)

  continueDeregister.resolve()
  await Promise.all([deregistration, replacement])
  expect(etcd.entry(updatedWire.key)?.value).toBe(updatedWire.value)
  expect(protocol[0]).toBe("deregister")
  const grantAt = protocol.indexOf("grant")
  const publishAt = protocol.indexOf("publish")
  expect(grantAt).toBeGreaterThan(protocol.indexOf("deregister"))
  expect(publishAt).toBeGreaterThan(grantAt)
  expect(registrations.identityCount()).toBe(1)

  await registrations.deregister(background(), updated, options)
  expect(etcd.keys()).toEqual([])
  expect(registrations.identityCount()).toBe(0)
})

test("a rejected publish revokes the private lease granted for that attempt", async () => {
  const etcd = fakeEtcd()
  etcd.failNext("/v3/kv/txn", 403)
  const registrations = newRegistrationManager()
  const value = instance("rejected")
  const options = registrationOptions(etcd.fetch)

  try {
    await expect(registrations.register(background(), value, options)).rejects.toMatchObject({
      code: "GO_LIKE_ETCD_HTTP",
      status: 403
    })
    expect(etcd.keys()).toEqual([])
    expect(etcd.leaseIds()).toEqual([])
    expect(etcd.revokedLeases()).toEqual(["100"])
  } finally {
    await registrations.deregister(background(), value, options)
  }
})

test("a successful replacement revokes the previous private lease and keeps the new one", async () => {
  const etcd = fakeEtcd()
  const registrations = newRegistrationManager()
  const options = registrationOptions(etcd.fetch)
  const initial = instance("one")
  const updated = instance("two")
  const updatedWire = await encodeRecord(options.prefix, updated)

  try {
    await registrations.register(background(), initial, options)
    expect(etcd.leaseIds()).toEqual(["100"])
    expect(etcd.revokedLeases()).toEqual([])

    await registrations.register(background(), updated, options)
    expect(etcd.entry(updatedWire.key)?.lease).toBe("101")
    expect(etcd.entry(updatedWire.key)?.value).toBe(updatedWire.value)
    expect(etcd.leaseIds()).toEqual(["101"])
    expect(etcd.revokedLeases()).toEqual(["100"])
  } finally {
    await registrations.deregister(background(), updated, options)
  }
})

test("a successful deregistration revokes the active private lease", async () => {
  const etcd = fakeEtcd()
  const registrations = newRegistrationManager()
  const options = registrationOptions(etcd.fetch)
  const value = instance("one")

  await registrations.register(background(), value, options)
  expect(etcd.leaseIds()).toEqual(["100"])
  expect(etcd.revokedLeases()).toEqual([])

  await registrations.deregister(background(), value, options)
  expect(etcd.keys()).toEqual([])
  expect(etcd.leaseIds()).toEqual([])
  expect(etcd.revokedLeases()).toEqual(["100"])
  expect(registrations.identityCount()).toBe(0)
})
