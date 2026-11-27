import type { Store } from "@go-like/core/store"

import { newEtcdClient } from "../../src/index"
import {
  newEtcdStore,
  type EtcdStore,
  type EtcdStoreCleanupError,
  type EtcdStoreCompactedError,
  type EtcdStoreLeaseLostError,
  type EtcdStoreUncertainError
} from "../../src/store/index"

const client = newEtcdClient({
  address: "http://127.0.0.1:2379",
  async fetch(): Promise<Response> {
    return new Response()
  }
})
const etcd: EtcdStore = newEtcdStore(client)
const structural: Store = etcd
declare const compacted: EtcdStoreCompactedError
declare const leaseLost: EtcdStoreLeaseLostError
declare const uncertain: EtcdStoreUncertainError
declare const cleanup: EtcdStoreCleanupError

void [structural, compacted, leaseLost, uncertain, cleanup]

type Equal<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends <Value>() => Value extends Expected ? 1 : 2
    ? true
    : false
type Expect<Value extends true> = Value
type IsAny<Value> = 0 extends 1 & Value ? true : false
type Matches<Actual, Expected> = IsAny<Actual> extends true ? false : Equal<Actual, Expected>

type NewEtcdStoreReturn = Expect<Matches<ReturnType<typeof newEtcdStore>, EtcdStore>>
export type PublicTypeAssertions = [NewEtcdStoreReturn]
