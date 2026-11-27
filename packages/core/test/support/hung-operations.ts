import { expect } from "bun:test"

import { deadlineExceeded } from "../../src/context"
import type { ConformanceCase } from "../../src/testing/case"

const HealthyConvergenceTimeoutMs = 1_000
const HungConvergenceTimeoutMs = 50

/** Counts provider operations and makes one numbered operation never settle. */
export interface OperationGate {
  /** Counts one provider operation; returns a promise that never settles for the hung one. */
  next(): Promise<never> | null
  /** Returns how many provider operations were counted. */
  count(): number
}

/** Creates a gate that hangs the operation numbered `target`; zero hangs none. */
export function operationGate(target: number): OperationGate {
  let calls = 0
  return {
    next() {
      calls += 1
      return calls === target ? new Promise<never>(() => {}) : null
    },
    count() {
      return calls
    }
  }
}

/** Returns the conformance case with one exact name. */
function caseNamed(cases: readonly ConformanceCase[], name: string): ConformanceCase {
  const found = cases.find((entry) => entry.name === name)
  if (found === undefined) throw new Error(`missing conformance case: ${name}`)
  return found
}

/**
 * Runs one conformance case healthy to count its provider operations, then runs it once per
 * operation with that operation never settling under a tiny convergence bound. Every run must
 * fail with DeadlineExceeded.
 *
 * The outcome is captured with try/catch instead of `rejects`: Bun 1.4.4 waits natively on a
 * pending promise inside `rejects`, so a missing bound would block the runner instead of failing
 * at the per-test timeout.
 */
export async function expectEveryOperationBounded(
  suite: (gate: OperationGate, convergenceTimeoutMs: number) => readonly ConformanceCase[],
  name: string
): Promise<void> {
  const healthy = operationGate(0)
  await caseNamed(suite(healthy, HealthyConvergenceTimeoutMs), name).run()
  expect(healthy.count()).toBeGreaterThan(0)
  for (let target = 1; target <= healthy.count(); target += 1) {
    let caught: unknown
    try {
      await caseNamed(suite(operationGate(target), HungConvergenceTimeoutMs), name).run()
    } catch (value) {
      caught = value
    }
    const outcome = caught === deadlineExceeded ? "DeadlineExceeded" : caught
    expect({ target, outcome }).toEqual({ target, outcome: "DeadlineExceeded" })
  }
}

/** Wraps one provider call so that only the first call is delayed. */
export type DelayFirstCall = <T>(run: () => Promise<T>) => Promise<T>

const SlowOperationMs = 300
const LargeConvergenceTimeoutMs = 2_000

/** Returns a wrapper that delays only its first call by `delayMs`; later calls run at once. */
function delayFirstCall(delayMs: number): DelayFirstCall {
  let delayed = false
  return async function slow<T>(run: () => Promise<T>): Promise<T> {
    if (!delayed) {
      delayed = true
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs)
      })
    }
    return await run()
  }
}

/**
 * Runs one conformance case whose first provider operation is slower than any small fixed bound
 * but far inside the configured convergenceTimeoutMs. The case must pass, which shows the bound
 * follows the configured value instead of a constant. This asserts no upper time limit.
 */
export async function expectSlowOperationAllowed(
  suite: (slow: DelayFirstCall, convergenceTimeoutMs: number) => readonly ConformanceCase[],
  name: string
): Promise<void> {
  await caseNamed(suite(delayFirstCall(SlowOperationMs), LargeConvergenceTimeoutMs), name).run()
}
