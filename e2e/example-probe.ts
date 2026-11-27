import { resolve } from "node:path"

/** File name of the probe an example keeps in its package root. */
export const ExampleProbeFile = "e2e.probe.json"

const Methods = Object.freeze(["GET", "POST", "PUT", "PATCH", "DELETE"])
const Keys = Object.freeze(["method", "path", "headers", "body", "status", "json"])
const MaximumShownCharacters = 120
const NowKey = "$now"

/**
 * One real business request that an example's E2E sends to the running server.
 *
 * The response must be a 2xx answer whose JSON contains `json`. Requiring a non-empty subset keeps
 * a stub handler, such as one that answers `ok` to everything, from passing as the composed app.
 */
export interface ExampleProbe {
  readonly method: string
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: unknown
  readonly status: number
  readonly json: unknown
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** True when the value is the placeholder object `{"$now": <integer offset in milliseconds>}`. */
function isNowPlaceholder(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    Object.keys(value).length === 1 &&
    Object.hasOwn(value, NowKey) &&
    Number.isSafeInteger(value[NowKey])
  )
}

/** Returns where a value breaks the placeholder rules, or null. Only a request body may hold them. */
function placeholderProblem(value: unknown, allowed: boolean, path: string): string | null {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const problem = placeholderProblem(value[index], allowed, `${path}[${index}]`)
      if (problem !== null) return problem
    }
    return null
  }
  if (!isPlainObject(value)) return null
  if (Object.hasOwn(value, NowKey)) {
    if (!allowed) return `${path} uses ${NowKey}, which is only allowed in body`
    if (!isNowPlaceholder(value))
      return `${path} must be exactly {"${NowKey}": <integer milliseconds>}`
    return null
  }
  for (const [key, item] of Object.entries(value)) {
    if (allowed && key.startsWith("$")) return `${path}.${key} is an unknown placeholder`
    const problem = placeholderProblem(item, allowed, `${path}.${key}`)
    if (problem !== null) return problem
  }
  return null
}

/** Replaces every `{"$now": offset}` in a request body with `now + offset`. */
function resolveBody(value: unknown, now: number): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveBody(item, now))
  if (!isPlainObject(value)) return value
  if (isNowPlaceholder(value)) return now + (value[NowKey] as number)
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, resolveBody(item, now)])
  )
}

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value)
  return text.length > MaximumShownCharacters ? `${text.slice(0, MaximumShownCharacters)}...` : text
}

/** Validates the parsed content of one probe file and fills the defaults. */
export function parseExampleProbe(value: unknown, source: string): ExampleProbe {
  const fail = (message: string): never => {
    throw new TypeError(`${source}: ${message}`)
  }
  if (!isPlainObject(value)) return fail("probe must be a JSON object")
  for (const key of Object.keys(value)) {
    if (!Keys.includes(key)) fail(`unknown key ${key}`)
  }
  const method = value.method === undefined ? "GET" : value.method
  if (typeof method !== "string" || !Methods.includes(method)) {
    fail(`method must be one of ${Methods.join(", ")}`)
  }
  const path = value.path
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /\s/u.test(path)
  ) {
    fail("path must be a string that starts with a single / and has no whitespace")
  }
  const headers = value.headers === undefined ? {} : value.headers
  if (
    !isPlainObject(headers) ||
    !Object.values(headers).every((item) => typeof item === "string")
  ) {
    fail("headers must be an object of strings")
  }
  if (value.body !== undefined && (method === "GET" || method === "DELETE")) {
    fail(`${String(method)} probe cannot carry a body`)
  }
  const bodyProblem = placeholderProblem(value.body, true, "body")
  if (bodyProblem !== null) fail(bodyProblem)
  const status = value.status
  if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 299) {
    fail("status must be an integer in 200..299")
  }
  const json = value.json
  if (json === undefined) fail("json is required")
  const jsonProblem = placeholderProblem(json, false, "json")
  if (jsonProblem !== null) fail(jsonProblem)
  if (!Array.isArray(json) && !isPlainObject(json)) fail("json must be an object or an array")
  if (Array.isArray(json) ? json.length === 0 : Object.keys(json as object).length === 0) {
    fail("json must not be empty")
  }
  return Object.freeze({
    method: method as string,
    path: path as string,
    headers: Object.freeze({ ...(headers as Record<string, string>) }),
    body: value.body,
    status: status as number,
    json
  })
}

/** Reads and validates the probe of the example in `cwd`. A missing file is a failure. */
export async function loadExampleProbe(cwd: string, name: string): Promise<ExampleProbe> {
  const file = Bun.file(resolve(cwd, ExampleProbeFile))
  if (!(await file.exists())) {
    throw new Error(
      `${name} has no ${ExampleProbeFile}; its E2E needs one business request to prove the handler is mounted`
    )
  }
  let value: unknown
  try {
    value = await file.json()
  } catch (error) {
    throw new Error(`${name} ${ExampleProbeFile} is not valid JSON`, { cause: error })
  }
  return parseExampleProbe(value, `${name} ${ExampleProbeFile}`)
}

/**
 * Builds the fetch options of one probe. A JSON body gets a content type unless one is given, and
 * `{"$now": offset}` placeholders become timestamps relative to `now`.
 */
export function probeRequestInit(
  probe: ExampleProbe,
  now: number = Date.now()
): {
  readonly method: string
  readonly headers: Record<string, string>
  readonly body?: string
} {
  const headers: Record<string, string> = { ...probe.headers }
  if (probe.body === undefined) return { method: probe.method, headers }
  if (!Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json"
  }
  return { method: probe.method, headers, body: JSON.stringify(resolveBody(probe.body, now)) }
}

function subset(actual: unknown, expected: unknown, path: string): string | null {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path} is not an array, expected ${show(expected)}`
    if (actual.length !== expected.length) {
      return `${path} has ${actual.length} items, expected ${expected.length}`
    }
    for (let index = 0; index < expected.length; index += 1) {
      const mismatch = subset(actual[index], expected[index], `${path}[${index}]`)
      if (mismatch !== null) return mismatch
    }
    return null
  }
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) return `${path} is not an object, expected ${show(expected)}`
    for (const [key, item] of Object.entries(expected)) {
      if (!Object.hasOwn(actual, key)) return `${path}.${key} is missing`
      const mismatch = subset(actual[key], item, `${path}.${key}`)
      if (mismatch !== null) return mismatch
    }
    return null
  }
  return actual === expected ? null : `${path} is ${show(actual)}, expected ${show(expected)}`
}

/** Returns why a response does not satisfy the probe, or null when it does. */
export function matchExampleProbe(
  probe: ExampleProbe,
  status: number,
  text: string
): string | null {
  if (status !== probe.status) {
    return `HTTP ${status}, expected ${probe.status}; body ${show(text.slice(0, MaximumShownCharacters))}`
  }
  let actual: unknown
  try {
    actual = JSON.parse(text)
  } catch {
    return `response is not JSON: ${show(text.slice(0, MaximumShownCharacters))}`
  }
  return subset(actual, probe.json, "$")
}
