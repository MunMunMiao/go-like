import type { Server } from "../../../src/lifecycle"
import type {
  BunServerAlreadyStartedError,
  BunServerForceCloseError,
  BunServerOption,
  BunServerOptions,
  BunServer
} from "../../../src/web/bun"
import { newBunServer } from "../../../src/web/bun"

const defaults: BunServerOptions = {
  hostname: "127.0.0.1",
  port: 0,
  shutdownTimeoutMs: 25_000
}
// @ts-expect-error Bun host options hostname is immutable.
defaults.hostname = "0.0.0.0"
// @ts-expect-error Bun host options port is immutable.
defaults.port = 1
// @ts-expect-error Bun host options shutdown timeout is immutable.
defaults.shutdownTimeoutMs = 1
const configureHostname: BunServerOption = (options) => ({
  hostname: "localhost",
  port: options.port,
  shutdownTimeoutMs: options.shutdownTimeoutMs
})
const configured: BunServerOptions = configureHostname(defaults)
void configured

const server: BunServer = newBunServer(() => new Response())
const coreServer: Server = server
void coreServer

const running: Promise<void> = server.start({} as never)
const protocol: string = server.protocol()
const endpoint: Promise<string> = server.endpoint({} as never)
const stopping: Promise<void> = server.stop({} as never)
void [running, protocol, endpoint, stopping]

declare const alreadyStarted: BunServerAlreadyStartedError
const alreadyName: "BunServerAlreadyStartedError" = alreadyStarted.name
const alreadyCode: "GO_LIKE_BUN_SERVER_ALREADY_STARTED" = alreadyStarted.code
const alreadyStatus: "starting" | "running" | "stopping" | "stopped" | "failed" =
  alreadyStarted.status
void [alreadyName, alreadyCode, alreadyStatus]

declare const forceClose: BunServerForceCloseError
const forceName: "BunServerForceCloseError" = forceClose.name
const forceCode: "GO_LIKE_BUN_SERVER_FORCE_CLOSE" = forceClose.code
const forceTimeout: number = forceClose.timeoutMs
const forceActive: number = forceClose.activeRequests
void [forceName, forceCode, forceTimeout, forceActive]

type Equal<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends <Value>() => Value extends Expected ? 1 : 2
    ? true
    : false
type Expect<Value extends true> = Value
type IsAny<Value> = 0 extends 1 & Value ? true : false
type Matches<Actual, Expected> = IsAny<Actual> extends true ? false : Equal<Actual, Expected>

type NewBunServerReturn = Expect<Matches<ReturnType<typeof newBunServer>, BunServer>>
export type PublicTypeAssertions = [NewBunServerReturn]
