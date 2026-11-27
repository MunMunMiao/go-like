import { background } from "@go-like/core/context"
import type { LogHandler } from "@go-like/core/log"
import type { TelemetryLifecycle } from "@go-like/core/telemetry"
import {
  newWinstonHandler,
  type WinstonAlreadyStartedError,
  type WinstonHandler,
  type WinstonLoggerClosedError,
  type WinstonLoggerFinishedError
} from "@go-like/winston/log"
import winston, { type Logger } from "winston"

const logger: Logger = winston.createLogger({
  format: winston.format.json(),
  transports: [new winston.transports.Console()]
})
const handler: WinstonHandler = newWinstonHandler(logger)
const asLog: LogHandler = handler
const lifecycle: TelemetryLifecycle = handler.lifecycle
const running: Promise<void> = lifecycle.start(background())
const stopping: Promise<void> = lifecycle.stop(background())

declare const already: WinstonAlreadyStartedError
declare const closed: WinstonLoggerClosedError
declare const finished: WinstonLoggerFinishedError
const alreadyCode: "GO_LIKE_WINSTON_ALREADY_STARTED" = already.code
const alreadyStatus: "starting" | "running" | "stopping" | "stopped" | "failed" = already.status
const finishedCode: "GO_LIKE_WINSTON_LOGGER_FINISHED" = finished.code
const closedCode: "GO_LIKE_WINSTON_LOGGER_CLOSED" = closed.code
void [
  asLog,
  running,
  stopping,
  already.status,
  already.code,
  closed.code,
  finished.code,
  alreadyCode,
  alreadyStatus,
  finishedCode,
  closedCode
]

type Equal<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends <Value>() => Value extends Expected ? 1 : 2
    ? true
    : false
type Expect<Value extends true> = Value
type IsAny<Value> = 0 extends 1 & Value ? true : false
type Matches<Actual, Expected> = IsAny<Actual> extends true ? false : Equal<Actual, Expected>

type NewWinstonHandlerReturn = Expect<Matches<ReturnType<typeof newWinstonHandler>, WinstonHandler>>
export type PublicTypeAssertions = [NewWinstonHandlerReturn]
