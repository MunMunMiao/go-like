import {
  newClient,
  withEndpoint,
  withTransport,
  type CallOption,
  type CallOptions,
  type Client
} from "@go-like/core/client"
import { background } from "@go-like/core/context"
import { name, newApp, server } from "@go-like/core"
import { describe, expect, spyOn, test } from "bun:test"
import { appointmentPolicy } from "../src/contract"
import { newAppointmentHandler } from "../src/http"
import {
  newBookAppointment,
  newCancelAppointment,
  newMemoryAppointmentRepository
} from "../src/service"
import { newAppointmentPolicyService, newValidatedBookAppointment } from "../src/transport"

describe("healthcare appointments", () => {
  test("rejects overlapping active slots for the same doctor", () => {
    const repository = newMemoryAppointmentRepository()
    const book = newBookAppointment(repository, () => 1_000)
    book(background(), {
      appointmentId: "a-1",
      doctorId: "doctor-1",
      patientId: "patient-1",
      startsAt: 2_000,
      endsAt: 3_000
    })

    expect(() =>
      book(background(), {
        appointmentId: "a-2",
        doctorId: "doctor-1",
        patientId: "patient-2",
        startsAt: 2_500,
        endsAt: 3_500
      })
    ).toThrow("doctor time conflict")
    expect(
      book(background(), {
        appointmentId: "a-3",
        doctorId: "doctor-2",
        patientId: "patient-2",
        startsAt: 2_500,
        endsAt: 3_500
      }).status
    ).toBe("booked")
  })

  test("accepts a slot that starts or ends exactly when the same doctor's active slot ends or starts", () => {
    const repository = newMemoryAppointmentRepository()
    const book = newBookAppointment(repository, () => 1_000)
    const earlier = book(background(), {
      appointmentId: "a-1",
      doctorId: "doctor-1",
      patientId: "patient-1",
      startsAt: 2_000,
      endsAt: 3_000
    })
    const later = book(background(), {
      appointmentId: "a-2",
      doctorId: "doctor-1",
      patientId: "patient-2",
      startsAt: 3_000,
      endsAt: 4_000
    })
    const before = book(background(), {
      appointmentId: "a-3",
      doctorId: "doctor-1",
      patientId: "patient-3",
      startsAt: 1_001,
      endsAt: 2_000
    })

    expect(earlier).toMatchObject({ status: "booked", startsAt: 2_000, endsAt: 3_000 })
    expect(later).toMatchObject({ status: "booked", startsAt: 3_000, endsAt: 4_000 })
    expect(before).toMatchObject({ status: "booked", startsAt: 1_001, endsAt: 2_000 })
    expect(repository.get(background(), "a-1")?.status).toBe("booked")
    expect(repository.get(background(), "a-2")?.status).toBe("booked")
    expect(repository.get(background(), "a-3")?.status).toBe("booked")
  })

  test("rejects a slot that overlaps the same doctor's active slot by one millisecond", () => {
    const repository = newMemoryAppointmentRepository()
    const book = newBookAppointment(repository, () => 1_000)
    book(background(), {
      appointmentId: "a-1",
      doctorId: "doctor-1",
      patientId: "patient-1",
      startsAt: 2_000,
      endsAt: 3_000
    })

    expect(() =>
      book(background(), {
        appointmentId: "a-2",
        doctorId: "doctor-1",
        patientId: "patient-2",
        startsAt: 2_999,
        endsAt: 4_000
      })
    ).toThrow("doctor time conflict")
    expect(() =>
      book(background(), {
        appointmentId: "a-3",
        doctorId: "doctor-1",
        patientId: "patient-3",
        startsAt: 1_001,
        endsAt: 2_001
      })
    ).toThrow("doctor time conflict")
    expect(repository.get(background(), "a-2")).toBeUndefined()
    expect(repository.get(background(), "a-3")).toBeUndefined()
    expect(repository.get(background(), "a-1")?.status).toBe("booked")
  })

  test("releases a cancelled slot and keeps cancellation idempotent", () => {
    const repository = newMemoryAppointmentRepository()
    const book = newBookAppointment(repository, () => 1_000)
    const cancel = newCancelAppointment(repository)
    book(background(), {
      appointmentId: "a-1",
      doctorId: "doctor-1",
      patientId: "patient-1",
      startsAt: 2_000,
      endsAt: 3_000
    })

    expect(cancel(background(), "a-1").status).toBe("cancelled")
    expect(cancel(background(), "a-1").status).toBe("cancelled")
    expect(
      book(background(), {
        appointmentId: "a-2",
        doctorId: "doctor-1",
        patientId: "patient-2",
        startsAt: 2_000,
        endsAt: 3_000
      }).status
    ).toBe("booked")
  })

  test("exposes booking and cancellation through a standard Fetch handler", async () => {
    const repository = newMemoryAppointmentRepository()
    const handler = newAppointmentHandler(
      newBookAppointment(repository, () => 1_000),
      newCancelAppointment(repository)
    )
    const created = await handler(
      new Request("https://example.test/v1/appointments", {
        method: "POST",
        body: JSON.stringify({
          appointmentId: "web-1",
          doctorId: "doctor-1",
          patientId: "patient-1",
          startsAt: 2_000,
          endsAt: 3_000
        }),
        headers: { "content-type": "application/json" }
      })
    )
    expect(created.status).toBe(201)

    const cancelled = await handler(
      new Request("https://example.test/v1/appointments/web-1", { method: "DELETE" })
    )
    expect(cancelled.status).toBe(200)
    expect(await cancelled.json()).toMatchObject({ appointmentId: "web-1", status: "cancelled" })
  })

  test("reports malformed, missing and unsupported appointment HTTP operations", async () => {
    const repository = newMemoryAppointmentRepository()
    const handler = newAppointmentHandler(
      newBookAppointment(repository, () => 1_000),
      newCancelAppointment(repository)
    )

    const malformed = await handler(
      new Request("https://example.test/v1/appointments", {
        method: "POST",
        body: JSON.stringify({ appointmentId: "missing" })
      })
    )
    expect(malformed.status).toBe(400)
    expect(await malformed.json()).toMatchObject({
      code: "appointment_rejected",
      message: "invalid appointment command"
    })

    const missingId = await handler(
      new Request("https://example.test/v1/appointments/", { method: "DELETE" })
    )
    expect(missingId.status).toBe(400)
    expect(await missingId.json()).toMatchObject({
      code: "appointment_rejected",
      message: "invalid appointmentId"
    })

    const notFound = await handler(
      new Request("https://example.test/v1/appointments/web-unknown", { method: "GET" })
    )
    expect(notFound.status).toBe(404)
    expect(await notFound.json()).toEqual({ code: "not_found" })

    const missingAppointment = await handler(
      new Request("https://example.test/v1/appointments/unknown", { method: "DELETE" })
    )
    expect(missingAppointment.status).toBe(409)
    expect(await missingAppointment.json()).toMatchObject({
      code: "appointment_rejected",
      message: "appointment not found"
    })
  })

  test("enforces appointment identity and time validation at the service boundary", () => {
    const repository = newMemoryAppointmentRepository()
    const book = newBookAppointment(repository, () => 1_000)
    const command = Object.freeze({
      appointmentId: "same-id",
      doctorId: "doctor-1",
      patientId: "patient-1",
      startsAt: 2_000,
      endsAt: 3_000
    })
    expect(book(background(), command)).toBe(book(background(), command))
    expect(() => book(background(), { ...command, endsAt: 3_500, patientId: "patient-2" })).toThrow(
      "idempotency conflict"
    )
    expect(() =>
      book(background(), { ...command, appointmentId: "past", startsAt: 1_000 })
    ).toThrow("startsAt must be in the future")
    expect(() =>
      book(background(), { ...command, appointmentId: "bad-end", endsAt: 2_000 })
    ).toThrow("endsAt must be after startsAt")
  })

  test("rejects invalid policy configuration before transport startup", () => {
    expect(() => newAppointmentPolicyService(0)).toThrow(
      "maximumDurationMs must be a positive safe integer"
    )
  })

  test("creates a typed appointment-policy client that preserves codec, options and errors", async () => {
    const ctx = background()
    const command = Object.freeze({
      appointmentId: "client-policy",
      doctorId: "doctor-1",
      patientId: "patient-1",
      startsAt: 2_000,
      endsAt: 3_000
    })
    const option = ((options: CallOptions) => options) as unknown as CallOption
    const failure = new Error("appointment policy unavailable")
    let rejected = false
    let observed: readonly unknown[] = Object.freeze([])
    const client = Object.freeze({
      async call(...args: readonly unknown[]) {
        observed = args
        if (rejected) throw failure
        return { allowed: true as const }
      },
      async close(): Promise<void> {}
    }) as unknown as Client
    expect(appointmentPolicy.endpoints.check).toMatchObject({
      service: "appointment-policy.v1",
      endpoint: "check"
    })
    const validate = appointmentPolicy.newClient(client).check

    await validate(ctx, command, option)
    expect(observed).toEqual([ctx, appointmentPolicy.endpoints.check, command, option])
    rejected = true
    await expect(validate(ctx, command)).rejects.toBe(failure)
  })

  test("rejects malformed policy messages over the public client and server transport", async () => {
    const policy = newAppointmentPolicyService()
    const app = newApp(name("healthcare-appointments-policy-boundary-test"), server(policy.server))
    const running = app.run()
    await policy.server.endpoint(background())
    const transport = policy.server.options().transport
    if (transport === null) throw new Error("policy server did not retain its transport")
    const rawClient = newClient(
      withTransport(transport),
      withEndpoint("memory://appointment-policy.v1")
    )
    const call = (body: string) =>
      rawClient.call(background(), {
        service: "appointment-policy.v1",
        endpoint: "check",
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(body)
      })
    try {
      await expect(call("null")).rejects.toThrow("invalid request body")
      await expect(call(JSON.stringify({ appointmentId: "only-id" }))).rejects.toThrow(
        "invalid request body"
      )
    } finally {
      await rawClient.close(background())
      await app.stop()
      await running
    }
  })

  test("rejects a policy response that does not allow the appointment", async () => {
    const policy = newAppointmentPolicyService()
    const app = newApp(
      name("healthcare-appointments-invalid-policy-response-test"),
      server(policy.server)
    )
    const running = app.run()
    await policy.server.endpoint(background())
    const originalParse = JSON.parse
    const parse = spyOn(JSON, "parse").mockImplementation((text) => {
      if (text === '{"allowed":true}') return { allowed: false }
      return originalParse(text)
    })
    try {
      await expect(
        policy.validate(background(), {
          appointmentId: "invalid-response",
          doctorId: "doctor-1",
          patientId: "patient-1",
          startsAt: 2_000,
          endsAt: 3_000
        })
      ).rejects.toThrow("client typed response is invalid")
    } finally {
      parse.mockRestore()
      await app.stop()
      await running
    }
  })

  test("checks appointment policy through go-like client, server and memory transport", async () => {
    const policy = newAppointmentPolicyService(3_600_000)
    const app = newApp(name("healthcare-appointments-test"), server(policy.server))
    const running = app.run()
    await policy.server.endpoint(background())
    const repository = newMemoryAppointmentRepository()
    const book = newValidatedBookAppointment(
      newBookAppointment(repository, () => 1_000),
      policy.validate
    )
    try {
      await expect(
        book(background(), {
          appointmentId: "remote-rejected",
          doctorId: "doctor-1",
          patientId: "patient-1",
          startsAt: 2_000,
          endsAt: 3_603_000
        })
      ).rejects.toMatchObject({ code: "appointment_policy_rejected", status: 409 })
      expect(repository.get(background(), "remote-rejected")).toBeUndefined()

      await expect(
        book(background(), {
          appointmentId: "remote-accepted",
          doctorId: "doctor-1",
          patientId: "patient-1",
          startsAt: 2_000,
          endsAt: 3_602_000
        })
      ).resolves.toMatchObject({ status: "booked" })
    } finally {
      await app.stop()
      await running
    }
  })
})
