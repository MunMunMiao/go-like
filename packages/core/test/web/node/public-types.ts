import type { Server } from "../../../src/lifecycle"
import type {
  NodeServerAlreadyStartedError,
  NodeServerForceCloseError,
  NodeServerOption,
  NodeServerOptions,
  NodeServer,
  NodeServerUnexpectedCloseError
} from "../../../src/web/node"
import { newNodeServer } from "../../../src/web/node"

const defaults: NodeServerOptions = {
  hostname: "127.0.0.1",
  port: 0,
  shutdownTimeoutMs: 25_000
}
// @ts-expect-error Node host options hostname is immutable.
defaults.hostname = "0.0.0.0"
// @ts-expect-error Node host options port is immutable.
defaults.port = 1
// @ts-expect-error Node host options shutdown timeout is immutable.
defaults.shutdownTimeoutMs = 1
const configureHostname: NodeServerOption = (options) => ({
  hostname: "localhost",
  port: options.port,
  shutdownTimeoutMs: options.shutdownTimeoutMs
})
const configured: NodeServerOptions = configureHostname(defaults)
void configured

const server: NodeServer = newNodeServer(() => new Response())
const coreServer: Server = server
void coreServer

const running: Promise<void> = server.start({} as never)
const protocol: string = server.protocol()
const endpoint: Promise<string> = server.endpoint({} as never)
const stopping: Promise<void> = server.stop({} as never)
void [running, protocol, endpoint, stopping]

declare const alreadyStarted: NodeServerAlreadyStartedError
const alreadyCode: "GO_LIKE_NODE_SERVER_ALREADY_STARTED" = alreadyStarted.code
void alreadyCode

declare const forceClose: NodeServerForceCloseError
const forceCode: "GO_LIKE_NODE_SERVER_FORCE_CLOSE" = forceClose.code
void forceCode

declare const unexpectedClose: NodeServerUnexpectedCloseError
const unexpectedCode: "GO_LIKE_NODE_SERVER_UNEXPECTED_CLOSE" = unexpectedClose.code
void unexpectedCode

type Equal<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends <Value>() => Value extends Expected ? 1 : 2
    ? true
    : false
type Expect<Value extends true> = Value
type IsAny<Value> = 0 extends 1 & Value ? true : false
type Matches<Actual, Expected> = IsAny<Actual> extends true ? false : Equal<Actual, Expected>

type NewNodeServerReturn = Expect<Matches<ReturnType<typeof newNodeServer>, NodeServer>>
export type PublicTypeAssertions = [NewNodeServerReturn]
