import { describe, expect, test } from "bun:test"

import { background } from "@go-like/core/context"
import { newScheduleServer } from "@go-like/core/job"
import { AttributeKey, withTelemetry } from "@go-like/core/telemetry"
import {
  jobTelemetryConformance,
  newTelemetryRecorder,
  scheduleConformance
} from "@go-like/core/testing"
import { newCronerSchedule, type CronerScheduleOptions } from "../src/job/index"

const everySecond = "* * * * * *"

describe("Croner schedule", () => {
  test("rejects a bad pattern, owned options, and illegal due times", () => {
    expect(() => newCronerSchedule("")).toThrow("non-empty")
    expect(() => newCronerSchedule(1 as never)).toThrow(TypeError)
    expect(() => newCronerSchedule(everySecond, null as never)).toThrow("object")
    expect(() => newCronerSchedule(everySecond, 1 as never)).toThrow("object")
    expect(() => newCronerSchedule(everySecond, { paused: true } as never)).toThrow(
      "owned by the go-like schedule server"
    )
    expect(() => newCronerSchedule("not a cron")).toThrow()
    const schedule = newCronerSchedule(everySecond)
    expect(() => schedule.next(-1)).toThrow(RangeError)
    expect(() => schedule.next(1.5)).toThrow(RangeError)
  })

  test("creates a pure timetable without starting a native timer", () => {
    const originalSetTimeout = globalThis.setTimeout
    let nativeTimers = 0
    globalThis.setTimeout = (() => {
      nativeTimers += 1
      return 0
    }) as unknown as typeof setTimeout
    try {
      const options: CronerScheduleOptions = { timezone: "UTC" }
      const schedule = newCronerSchedule(everySecond, options)
      expect(Object.isFrozen(schedule)).toBe(true)
      expect(schedule.string()).toBe("croner")
      const first = schedule.next(1_000)
      expect(first).toBe(2_000)
      expect(schedule.next(1_000)).toBe(first)
      const exhausted = newCronerSchedule(everySecond, { stopAt: new Date(0) })
      expect(exhausted.next(1_000)).toBeNull()
      expect(nativeTimers).toBe(0)
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }
  })

  test("returns 09:00 in New York five hours after 09:00 in UTC", () => {
    const afterMs = Date.UTC(2026, 0, 15, 0, 0, 0)
    const utc = newCronerSchedule("0 0 9 * * *", { timezone: "UTC" }).next(afterMs)
    const newYork = newCronerSchedule("0 0 9 * * *", { timezone: "America/New_York" }).next(afterMs)
    expect(utc).toBe(Date.UTC(2026, 0, 15, 9, 0, 0))
    expect(newYork).toBe(Date.UTC(2026, 0, 15, 14, 0, 0))
  })

  test("returns the first 09:00 at or after startAt", () => {
    const afterMs = Date.UTC(2026, 0, 15, 0, 0, 0)
    const schedule = newCronerSchedule("0 0 9 * * *", {
      timezone: "UTC",
      startAt: new Date(Date.UTC(2026, 0, 20, 0, 0, 0))
    })
    expect(schedule.next(afterMs)).toBe(Date.UTC(2026, 0, 20, 9, 0, 0))
  })

  test("matches the 15th and Monday together when domAndDow is set", () => {
    const afterMs = Date.UTC(2026, 0, 1, 0, 0, 0)
    const either = newCronerSchedule("0 0 12 15 * 1", { timezone: "UTC" })
    const both = newCronerSchedule("0 0 12 15 * 1", { timezone: "UTC", domAndDow: true })
    expect(either.next(afterMs)).toBe(Date.UTC(2026, 0, 5, 12, 0, 0))
    expect(both.next(afterMs)).toBe(Date.UTC(2026, 5, 15, 12, 0, 0))
  })

  test("satisfies the schedule conformance suite", async () => {
    const cases = scheduleConformance(() => newCronerSchedule(everySecond))
    expect(cases.length).toBeGreaterThan(0)
    for (const entry of cases) await entry.run()
  })

  test("satisfies the schedule telemetry cases", async () => {
    const cases = jobTelemetryConformance({ schedule: newCronerSchedule(everySecond) })
    expect(cases.length).toBeGreaterThan(0)
    for (const entry of cases) await entry.run()
  })

  test("a triggered run records the croner system on a root span", async () => {
    const recorder = newTelemetryRecorder()
    const ctx = withTelemetry(background(), recorder.telemetry)
    const server = newScheduleServer(newCronerSchedule("0 0 0 1 1 *"), "tick", () => {})
    const running = server.start(ctx)
    try {
      await server.trigger(ctx)
      const run = recorder.spans().find((span) => span.name === "run tick")
      expect(run?.root).toBe(true)
      expect(run?.parent).toBeNull()
      expect(run?.attributes[AttributeKey.jobSystem]).toBe("croner")
      expect(run?.attributes[AttributeKey.jobTrigger]).toBe("schedule")
    } finally {
      await server.stop(background())
      await running
    }
  })
})
