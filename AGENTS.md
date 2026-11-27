# 仓库指南

本文件目前只固化测试规范。其他约定以 [README](README.md)、[研究资料](research/README.md) 和各设计文档为准。

## 测试规范

写、改、审查或清理测试之前，先读 [testing-contracts 技能](.agents/skills/testing-contracts/SKILL.md)。它给出判定方法、步骤、命令和自检办法。下面的规则按来源分四级，「判定标准」一节是审查与写作时用的判断方法，不属于这四级：

- **D 文档明文：** [ADR 0002](research/adr/0002-build-runtime-and-coverage.md)、[验证模型](research/validation/test-model.md)、[E2E README](e2e/README.md)、[验证说明](doc/reference/verification.md)、[工具链策略](research/validation/toolchain-policy.md)，以及[插座与插头设计](research/designs/socket-plug-architecture/README.md)与[决策记录](research/designs/socket-plug-architecture/decisions.md)的 D6、D12、D32、D47。
- **E 工具强制：** 各 `bunfig.toml`、`scripts/verify-coverage.ts`、oxfmt、oxlint 与 `tsc`。
- **C 约定：** 「写法约定」一节。它来自对现有测试的统计，文档没有明文。新代码沿用，现有的出入见「已知例外」。
- **U 用户指令：** 行为修复先留回归测试，不靠削弱测试换绿，Bun 是开发运行时。

### 分类与范围

- 只有两类测试：单元测试与 E2E。覆盖率输出不是第三类。目录、scope 与命令只表示执行范围，不代表质量等级。
- 单元测试是不依赖外部服务的确定性测试。位于各 workspace 的 `test/` 下，使用 `bun:test`，由 `bun test --isolate --no-orphans` 运行，默认单测超时 10 秒，`examples/batch-reporting` 与 `examples/enterprise-platform-runtime` 为 30 秒。已记录的例外：`examples/payments-ledger` 的 coverage 脚本会执行真实 PostgreSQL 与 NATS 的 Docker 场景，所以 `bun run verify` 需要 Docker。
- 覆盖率门禁：每个 workspace 的已加载生产模块必须达到 100% 行与函数覆盖，纯类型模块与 `examples/*/src/main.ts` 组合根除外，不要求分支覆盖。
- E2E 证明组合行为：真实进程、协议、服务、跨运行时和发布产物。场景脚本自己持有业务、协议、readiness、权限与恢复断言。根 runner 只负责选择、预检、超时、清理与汇总。声明了一个 suite 或生成了 summary，不等于执行过该场景。
- Bun 是开发运行时，测试可以充分使用 Bun 与 `node:*`。可移植入口只使用 ECMAScript 与标准 Web API，Node listener、进程信号、UDP、文件监听与第三方原生 SDK 放在显式的 runtime 子路径或 provider 包。不要仅为证明 Node 兼容而新增测试通道。
- 单元测试不以 `dist` 为输入。发布包是否可安装，由 published 通道用真实 tarball 验证，且只经安装后的包名解析，不能回落到 workspace 源码，export 目标缺失的物理产物必须失败。

### 一致性套件、类型契约与示例（D 级）

- 一致性套件：core 以 `<concept>Conformance(subject)` 发布（D32）。插头与 core 自带的实现都要运行它，不得过滤套件返回的用例，也不得把 subject 的可选能力置空来绕过用例。在进程内运行时，优先把返回的每个用例注册成单独的 `test`（设计的使用说明）。依赖 Docker 的套件放在 E2E 脚本里，运行返回的全部用例，失败时非零退出。标题的写法见「写法约定」。
- 插头的源码只导入 core 的公开子路径和自身文件，不导入其他插头，也不导入 `@go-like/core/src/...` 等非公开文件（设计的导入方向准则）。插头的测试沿用同一方向，现有的一处例外见「已知例外」。
- 类型契约由编译器验证：公开类型的契约与负向断言放在随 `tsconfig.test.json` 一起 `typecheck` 的测试文件里，不用运行时断言代替（ADR 0002 第 7 条）。
- 每个 `examples/*` 有自己的 `test/` 和非空的 `test:e2e` 包装脚本。`src/main.ts` 组合根由 E2E 证明，不由单测证明（ADR 0002 第 7 条，`scripts/verify-coverage.ts` 强制）。使用共享场景 `e2e/example.ts` 的示例还要在根目录放 `e2e.probe.json`，用一次真实业务请求证明处理器已挂载，格式见 [E2E README](e2e/README.md)，`test/e2e-example-probe.test.ts` 强制。

### 判定标准（判断方法，不属于上面四级）

先问：被测行为被改坏时，这个测试会失败吗？再问：

- 断言检验的是被测代码的输出、副作用或对外承诺的契约，还是替身的调用记录，或者由被测实现自己算出的期望值？
- 契约里的错误、取消、超时、部分失败和边界值有断言吗？
- 覆盖率只证明被执行过，不证明断言有效。不要为凑覆盖率写没有有效断言的测试。

### 不要写的测试

- 不写自证型仓库自检：读取源码、目录或清单，再断言它们符合预设形状。结构类测试必须能对应到设计条款，例如 `portable-lane`（D12、D47）、`portable-plug`（设计 3.3）、`package-graph`、`tsdown-config` 和公开 API 面测试。core 里还有读取源码的结构测试：`struct/source-portability` 对应 ADR 0002 第 6 条，`internal/instance` 对应 D6。新增结构测试前先找到对应的条款。
- 不删除负向用例与信任边界验证。收敛重复的自证体系，不等于删掉它们。
- 不让一种证据冒充另一种。mock、健康 HTTP、通过数、清理记录各答一种问题。memory 实现不证明跨进程或厂商协议行为，短 soak 不支持长时结论，单个 suite 通过不代表整个矩阵通过。
- 不以工具版本号决定通过或执行资格。只记录观察到的版本。工具缺失、启动失败、超时、异常终止、非零退出和消费者失败才让运行失败。

### 写法约定（C 级）

- 会被 `test:unit` 执行的测试用 `bun:test` 的顶层 `test("…", …)`，需要分组时才用 `describe`。不使用 `it`、快照和 `.skip/.only/.todo`。`*.type-test.ts` 只由 `typecheck` 覆盖，不会被 Bun 执行，其中的 `it` 不要仿写。标题用英文完整句，现在时，描述行为与结果。
- 被测模块用相对路径导入，层数由测试文件所在目录决定：packages 与 examples 里 `test/` 第一层写 `../src/...`，每多一层目录多一个 `../`。core 的公共面与跨包能力用 `@go-like/*` 包名。仓库根的 `test/` 没有 `src/`，改从 `../e2e/...`、`../packages/<包>/src/...`、`../tsdown.config` 或 `@go-like/*` 导入。`scripts/*.ts` 是 CLI 入口，import 会直接执行它，测试里只能用 `join(import.meta.dir, "../scripts/<名>.ts")` 取路径后 spawn。
- 不访问外部主机。需要监听时绑定 `127.0.0.1` 与端口 0，不写固定端口。提供者单测注入假 `fetch` 或客户端，不连真实服务。
- 不使用 Bun 的 `setSystemTime` 与 `useFakeTimers`。等待、重试与轮询间隔优先做成可注入的毫秒级选项。同步优先用 `deferred()`、事件或 `turn()`，毫秒级的短睡眠是现有写法，不要用长睡眠代替同步点，也不要对实际耗时做紧上界断言。
- 临时目录用 `mkdtemp`，并在 `afterEach` 或 `finally` 中清理。单元测试里修改 `process.env` 或全局对象（`spyOn(globalThis, …)`、`process.on`、`JSON.parse`）必须在 `finally` 或 `afterEach` 中还原。单元测试里 `mock.module` 只用于第三方 SDK。
- 失败路径优先用 `await expect(promise).rejects…`。`try/catch` 容易静默通过，写法见技能。被测对象可能永不返回时，`rejects` 在 Bun 1.4.4 下会一直等待，例外也见技能。
- 一致性套件的用例标题沿用所在目录已有的写法，现有的写法例如 `provider conformance: ${name}`、`conformance: ${name}`、`real filesystem conformance: ${name}`、`supported provider: …` 和裸用例名，不是完整清单。
- 公开类型用各包的 `test/**/*public-types.ts` 钉住，负向断言用带说明的 `@ts-expect-error` 写在其中。core 的 `transport/negative-types.ts` 是类型级断言的个别例外，不作模板。
- 新增测试文件前，先确认所在 workspace 的 `test:unit` 通配能匹配到它。各包的通配写法不同，见技能。新增或删除公开导出时，同步更新该包的公开 API 面测试。

### E2E 的资源、命名与登记

- 资源由创建者清理，需要进程身份、排空与退出证据。禁止全局 prune，禁止按相似名称猜归属。普通 Docker suite 的 backstop 按 exact owner 标签清理。specialized scenario 与示例必须通过共享的 `OwnedDocker` 注入 owner 加 invocation 双标签，并校验这对标签。清理后用同一套标签独立清点容器、网络与卷，普通 suite 用 owner 标签，specialized scenario 与示例用 owner 加 invocation 标签对。仍有残留就判失败，即使已被代清理。
- 检测遗留子进程时，先断言残留，最后才做测试自身的清理。不要让 runner 的自动清理掩盖被测对象的缺陷。
- 上游运行时缺陷要保留版本与最小复现，不通过库层绕过来制造通过。
- 包内 `test/e2e/` 下的场景脚本通常不以 `.test.ts` 命名，由包的 `test:e2e*` 脚本直接运行。例外是 core 的 `test/e2e/*.test.ts`，由 `test:e2e:runtimes` 用 `bun test` 运行。
- 新增或修改 E2E 时，按场景种类在同一变更里登记：runtime 支持要同步包的 `test:e2e:runtimes`、`e2e/definitions.ts` 的 `runtime()` 登记与 fixture，provider 场景要加包的 `test:e2e:<socket>` 并用 `provider()` 登记，示例要提供非空的 `test:e2e` 包装脚本。新文件必须归属一个明确的 tsconfig。
- E2E fixture 的 preload 可以用 `mock.module` 替换仓库内部模块来注入失败，但不要写进场景断言脚本。

### 红线

- 失败不是删除、跳过或放宽断言的理由。不用 skip、only、扩大排除、关闭隔离或吞掉异常来换绿。
- 行为修复先留下能复现缺陷的回归测试：新测试要先在未修复的代码上运行并确认失败，再改生产代码并确认转绿。复用已有的测试框架。不为文案、简单配置或仅映射实现的检查机械新增测试。
- 混合用例只删无效或越界的断言，保留驱动步骤和有效断言。整条用例都无效才删用例，整个文件都无效才删文件。不要把行为测试改成读源码。

### 已知例外

这些是已核实的现状，不是可以效仿的做法。修复后删除对应条目。

- core 的 `test/transport-http/` 下 `http-route`、`service`、`stream`、`node-host` 四个测试文件在模块顶层赋值 `process.env.NO_PROXY`，没有还原。core 的 `test/e2e/transport-http-node-e2e.ts` 与 `transport-http-stream-runtime.ts` 两个 E2E 脚本同样在顶层赋值而不还原。
- core 的 `test/internal/instance.test.ts` 不能在 `--rerun-each` 下运行：`first registration succeeds` 等四个用例依赖进程内的注册表状态，第二次迭代时已被占用，在未改动的树上 `--rerun-each=5` 有 8 个失败。
- `packages/connectrpc/test/rpc-units.test.ts` 导入了 core 的内部模块 `../../core/src/web/request-context`。
- 多个插头把一致性套件放在单个 `test` 里批量运行，而不是逐个用例注册。
- 15 个包、4 个示例与仓库根使用平铺的 `test/*.test.ts` 通配，平铺通配不会收集嵌套文件。仓库根现有的嵌套测试 `test/fixtures/protobuf-rpc/integration.test.ts` 由 `test:protobuf` 显式运行，新增的嵌套测试若不另行登记，就会被静默漏跑，目前没有门禁发现这一点。
- 17 个测试文件直接替换 `Date.now`、`globalThis.setTimeout` 或 `clearTimeout`。多个单元测试对实际耗时做数百毫秒的上界断言，例如 core 的 `client/stream-buffering.test.ts`、`broker/conformance.test.ts`、`job/conformance.test.ts` 与 `transport-http/f8-body.test.ts`。
- 大量单元测试用 `Bun.sleep` 或 `setTimeout` 做毫秒级的短睡眠再断言。
- `packages/yaml` 没有独立的类型测试文件，负向类型断言写在 `yaml.test.ts` 的 `if (false)` 块里。

### 验收

1. 改动所在 workspace 的 `bun run test:unit`，用于快速反馈。
2. `bun run verify`：protobuf 回归、格式、lint、类型检查、构建、发布清单、单元覆盖率。需要 Docker。
3. 涉及真实服务、运行时或发布产物的改动，另外运行对应范围的 `bun run test:e2e:*`，并记录实际运行的范围。改动 Docker 归属、`OwnedDocker` 或崩溃恢复相关的代码，还要运行显式可选的 `bun e2e/run.ts --suite example-task-docker`。它需要 Docker 与本地已有的、按摘要钉住的镜像，不会拉取镜像。
4. 涉及并发、定时器或共享状态的改动，手动运行 `bun run test:stability`，必要时运行 `bun run test:parallel`。它们不在 CI 里。

Verify 工作流（PR 与 main）只运行 `bun run verify`，绿色不含 E2E。发布工作流在 `verify` 之后运行默认的有限时长 E2E 矩阵（`bun run test:e2e`，不含显式可选的套件：兼容性套件 `vanilla-node`、`hono-node`、`elysia-node`、`h3-node`，以及依赖本地镜像的 `example-task-docker`）与 `bun audit --prod`。两者都不运行 soak。所以 Verify 的绿色不等于 E2E 通过，发布工作流的绿色也不证明 soak 与显式可选套件。

交付说明要写清：候选提交、工具版本、运行了什么命令、真实退出码、用例与文件计数、清理结果、剩余失败与未验证项、是否新增跳过。命令没有运行、超时或失败，如实报告，不包装成成功。
