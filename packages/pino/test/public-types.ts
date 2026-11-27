import { background } from "@go-like/core/context"
import type { LogHandler } from "@go-like/core/log"
import type { TelemetryLifecycle } from "@go-like/core/telemetry"
import {
  newPinoHandler,
  pinoDrainTimeout,
  type PinoAlreadyStartedError,
  type PinoDestinationClosedError,
  type PinoDrainTimeoutError,
  type PinoHandler
} from "@go-like/pino/log"
import pino, { type Logger } from "pino"

const destination = pino.destination({ dest: 1, sync: false })
const logger: Logger = pino({ base: null }, destination)
const handler: PinoHandler = newPinoHandler(logger, destination, pinoDrainTimeout(25_000))
const asLog: LogHandler = handler
const lifecycle: TelemetryLifecycle = handler.lifecycle
const running: Promise<void> = lifecycle.start(background())
const stopping: Promise<void> = lifecycle.stop(background())

const transport = pino.transport({ target: "pino/file", options: { destination: 1 } })
const transportLogger: Logger = pino({ base: null }, transport)
const transportHandler: PinoHandler = newPinoHandler(transportLogger, transport)

declare const already: PinoAlreadyStartedError
declare const closed: PinoDestinationClosedError
declare const timeout: PinoDrainTimeoutError
const alreadyCode: "GO_LIKE_PINO_ALREADY_STARTED" = already.code
const alreadyStatus: "starting" | "running" | "stopping" | "stopped" | "failed" = already.status
const drainCode: "GO_LIKE_PINO_DRAIN_TIMEOUT" = timeout.code
const closedCode: "GO_LIKE_PINO_DESTINATION_CLOSED" = closed.code
void [
  asLog,
  running,
  stopping,
  transportHandler,
  already.status,
  already.code,
  closed.code,
  timeout.timeoutMs,
  timeout.forceSupported,
  alreadyCode,
  alreadyStatus,
  drainCode,
  closedCode
]

type Equal<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends <Value>() => Value extends Expected ? 1 : 2
    ? true
    : false
type Expect<Value extends true> = Value
type IsAny<Value> = 0 extends 1 & Value ? true : false
type Matches<Actual, Expected> = IsAny<Actual> extends true ? false : Equal<Actual, Expected>

type NewPinoHandlerReturn = Expect<Matches<ReturnType<typeof newPinoHandler>, PinoHandler>>
export type PublicTypeAssertions = [NewPinoHandlerReturn]
