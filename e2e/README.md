# 端到端测试

本目录包含仓库级真实进程、跨 runtime、examples aggregate、发布包 consumer 和外部服务 E2E；包级场景仍位于对应 workspace 的 `test/e2e/`。其余确定性测试由 `bun run test:unit` 执行。go-like 只有 unit 与 E2E 两类测试；scope、目录和命令入口只表示执行范围，不代表质量等级。

## 公共入口

```sh
# 完整有限时长本地 E2E：root workspace package build 只执行一次
bun run test:e2e

# 分别运行 root/package suites、provider、registered runtime、examples 或 published
bun run test:e2e:suites
bun run test:e2e:providers
bun run test:e2e:runtimes
bun run test:e2e:examples
bun run test:e2e:published

# 长时间稳定性检查，独立于有限时长完整入口
bun run test:e2e:soak
```

上述公共 lane 先执行一次 `bun run build`，再调用内部 TypeScript CLI。独立的 `test:e2e:grpc-soak` 则先运行 `proto:generate`，不走完整 package build。`e2e/run.ts` 本身不会隐式构建；直接调用它时，调用者必须先准备好 package dist。

## 内部 CLI

```sh
bun e2e/run.ts --scope all
bun e2e/run.ts --scope suites
bun e2e/run.ts --scope providers
bun e2e/run.ts --scope runtimes
bun e2e/run.ts --scope examples
bun e2e/run.ts --scope published
bun e2e/run.ts --suite runner-process --suite transport-http-node
bun e2e/run.ts --help
```

`--scope` 与 `--suite` 互斥；无参数、未知参数、缺失或重复 scope 都会失败。显式 suite 按用户首次出现顺序去重。`providers` 是显式 provider tag，不从 Docker requirement 推导；`all` 按 `suites → runtimes → examples → published` 执行，provider 已包含在 suites 中，不会重复。

Examples lane 每次从当前 immediate `examples/*/package.json` 动态生成 execution input，要求每个 package 提供非空 `test:e2e` wrapper，并按稳定顺序逐个运行；不再使用会静默跳过脚本的 workspace aggregate。Root 为每个 input 预分配 child owner，worker 在 durable participant registration 获得 authenticated ACK 后才启动 scenario。完成时对 execution inputs、participants、results 与 completed commands 做集合差，缺失、重复或意外 artifact 都会失败。

直接运行 example workspace 的 `test:e2e` 时，wrapper 会创建 invocation-local root、capability 与 ACK，不会绕过同一注册和 cleanup 协议。直接入口不会构建 package dist；先从仓库根目录执行 `bun run build`，并准备该场景要求的精确 runtime 与 Docker。cwd、script、runtime、registration、scenario 或 cleanup 任一失败都会使命令非零；primary 与 cleanup failures 按发生顺序聚合，已回收残留不会把失败改成通过。

示例共享场景 `e2e/example.ts` 用 `start:prepared` 启动示例，等到 readiness 后发一次探针请求，再停止进程并确认端口已释放。探针是示例根目录的 `e2e.probe.json`，描述一次真实的业务请求，用来证明 `src/main.ts` 把业务处理器挂到了宿主上，而不是只证明进程能启动。缺少这个文件，场景直接失败，不会退回请求 `/`。

| 字段            | 含义                                                                                                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`        | 可选，默认 `GET`，取 `GET`、`POST`、`PUT`、`PATCH`、`DELETE`                                                                                                                                                          |
| `path`          | 以单个 `/` 开头，可带查询串                                                                                                                                                                                           |
| `headers`       | 可选，字符串到字符串。有 `body` 且没给 `content-type` 时自动补 `application/json`                                                                                                                                     |
| `body`          | 可选的 JSON 请求体，`GET` 与 `DELETE` 不允许                                                                                                                                                                          |
| `body` 里的时间 | 示例的真实组合使用真实时钟，请求体里的时间必须相对现在。写成 `{"$now": 偏移毫秒}`，发送前会换成发送时刻加偏移的整数毫秒时间戳，例如 `{"$now": -1000}` 是一秒前。只允许出现在 `body`，格式必须恰好是这一个键与一个整数 |
| `status`        | 期望的状态码，必须是 200 到 299，探针只走成功路径，失败路径归单元测试                                                                                                                                                 |
| `json`          | 响应 JSON 必须包含的子集，不能为空。对象逐键比较，多出的键忽略，数组要求长度相同再逐项比较，其余值严格相等                                                                                                            |

`json` 里只写稳定的业务字段，不要写时间戳、随机 ID 这类每次都变的值。判断标准是：把 `main.ts` 里的处理器换成一个对什么都回 `ok` 的桩，探针必须失败。探针失败的具体原因，包括状态码、字段路径与期望值，在示例目录里直接运行 `bun ../../e2e/example.ts` 时会打印。经过包装器的 `bun run test:e2e` 失败时只给出退出码，不打印原因。使用自己 Docker 场景的七个示例是 `batch-reporting`、`commerce-catalog`、`cybersecurity-alert-triage`、`enterprise-platform-runtime`、`iot-telemetry`、`payments-ledger` 与 `saas-tenant-api`，它们不走共享场景，也不需要探针。`test/e2e-example-probe.test.ts` 校验探针格式，并断言每个使用共享场景的示例都有合法的探针，没有示例带着用不到的探针。

Specialized scenario 的 container/network/volume create 必须通过共享 `OwnedDocker` API 注入 owner+invocation 双标签并先持久发布 resource event。Worker 正常清理 exact pair，root 只对当前 invocation 与已注册 child owners 执行 backstop；label collision 和 foreign resource 不会被 inspect、读取 logs 或删除。Docker logs 默认关闭，仅 authenticated `safe-redacted-logs` 测试权限可读取同一 context 创建的 container，并且只返回固定行数、字符上限且经过 known-secret redaction 的 tail。

Web 的 package-owned `web-node-native` 与 built-dist `web-bridge-dist` 进入默认 suites/all。`vanilla-node`、`hono-node`、`h3-node` 与 `elysia-node` 是显式可选的原生 Fetch Handler 兼容性测试，不对应 go-like 框架桥接包；其中 `h3-node` 使用私有 H3 example 固定的依赖版本，不在运行时追踪 npm `latest`。Framework vendor dependency staging 使用 invocation-scoped secure temp，不写入仓库内 `e2e/node_modules`。

`example-task-docker` 把 `e2e/example-task-docker.test.ts` 登记为显式可选的 Docker 套件，用 `bun e2e/run.ts --suite example-task-docker` 运行，本机约两分钟。它用真实 Docker 验证 `OwnedDocker` 的 owner 加 invocation 双标签、首个资源崩溃后的 backstop、真实 worker SIGKILL、四类标签碰撞与外来 canary 不被触碰，以及密钥 canary 不出现在 Docker 日志、输出、失败信息、IPC、capability、ACK 与临时文件里。它需要 Docker 与本地已有的七个按摘要钉住的镜像，只检查本地是否存在，不会拉取，缺任何一个都会失败，所以不进入默认的 `suites` 与 `all`，也不属于 `providers`。该文件自己创建并清理 Docker 资源，执行器不为它注入套件 owner。它的 fixture 只导入 `e2e/harness`，不依赖已构建的 package dist。`test/e2e-selection.test.ts` 断言 `e2e/` 下每个 `*.test.ts` 都被某个登记的套件运行。

## 套件布局

Runtime scope 固定为 12 个套件。`runtime-core` 在 `packages/core` 运行 `test:e2e:runtimes`，其中包含原先 11 个 core 侧包的运行时 fixture。其余每个有运行时通道的插头包只登记一次：`runtime-bullmq`、`runtime-connectrpc`、`runtime-consul`、`runtime-croner`、`runtime-etcd`、`runtime-mdns`、`runtime-otel`、`runtime-pino`、`runtime-prometheus`、`runtime-winston`、`runtime-zookeeper`。Consul 的 config 与 registry、etcd 的 registry 与 store 都留在该包自己的 `test:e2e:runtimes` 里。每个 runtime 套件的命令都是 `bun run test:e2e:runtimes`。

Provider scope 保留原来的 20 个 ID。每个 ID 在拥有该插座的包目录执行 `bun run test:e2e:<socket>`，失败仍能对应到具体插座。`registry-transport-consul-docker` 从 `packages/consul` 运行 `test:e2e:registry-transport`（脚本本体仍是 `e2e/scripts/registry-transport-consul-docker.ts`）。`transport-http-node-security` 从 `packages/core` 运行 `test:e2e:transport`。

四项发布关卡已登记：

- `release-traceparent`：suites，`bun e2e/release/traceparent.ts`，需要 Bun 与 Node，无 Docker。
- `release-etcd-auth-docker`：providers，`bun e2e/release/etcd-auth-docker.ts`，Docker suite owner。它同时属于 suites，因此 `suites` 与 `all` 也会运行它。
- `release-dist-brands`：suites，`bun e2e/release/dist-brands.ts`。
- `release-binding-types`：suites，`bun e2e/release/binding-types.ts`。

`e2e/scripts/`、`e2e/soak.ts`、`e2e/grpc-soak.ts` 与 `e2e/load/web-host.ts` 使用平铺后的包路径：Winston 从 `dist/log/index.js` 与 `@go-like/core/context` 加载，Web framework 只暂存 `@go-like/core`，Consul registry transport 从 `@go-like/core/*` 与 `@go-like/consul` 导入，长时间 soak 的 RabbitMQ 与 Redis 场景分别是 `@go-like/rabbitmq` 和 `@go-like/redis`，gRPC soak fixture 是 `packages/connectrpc/test/e2e/soak-runtime.ts`。

## Registered runtimes 与工具观察

runtime scope 使用静态 registered plan，当前为上面的 12 个套件。每个 entry 在任何 consumer 启动前验证：

- registered cwd 存在且是目录；
- `package.json` 可解析；
- `scripts.test:e2e:runtimes` 是非空字符串；
- 实际执行固定 argv `bun run test:e2e:runtimes`，不解析或执行 manifest 中的 script 文本。

当前选择计划所需的工具必须成功执行，runner 会记录实际输出；任何版本值都不决定准入。runner 只探测当前选择计划需要的工具；Docker 当前只做可用性和 server version 探测，不固定 daemon 版本。

## Published、k6 与 soak

Published lane 动态发现实际 non-private publishable packages，生成并安装真实 npm tarball。Root authoring config 只检查 committed fixture 的语法与控制流，不是 package contract；staged checks 才从安装后的 `node_modules` 验证 DTS 与 package-name resolution。Node 使用 committed TypeScript 的 NodeNext 实际 emit 后在 clean environment 执行，Bun 使用 `--no-install` 防止隐藏依赖。

当前已知限制：Bun 1.4.2 的真实 HTTP Fetch 流取消有底层复现：`reader.cancel()` 或 AbortController 取消后，服务端 quiet response/socket 未在 500ms 内关闭；这与原生 gRPC HTTP/2 流测试是不同边界。失败后尚未执行的后续协议分支不算通过。证据与支持边界见 [grpc-buf README](../packages/connectrpc/README.md) 和 [能力声明](../doc/reference/claims.md)。这些是既有故障记录，不能替代当前环境的重跑结果。

gRPC 的可选本地检查由 `bun run test:e2e:grpc-soak` 执行，默认使用独立 Bun server/load 进程、30 秒、8 并发和 256 字节业务载荷，结果默认写入 `.artifacts/soak/grpc-bun.json`（Node 为 `grpc-node.json`）。使用 `bun run test:e2e:grpc-soak --runtime node` 可切换两个子进程的 runtime；`--duration 60s --concurrency 16 --payload-bytes 1024 --output .artifacts/soak/grpc.json` 可覆盖负载与结果路径。结果记录 runtime 版本、请求数、错误率、有界直方图的延迟分位数上界、RSS、HTTP/2 session 数和进程清理结果，并要求零错误、单连接复用及关闭后零活动 session。该检查使用 workspace 源码和生成代码，覆盖 loopback unary h2c，不替代 published lane、TLS、故障回归或目标部署环境的容量验证；默认不进入 CI。

k6 workload 是独立 typecheck、未 bundle 的 committed TypeScript，并由固定 digest 的 k6 `2.1.0` image 直接执行；该 image 是可复现的 soak fixture，不是支持范围。10 秒运行只证明 short lifecycle、result marker 与 cleanup path；只有真实测满至少 60 分钟的单独运行才能支持 long-duration claim。k6/soak 不属于默认有限时长 `test:e2e`。

## Runtime 与宿主机边界

go-like 的产品平台支持由所选 JavaScript runtime 对相应标准 Web API 和显式 runtime adapter 的支持决定。E2E runner 的进程启动、超时和 cleanup 是测试基础设施，不定义发布包的平台支持范围。

默认 `managed` 模式只报告本次测试运行实际观察到的退出与残留结果。内部 `--require-platform-containment` 仅用于维护 supervisor；它不产生产品兼容性声明，也不是 PR、release 或 tag 的门禁。

## 所有权与 CI 边界

场景脚本继续持有业务、协议、readiness、权限和恢复断言；root 只负责 selection、required-tool preflight、timeout/abort、Docker suite owner backstop、cleanup 和当前运行 summary。普通 Docker suite 的 backstop 按 exact `io.go-like.e2e.owner` 标签清理容器、网络和 volume；Examples 的 `OwnedDocker` 则校验 owner+invocation 标签对；观察到 owned leak 即使被代清理也仍判失败。

Committed E2E TypeScript 的 owner 为：root tests 使用 `tsconfig.test.json`，ordinary root E2E 使用 `e2e/tsconfig.json`，k6 使用 `e2e/load/tsconfig.json`，published fixture authoring 使用独立 `tsconfig.authoring.json`，package 与 example E2E 使用 owning workspace 的 `tsconfig.test.json`、必要 `tsconfig.e2e.json` 或 example `tsconfig.json`。常规检查均为 `noEmit`；published C8 的 staged NodeNext config 仍必须实际 emit。该归属由配置与贡献审查维护，不增加全仓 source scanner。

新增或修改 E2E 时，同一 PR 必须：

- 把文件纳入明确的 tsconfig owner，且不把 k6、Node、Bun 专用 globals 混入无关配置；
- 新增 runtime support 时同步更新 package `test:e2e:runtimes`、`e2e/definitions.ts`、fixture 与文档；registered plan 对已登记项 fail-closed，但不会推断未登记 support；
- 新增 example 时提供非空 `test:e2e` wrapper；specialized Docker scenario 继续使用 shared ownership/ACK API；
- 在具备 prerequisite 的真实环境运行对应 scoped 或 full E2E，并只记录实际平台与模式的 claim。

Hosted Verify 不调用完整 E2E lanes。托管 CI 先执行 frozen install，再运行 `bun run verify`，依次完成 protobuf 生成一致性与回归、格式、lint、typecheck、build、unit coverage 和覆盖率强制校验。
但 `examples/payments-ledger` 的 `test:unit:coverage` 会执行真实 PostgreSQL/NATS Docker 场景，因此该标准门禁也需要 Docker；不能称为完全无外部依赖的 unit-only 流程。
CI green 不是 full E2E green。完整 provider、runtime、examples、published 与 soak 仍须分别运行并记录结果。
