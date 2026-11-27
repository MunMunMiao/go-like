---
name: testing-contracts
description: 编写、修改、审查或清理 go-like 的单元测试与 E2E 场景，判断一个测试在被测行为改坏时是否真的会失败，或决定一个检查该放进单元测试还是 E2E 时使用。
---

# 契约测试

运行真实代码，保护被承诺的行为。覆盖率 100% 只说明代码被执行过，不说明断言有效。本技能给出判定方法、写法、自检办法和命令。必须遵守的规则和它们的来源等级在 [AGENTS.md](../../../AGENTS.md) 的“测试规范”一节。

## 如何判定

先问：把被测行为改坏，这个断言会失败吗？按答案判断，不按文件名、匹配器名称或用例数量判断。

契约指被承诺的行为，写在被测代码的注释、包 README、`doc/`、ADR 与设计文档里。内部实现细节不是契约。只改动实现细节、没有改变任何承诺行为的变异（等价变异），不能说明测试有缺口。

| 保留                                                                                                                                             | 改写或删除                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| 输入校验与错误类型、取消与截止、超时、清理与排空顺序、并发竞态与重入、重试授权、边界值、错误聚合顺序、监听器与定时器的释放、协议编码、对外导出面 | 只检查 mock 被调用，没有检查被测代码的结果                                        |
| 失败路径：拒绝、断线、部分失败、迟到的成功或失败                                                                                                 | 期望值由被测实现自己算出，或在测试里重写了一遍被测算法                            |
| 一致性套件与类型契约                                                                                                                             | `.toThrow()`、`rejects.toThrow()` 不带类型或消息，任何错误都能让它通过            |
| 有设计条款支撑的结构不变量，例如 `portable-lane`、`portable-plug`、`package-graph`、`tsdown-config`、公开 API 面                                 | 只断言 `toBeDefined`、`toBeTruthy`、`typeof` 或长度                               |
|                                                                                                                                                  | 读取源码、目录或清单再断言形状，而且没有设计条款对应                              |
|                                                                                                                                                  | 断言放在不保证执行的位置：回调、可能为空的循环、条件分支、没有 `await` 的 `.then` |

## 单元测试还是 E2E

| 场景                                                                         | 放在哪里                                                             |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 能用内存实现、注入的 `fetch` 或客户端、回环端口 0，在进程内确定性完成        | 单元测试：workspace 的 `test/`                                       |
| 需要真实容器或服务、跨进程、Bun 与 Node 两个运行时、真实 tarball、长时间运行 | E2E：包内 `test/e2e/` 或根 `e2e/`                                    |
| 提供者的一致性套件                                                           | 能在进程内运行就放单元测试，依赖 Docker 的放对应的 `test:e2e:*`      |
| 示例的业务不变量                                                             | 示例的 `test/`。`src/main.ts` 组合根由示例的 `test:e2e` 证明         |
| 单元测试里出现 Docker                                                        | 越界。已记录的唯一例外是 `examples/payments-ledger` 的 coverage 脚本 |

## 放在哪里，并确认它会被执行

动笔前先读该 workspace 的 `package.json` 里的 `test:unit`。各包的通配并不相同，通配匹配不到的文件会被静默漏跑，目前没有门禁会发现这一点。下面是 2026-11 的快照，以各自的 `package.json` 为准：

| `test:unit` 的写法                                             | 适用于                                                                                                                                          | 测试放在哪里、怎么导入                                                                                                                                                                                                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test/*.test.ts`，只匹配第一层                                 | bullmq、connectrpc、croner、file、mdns、nats、otel、pino、prometheus、protoc-gen-like、rabbitmq、redis、winston、yaml、zookeeper，以及 4 个示例 | 直接放 `test/<名字>.test.ts`，写 `../src/...`                                                                                                                                                                                                                |
| `test/*.test.ts`，只匹配第一层                                 | 仓库根的 `test/`                                                                                                                                | 直接放 `test/<名字>.test.ts`。根没有 `src/`，导入写 `../e2e/...`、`../packages/<包>/src/...`、`../tsdown.config` 或 `@go-like/*`。`scripts/*.ts` 是 CLI 入口，import 会直接执行它，测试里只能用 `join(import.meta.dir, "../scripts/<名>.ts")` 取路径后 spawn |
| `test/**/*.test.ts`，递归                                      | consul、etcd、kubernetes、vault                                                                                                                 | 可以按 `src/` 的目录分层，每多一层目录多一个 `../`                                                                                                                                                                                                           |
| `test`，目录；core 另加 `--path-ignore-patterns='test/e2e/**'` | core，以及 38 个示例                                                                                                                            | 按 `src/` 的目录分层，每多一层目录多一个 `../`                                                                                                                                                                                                               |
| `test/unit`                                                    | 示例 batch-reporting 与 enterprise-platform-runtime                                                                                             | 放在 `test/unit/` 下                                                                                                                                                                                                                                         |

导入的层数由测试文件所在目录决定：packages 与 examples 里 `test/` 第一层写 `../src/...`，嵌套一层写 `../../src/...`，每多一层目录多一个 `../`。例如 core 的 `test/web/native/` 与 `test/struct/codec/` 写 `../../../src/...`。

仓库根的 `test/fixtures/protobuf-rpc/integration.test.ts` 嵌套在子目录里，只由 `bun run test:protobuf` 运行，不在根的 `test:unit` 里。

新增文件后运行该 workspace 的 `bun run test:unit`，核对输出末尾的 `Ran N tests across M files`：文件数 M 应当加 1。仓库根的 `bun run test:unit` 先跑根 `test/`，再跑全部 workspace，核对第一段，或直接运行 `bun test --isolate --no-orphans test/*.test.ts`。M 没有加 1 时，是测试没被执行，不是断言缺口。

core 的 `test:unit` 用 `--path-ignore-patterns='test/e2e/**'` 排除 `test/e2e`。那里的三个 `*.test.ts` 由 `test:e2e:runtimes` 运行，其中 `instance.test.ts` 读取已构建的 `packages/core/dist`，所以单元通道在干净检出里不需要先构建。写成 `/e2e/` 在 Bun 1.4.4 下什么都不排除，`test/core-unit-lane.test.ts` 钉住了这一点。

## 写一个单元测试

1. **找到契约。** 读被测模块的注释、包 README 和相关 ADR，写下它承诺的行为与失败方式，再写用例。
2. **看同目录的现有测试。** 沿用它的辅助函数与写法。core 的 `test/support/helpers.ts` 提供 `deferred()` 与 `turn()`，用它们做同步点。
3. **用顶层 `test`，标题写成行为。** 例如 core 的嵌套测试：

   ```ts
   import { expect, test } from "bun:test"

   import { background } from "../../src/context/index"
   import { newProbeRegistry } from "../../src/health/index"

   test("empty readiness fails closed", async () => {
     const registry = newProbeRegistry()

     expect(await registry.check(background(), "ready")).toEqual({
       kind: "ready",
       ok: false,
       checks: []
     })
   })

   test("register rejects an invalid probe name with a TypeError", () => {
     const registry = newProbeRegistry()

     expect(() => registry.register("live", "bad name", () => {})).toThrow(TypeError)
   })
   ```

4. **失败路径用 `rejects`。** `try/catch` 容易静默通过。必须用时，让断言发生在 `catch` 之外：

   ```ts
   // 错误写法：run() 不抛错时，测试静默通过
   try {
     await run()
   } catch (error) {
     expect(error).toBeInstanceOf(TypeError)
   }

   // 正确写法
   await expect(run()).rejects.toBeInstanceOf(TypeError)

   // 必须检查错误的其他字段时
   let caught: unknown
   try {
     await run()
   } catch (error) {
     caught = error
   }
   expect(caught).toBeInstanceOf(TypeError)
   ```

   例外：被测对象可能永远不返回时，例如检验操作是否受超时约束，不要用 `rejects`。Bun 1.4.4 下它会原地等待永不 settle 的承诺，用例自己的单测超时也不会触发，整个进程一直挂着。改用 `try/catch` 采集结果，断言放在 `catch` 之外，并给用例设置较短的单测超时，缺陷出现时测试会按时失败。例子见 core 的 `test/support/hung-operations.ts`。

5. **注入替身，不连真实服务。** 提供者单测注入假 `fetch` 或客户端。假服务要对非法请求像真服务一样拒绝，宽松到任何实现都能通过的替身是虚假的安心。单元测试里 `mock.module` 只用于第三方 SDK。
6. **确定性。** 监听时绑定 `127.0.0.1` 与端口 0。等待与重试间隔做成可注入选项并设为毫秒级。优先用 `deferred()`、事件或 `turn()` 同步。毫秒级的短睡眠是现有写法，不要用长睡眠代替同步点。不要对实际耗时做紧上界断言，现有的例外见 AGENTS.md 的已知例外，新代码不要新增。不要引入 Bun 的 `setSystemTime` 或 `useFakeTimers`。少数现有测试直接替换 `Date.now` 或 `globalThis.setTimeout` 来冻结时间，新代码优先注入选项。
7. **清理。** `mkdtemp` 的目录、服务、监听器、定时器、环境变量与全局补丁，都要在 `afterEach` 或 `finally` 里还原。`spyOn(globalThis, …)`、`process.on`、`JSON.parse`、`process.env` 尤其要还原。core 的 `transport-http` 下有四个文件在模块顶层赋值 `NO_PROXY` 而不还原，那是已知例外，不要仿写。
8. **一致性套件。** 运行 `<concept>Conformance(subject)`，不要过滤套件返回的用例，也不要把 subject 的可选能力置空来绕过用例。进程内运行时，优先逐个用例注册，并沿用所在目录的标题写法：

   ```ts
   for (const conformance of registryConformance(subject)) {
     test(`provider conformance: ${conformance.name}`, conformance.run)
   }
   ```

   现有标题例如 `provider conformance: ${name}`、`conformance: ${name}`、`real filesystem conformance: ${name}`、`supported provider: …` 和裸用例名，不是完整清单。pino、prometheus、winston、otel、croner 把整套用例放在单个 `test` 里批量运行。依赖 Docker 的套件在 E2E 脚本里运行套件返回的全部用例，失败时非零退出。`subject` 是插头提供的主体对象，字段见各概念的 `<Concept>ConformanceSubject` 类型。

9. **公开导出。** 新增或删除公开导出时，同步更新该包钉住导出面的测试。例如在 `packages/yaml` 新增一个导出，会让 `exports only the lower-camel decoder` 变红。
10. **回归测试。** 修复缺陷时，先在未修复的代码上运行新测试，确认它失败，再改生产代码并确认转绿。一个修复前后都通过的测试没有复现缺陷。

## 让测试失败一次（建议的自检）

这不是必须的验收步骤，仓库没有变异测试的规则。对保护重要契约的测试，建议这样自检：

1. 先确认新文件确实被执行，见上一节的 `Ran N tests across M files`。
2. 找到这个测试保护的那几行生产代码。
3. 临时改坏它：翻转比较符，删掉一个守卫，去掉一次 `await`，把抛错改成不抛，改边界值，去掉一次清理调用，交换两步的顺序，吞掉一个错误。
4. 先运行你的测试文件，应当变红。再运行整个 workspace 的 `bun run test:unit`。如果仍然全绿，而改坏的是承诺的契约，说明有缺口，补断言。如果被其他测试抓住，就没有缺口。
5. 立即还原，用 `git diff` 确认生产代码没有留下任何改动。不要提交变异。
6. 多人或多个 agent 同时改同一目录时，不要在共享的工作树里改，在一份复制出来的副本里做。macOS 上 `cp -Rc` 是写时复制，几乎不占磁盘空间。

## E2E 场景脚本

- 包内 `test/e2e/` 下的场景脚本通常不以 `.test.ts` 命名，由包的 `test:e2e*` 脚本直接运行。例外是 core 的 `test/e2e/*.test.ts`，由 `test:e2e:runtimes` 用 `bun test` 运行。登记表与 harness 在根 `e2e/`，登记表是 `e2e/definitions.ts`。
- 脚本自己持有业务、协议、readiness、权限与恢复断言，失败必须非零退出。只检查退出码为 0 而不检查业务结果，不构成断言。
- published 通道只经安装后的包名解析，不能回落到 workspace 源码。export 目标缺失的物理产物必须失败，合法产物必须能导入。
- 资源由创建者清理，并给出进程身份、排空与退出证据。普通 Docker suite 的脚本从环境变量 `GO_LIKE_E2E_OWNER` 读取 owner，给每个 container、network、volume 加标签 `io.go-like.e2e.owner=<owner>`，backstop 按这个 exact 标签清理。清理后用同一个 owner 标签独立清点，仍有 owned 资源就判失败，即使已被代清理。specialized scenario 与示例通过共享的 `OwnedDocker` 注入 owner 加 invocation 双标签，并校验这对标签，清理与清点也按这对标签，仍有残留同样判失败。检测遗留进程时先断言残留，最后做自身清理。
- 按场景种类登记，同一变更里完成：runtime 支持要同步包的 `test:e2e:runtimes`、`e2e/definitions.ts` 的 `runtime()` 与 fixture；provider 场景要加包的 `test:e2e:<socket>` 并用 `provider()` 登记；示例要提供非空的 `test:e2e` 包装脚本；使用共享场景 `e2e/example.ts` 的示例还要有 `e2e.probe.json`，格式见 `e2e/README.md`。新文件必须归属一个明确的 tsconfig：包与示例的 E2E 用所属 workspace 的 `tsconfig.test.json`、必要时的 `tsconfig.e2e.json` 或示例的 `tsconfig.json`。同时更新文档。
- fixture 的 preload 可以用 `mock.module` 替换仓库内部模块来注入失败，但不要写进场景断言脚本。
- 需要 Docker 才能运行而当前环境没有 Docker 的场景，在交付说明里写明没有运行，不要假装验证过。

## 清理与审查已有测试

对每个测试问这十个问题：

1. 被测行为改坏时它会失败吗？
2. 标题与断言一致吗？
3. 断言的是行为，还是替身的调用记录？
4. 契约里的错误、取消、超时与部分失败有断言吗？
5. 是否依赖实际耗时、固定端口、用例顺序或共享的全局状态？
6. 它真的会被执行吗？通配、条件、没有 `await` 的承诺都要查。
7. 临时目录、服务、子进程、环境变量与全局补丁都还原了吗？
8. 它与别的用例重复吗，是否只测 getter 或 `typeof`？
9. 它违反 [AGENTS.md](../../../AGENTS.md) 的哪一条规则？
10. 有没有 `any`、没有说明的 `@ts-expect-error`、复制粘贴的辅助函数？

清理的做法：

- 混合用例只删无效或越界的断言，保留驱动步骤和有效断言。整条用例都无效才删用例，整个文件都无效才删文件，随后清理无用的导入与辅助函数。
- 失败的业务测试要保留并如实报告。修复产品行为是另一项需要明确范围的工作。
- 不通过 `skip`、`only`、扩大排除、关闭隔离或吞掉异常来换绿，不把行为测试改成读源码。

## 命令

| 目的                                                                | 命令                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单个测试文件                                                        | `cd packages/<包> && bun test --isolate --no-orphans <文件>`；根目录的测试在仓库根运行                                                                                                                                                               |
| 一个 workspace                                                      | `cd <workspace> && bun run test:unit`                                                                                                                                                                                                                |
| 带覆盖率                                                            | `bun run test:unit:coverage`，`examples/payments-ledger` 会调用 Docker                                                                                                                                                                               |
| 根 `test/` 第一层与全部 workspace                                   | `bun run test:unit`                                                                                                                                                                                                                                  |
| 全部门禁                                                            | `bun run verify`，需要 Docker                                                                                                                                                                                                                        |
| 随机顺序，每个测试文件重跑两遍，模块顶层与 `beforeAll` 也会执行两次 | `bun run test:stability`                                                                                                                                                                                                                             |
| 两个并行 worker                                                     | `bun run test:parallel`                                                                                                                                                                                                                              |
| E2E                                                                 | `bun run test:e2e:suites`、`:providers`、`:runtimes`、`:examples`、`:published`，或 `bun run test:e2e`。它们先构建。suites（含 provider 与 `release-etcd-auth-docker`）、providers、examples 与 `test:e2e` 需要 Docker，runtimes 与 published 不需要 |
| Docker 归属与崩溃恢复，显式可选，需要 Docker 与本地镜像             | `bun e2e/run.ts --suite example-task-docker`                                                                                                                                                                                                         |
| 60 分钟 soak                                                        | `bun run test:e2e:soak`                                                                                                                                                                                                                              |

## 证据与交付

一个结果只允许说它实际证明的话。聚焦的单元测试通过，只说明这些用例在这条命令下通过。`bun run verify` 通过，只说明记录的这一串检查在这棵树与这个环境下通过。完整对照见[验证说明](../../../doc/reference/verification.md)的“What a result allows you to say”。Verify 工作流只运行 `bun run verify`，绿色不含 E2E。发布工作流在 `verify` 之后运行默认的有限时长 E2E 矩阵与 `bun audit --prod`，其中不含显式可选的套件，包括兼容性套件与 `example-task-docker`。两者都不运行 soak。

交付说明要写清：候选提交、工具版本、运行了什么命令、真实退出码、用例与文件计数、清理结果、剩余失败与未验证项、是否新增跳过规则。测试数量减少不代表断言修好。本技能不授权提交、推送或发布。
