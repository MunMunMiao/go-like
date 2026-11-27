import { describe, expect, test } from "bun:test"

import { encodeJson, encodeValidatedJson } from "../../src/struct/codec/json"
import { encodeValue } from "../../src/struct/encode"
import { StructError } from "../../src/struct/errors"
import { mapAliasedObjectFields } from "../../src/struct/fields"
import { struct } from "../../src/struct/index"
import { matchesRuntimeValue } from "../../src/struct/match"
import type { RuntimeStruct } from "../../src/struct/types"
import { encodeJsonBody } from "../../src/transport/internal/json"

const key = "f9AbsentInheritedField"

/** Installs a throwing inherited getter and removes it afterwards. */
function withInheritedGetter(run: (reads: { count: number }) => void): void {
  const reads = { count: 0 }
  Object.defineProperty(Object.prototype, key, {
    configurable: true,
    get(): unknown {
      reads.count += 1
      throw new Error("must not read absent inherited field")
    }
  })
  try {
    run(reads)
  } finally {
    delete (Object.prototype as { [name: string]: unknown })[key]
  }
}

describe("Q7-03 encode reads own properties before inherited getters", () => {
  test("alias frame encoding ignores an absent inherited field", () => {
    const shape = struct.object({ [key]: struct.string().optional() })
    const samples = [
      ["object", shape, {}],
      ["union", struct.or(shape, struct.number()), {}],
      ["array", struct.array(shape), [{}]],
      ["intersection", struct.intersection(shape, struct.object({})), {}]
    ] as const

    withInheritedGetter((reads) => {
      for (const [kind, schema, input] of samples) {
        const reference = encodeValue(schema as unknown as RuntimeStruct, input, {
          encodeObject: (objectSchema, value, child) =>
            mapAliasedObjectFields(objectSchema, value, child)
        })
        expect(reads.count, kind).toBe(0)
        expect(encodeJson(schema, input), kind).toEqual(reference)
        expect(reads.count, kind).toBe(0)
      }
    })
  })

  test("alias frame encoding skips an own property whose value is undefined", () => {
    const shape = struct.object({ name: struct.string().optional().alias("full_name") })
    const input = [{ name: undefined }]
    expect(encodeJson(struct.array(shape), input)).toEqual([{}])
    expect(encodeJson(struct.or(shape, struct.number()), { name: undefined })).toEqual({})
    expect(encodeJson(struct.intersection(shape, struct.object({})), { name: undefined })).toEqual(
      {}
    )
  })

  test("discriminated encode does not read an inherited discriminator", () => {
    const tag = "f9AbsentInheritedTag"
    const schema = struct.discriminatedUnion(tag, [
      struct.object({ [tag]: struct.literal("a"), n: struct.number() })
    ])

    withInheritedGetter((reads) => {
      Object.defineProperty(Object.prototype, tag, {
        configurable: true,
        get(): unknown {
          reads.count += 1
          throw new Error("must not read absent inherited discriminator")
        }
      })
      try {
        expect(struct.parse(schema, {})[0]).toBeTruthy()
        expect(matchesRuntimeValue(schema as unknown as RuntimeStruct, {})).toBe(false)
        expect(reads.count).toBe(0)
        expect(encodeJson(schema, {})).toEqual({})
        expect(reads.count).toBe(0)
      } finally {
        delete (Object.prototype as { [name: string]: unknown })[tag]
      }
    })
  })
})

const inheritedKey = "f9CompiledInheritedField"
const polluted = "f9-polluted"

interface InheritedPrototypeCase {
  descriptor: PropertyDescriptor
  name: string
  reads?: { count: number }
}

/** Data properties and a throwing getter installed on Object.prototype. */
function inheritedPrototypeCases(): InheritedPrototypeCase[] {
  const reads = { count: 0 }
  return [
    {
      descriptor: { configurable: true, enumerable: true, value: polluted },
      name: "enumerable data"
    },
    {
      descriptor: { configurable: true, enumerable: false, value: polluted },
      name: "non-enumerable data"
    },
    {
      descriptor: {
        configurable: true,
        enumerable: true,
        get(): unknown {
          reads.count += 1
          throw new Error("must not read inherited compiled field")
        }
      },
      name: "throwing getter",
      reads
    }
  ]
}

function withPrototypeField(descriptor: PropertyDescriptor, run: () => void): void {
  Object.defineProperty(Object.prototype, inheritedKey, descriptor)
  try {
    run()
  } finally {
    delete (Object.prototype as { [name: string]: unknown })[inheritedKey]
  }
}

/** Encodes while the prototype field is installed. The pair is assigned inside the callback. */
function encodeWhilePolluted(
  descriptor: PropertyDescriptor,
  run: () => CompiledCall
): CompiledCall {
  let result: CompiledCall | undefined
  withPrototypeField(descriptor, () => {
    result = run()
  })
  if (result === undefined) throw new Error("compiled encode was not called")
  return result
}

type CompiledCall = { error: unknown; ok: false } | { ok: true; value: unknown }

/** Runs one encode. Assertions stay outside this try/catch. */
function callCompiled(run: () => unknown): CompiledCall {
  try {
    return { ok: true, value: run() }
  } catch (error) {
    return { error, ok: false }
  }
}

function assertMissingInheritedKey(result: CompiledCall, kind: string): void {
  expect(result.ok, kind).toBe(false)
  if (result.ok) throw new Error(`${kind} accepted an inherited required field`)
  expect(result.error, kind).toBeInstanceOf(StructError)
  const error = result.error as StructError
  expect(error.issues[0], kind).toMatchObject({
    code: "missing_key",
    path: [inheritedKey],
    received: undefined
  })
  expect(JSON.stringify(error.issues), kind).not.toContain(polluted)
}

describe("compiled json encoding ignores fields inherited from Object.prototype", () => {
  test("reports missing_key for a required field present only on Object.prototype", () => {
    const schema = struct.object({ [inheritedKey]: struct.string() })
    for (const prototypeCase of inheritedPrototypeCases()) {
      const validated = encodeWhilePolluted(prototypeCase.descriptor, () =>
        callCompiled(() => encodeValidatedJson(schema, {}))
      )
      const body = encodeWhilePolluted(prototypeCase.descriptor, () =>
        callCompiled(() => encodeJsonBody(schema, {} as never))
      )
      assertMissingInheritedKey(validated, `encodeValidatedJson ${prototypeCase.name}`)
      assertMissingInheritedKey(body, `encodeJsonBody ${prototypeCase.name}`)
      expect(prototypeCase.reads?.count ?? 0, prototypeCase.name).toBe(0)
    }
  })

  test("omits an optional field present only on Object.prototype", () => {
    const schema = struct.object({
      [inheritedKey]: struct.string().optional(),
      keep: struct.string()
    })
    const input = { keep: "ok" }
    for (const prototypeCase of inheritedPrototypeCases()) {
      const validated = encodeWhilePolluted(prototypeCase.descriptor, () =>
        callCompiled(() => encodeValidatedJson(schema, input))
      )
      const body = encodeWhilePolluted(prototypeCase.descriptor, () =>
        callCompiled(() => encodeJsonBody(schema, input))
      )
      expect(validated.ok, prototypeCase.name).toBe(true)
      if (!validated.ok)
        throw new Error(`${prototypeCase.name} rejected an optional inherited field`)
      expect(validated.value, prototypeCase.name).toEqual({ keep: "ok" })
      expect(JSON.stringify(validated.value), prototypeCase.name).not.toContain(polluted)
      expect(body.ok, prototypeCase.name).toBe(true)
      if (!body.ok) {
        throw new Error(`${prototypeCase.name} encodeJsonBody rejected an optional inherited field`)
      }
      const text = new TextDecoder().decode(body.value as Uint8Array)
      expect(JSON.parse(text), prototypeCase.name).toEqual({ keep: "ok" })
      expect(text, prototypeCase.name).not.toContain(polluted)
      expect(prototypeCase.reads?.count ?? 0, prototypeCase.name).toBe(0)
    }
  })
})
