import { expect, test } from "bun:test"

import { sha256Base32 } from "../../src/registry/digest"

test("encodes SHA-256 as lowercase unpadded RFC 4648 base32", async () => {
  const encoded = await sha256Base32(new TextEncoder().encode("go-like"))
  expect(encoded).toBe("i6en43h57t56epip4czbzsj3w5xbi42sj6gauus6kshrwsufznaa")
  expect(encoded).toMatch(/^[a-z2-7]{52}$/)
  const empty = await sha256Base32(new Uint8Array())
  expect(empty).toBe("4oymiquy7qobjgx36tejs35zeqt24qpemsnzgtfeswmrw6csxbkq")
  expect(empty).toMatch(/^[a-z2-7]{52}$/)
  expect(() => sha256Base32("no" as never)).toThrow("sha256Base32 requires a Uint8Array")
})
