import { expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import {
  ExampleProbeFile,
  loadExampleProbe,
  matchExampleProbe,
  parseExampleProbe,
  probeRequestInit
} from "../e2e/example-probe"

const valid = {
  method: "POST",
  path: "/v1/orders",
  headers: { "x-token": "t" },
  body: { sku: "a" },
  status: 201,
  json: { id: "o-1", lines: [{ sku: "a" }] }
}

test("parses a probe and fills the defaults", () => {
  expect(parseExampleProbe({ path: "/users/42", status: 200, json: { id: "42" } }, "x")).toEqual({
    method: "GET",
    path: "/users/42",
    headers: {},
    status: 200,
    json: { id: "42" }
  })
  expect(parseExampleProbe(valid, "x")).toMatchObject(valid)
})

test("rejects a probe that cannot prove a mounted business handler", () => {
  const cases: readonly (readonly [string, unknown])[] = [
    ["x: probe must be a JSON object", []],
    ["x: unknown key extra", { ...valid, extra: 1 }],
    ["x: method must be one of GET, POST, PUT, PATCH, DELETE", { ...valid, method: "TRACE" }],
    ["x: path must be a string that starts with a single /", { ...valid, path: "users" }],
    ["x: path must be a string that starts with a single /", { ...valid, path: "//host.test/x" }],
    ["x: headers must be an object of strings", { ...valid, headers: { a: 1 } }],
    ["x: GET probe cannot carry a body", { ...valid, method: "GET" }],
    ["x: status must be an integer in 200..299", { ...valid, status: 404 }],
    ["x: status must be an integer in 200..299", { ...valid, status: "200" }],
    ["x: json is required", { ...valid, json: undefined }],
    ["x: json must be an object or an array", { ...valid, json: "ok" }],
    ["x: json must not be empty", { ...valid, json: {} }],
    ["x: json must not be empty", { ...valid, json: [] }]
  ]
  for (const [message, value] of cases) {
    expect(() => parseExampleProbe(value, "x"), message).toThrow(message)
  }
})

test("builds the request of a probe", () => {
  expect(
    probeRequestInit(parseExampleProbe({ path: "/a", status: 200, json: { a: 1 } }, "x"))
  ).toEqual({
    method: "GET",
    headers: {}
  })
  expect(probeRequestInit(parseExampleProbe(valid, "x"))).toEqual({
    method: "POST",
    headers: { "x-token": "t", "content-type": "application/json" },
    body: '{"sku":"a"}'
  })
  const own = parseExampleProbe(
    { ...valid, headers: { "Content-Type": "application/vnd.x+json" } },
    "x"
  )
  expect(probeRequestInit(own).headers).toEqual({ "Content-Type": "application/vnd.x+json" })
})

test("matches a response that contains the expected subset and ignores extra fields", () => {
  const probe = parseExampleProbe(valid, "x")
  const body = JSON.stringify({ id: "o-1", at: 1, lines: [{ sku: "a", qty: 2 }], extra: true })
  expect(matchExampleProbe(probe, 201, body)).toBeNull()
})

test("reports why a response does not satisfy the probe", () => {
  const probe = parseExampleProbe(valid, "x")
  const mismatches: readonly (readonly [number, string, string])[] = [
    [200, '{"id":"o-1"}', "HTTP 200, expected 201"],
    [201, "ok", "response is not JSON"],
    [201, '{"ok":true}', "$.id is missing"],
    [201, '{"id":"o-2","lines":[{"sku":"a"}]}', '$.id is "o-2", expected "o-1"'],
    [201, '{"id":"o-1","lines":[]}', "$.lines has 0 items, expected 1"],
    [201, '{"id":"o-1","lines":{}}', "$.lines is not an array"],
    [201, '{"id":"o-1","lines":[{"sku":"b"}]}', '$.lines[0].sku is "b", expected "a"'],
    [201, '["o-1"]', "$ is not an object"]
  ]
  for (const [status, body, message] of mismatches) {
    expect(matchExampleProbe(probe, status, body), body).toContain(message)
  }
})

test("replaces now placeholders in a request body with timestamps relative to the send time", () => {
  const probe = parseExampleProbe(
    {
      method: "POST",
      path: "/v1/readings",
      body: { observedAt: { $now: -1_000 }, window: [{ $now: 0 }, { $now: 60_000 }], keep: 7 },
      status: 200,
      json: { accepted: true }
    },
    "x"
  )
  expect(JSON.parse(probeRequestInit(probe, 1_000_000).body ?? "")).toEqual({
    observedAt: 999_000,
    window: [1_000_000, 1_060_000],
    keep: 7
  })
  const later = JSON.parse(probeRequestInit(probe, 2_000_000).body ?? "")
  expect(later.observedAt).toBe(1_999_000)
})

test("rejects a now placeholder that is malformed or outside the request body", () => {
  const base = { method: "POST", path: "/a", status: 200, json: { a: 1 } }
  const cases: readonly (readonly [string, unknown])[] = [
    ["body.at must be exactly", { ...base, body: { at: { $now: "x" } } }],
    ["body.at must be exactly", { ...base, body: { at: { $now: 1.5 } } }],
    ["body.at must be exactly", { ...base, body: { at: { $now: 1, extra: 2 } } }],
    ["body.at.$soon is an unknown placeholder", { ...base, body: { at: { $soon: 1 } } }],
    ["json.at uses $now, which is only allowed in body", { ...base, json: { at: { $now: 0 } } }]
  ]
  for (const [message, value] of cases) {
    expect(() => parseExampleProbe(value, "x"), message).toThrow(message)
  }
})

// The E2E README defines this contract: the shared scenario proves, with one business request, that
// an example's composition root mounted its handler, and ADR 0002 item 7 makes E2E the only proof
// of `src/main.ts`. A missing probe fails the scenario, and an unused probe misleads readers.
test("every example on the shared E2E scenario has a valid probe and no other example has one", async () => {
  const root = resolve(import.meta.dir, "..")
  const shared: string[] = []
  const withProbe: string[] = []
  for (const name of readdirSync(join(root, "examples")).sort()) {
    const directory = join(root, "examples", name)
    if (!existsSync(join(directory, "package.json"))) continue
    const manifest: { scripts?: Record<string, string> } = JSON.parse(
      readFileSync(join(directory, "package.json"), "utf8")
    )
    if ((manifest.scripts?.["test:e2e"] ?? "").includes("../../e2e/example.ts")) shared.push(name)
    if (existsSync(join(directory, ExampleProbeFile))) withProbe.push(name)
  }
  expect(shared.length).toBeGreaterThan(0)
  expect(shared.filter((name) => !withProbe.includes(name))).toEqual([])
  expect(withProbe.filter((name) => !shared.includes(name))).toEqual([])
  for (const name of shared) {
    await expect(loadExampleProbe(join(root, "examples", name), name)).resolves.toBeDefined()
  }
})
