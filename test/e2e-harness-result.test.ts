import { expect, test } from "bun:test"

import { availableTimeout } from "../e2e/harness/result"

test("availableTimeout throws the labeled owner-deadline error when the deadline has already passed", () => {
  const label = "Docker cleanup inventory"
  expect(() => availableTimeout(4_000, 1_000, 8_000, label, () => 5_000)).toThrow(
    `${label} has no time remaining inside the suite owner deadline`
  )
})

test("availableTimeout throws the labeled owner-deadline error when the cleanup reserve consumes the remaining time", () => {
  const label = "Docker container cleanup"
  expect(() => availableTimeout(1_500, 1_000, 10_000, label, () => 1_000)).toThrow(
    `${label} has no time remaining inside the suite owner deadline`
  )
})

test("availableTimeout returns the maximum when the time left exceeds it", () => {
  expect(availableTimeout(100_000, 1_000, 5_000, "suite command", () => 0)).toBe(5_000)
})

test("availableTimeout returns the time left after the cleanup reserve", () => {
  expect(availableTimeout(11_000, 2_000, 20_000, "suite command", () => 1_000)).toBe(8_000)
})
