import { background } from "@go-like/core/context"
import type { MeterProvider } from "@go-like/core/metric"
import type { TelemetryLifecycle } from "@go-like/core/telemetry"
import type { Handler } from "@go-like/core/web"
import {
  createPrometheusHandler,
  newPrometheusMeterProvider,
  type PrometheusHandlerOptions,
  type PrometheusMeterProvider
} from "@go-like/prometheus/metric"
import { Registry } from "prom-client"

const registry: Registry = new Registry()
const options: PrometheusHandlerOptions = { path: "/internal/metrics" }
const provider: PrometheusMeterProvider = newPrometheusMeterProvider(registry)
const asMeter: MeterProvider = provider
const lifecycle: TelemetryLifecycle = provider.lifecycle
const started: Promise<void> = lifecycle.start(background())
const stopped: Promise<void> = lifecycle.stop(background())
const handler: Handler = createPrometheusHandler(registry, options)

void [asMeter, started, stopped, handler]

type Equal<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends <Value>() => Value extends Expected ? 1 : 2
    ? true
    : false
type Expect<Value extends true> = Value
type IsAny<Value> = 0 extends 1 & Value ? true : false
type Matches<Actual, Expected> = IsAny<Actual> extends true ? false : Equal<Actual, Expected>

type PrometheusMeterReturn = ReturnType<typeof newPrometheusMeterProvider>
type NewPrometheusMeterProviderReturn = Expect<Equal<IsAny<PrometheusMeterReturn>, false>>
type NewPrometheusMeterProviderLifecycle = Expect<
  Matches<PrometheusMeterReturn["lifecycle"], PrometheusMeterProvider["lifecycle"]>
>
type NewPrometheusMeterProviderInstrument = Expect<
  Matches<PrometheusMeterReturn["instrument"], PrometheusMeterProvider["instrument"]>
>
type CreatePrometheusHandlerReturn = Expect<
  Matches<ReturnType<typeof createPrometheusHandler>, Handler>
>
export type PublicTypeAssertions = [
  NewPrometheusMeterProviderReturn,
  NewPrometheusMeterProviderLifecycle,
  NewPrometheusMeterProviderInstrument,
  CreatePrometheusHandlerReturn
]
