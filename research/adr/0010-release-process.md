# ADR 0010：发布流程

> 决策记录快照：保留背景、取舍与验证边界；操作步骤以 [RELEASING.md](../../RELEASING.md) 为准。

日期：2026-11-18

状态：已提出，待维护者确认。首次发布后复核“未验证项”。

## 背景

[SECURITY.md](../../SECURITY.md) 要求：启用 npm 发布前，必须通过独立变更定义版本、首次建包、失败恢复和 tag 策略，凭据使用受保护环境与短期授权，不保存长期 token。

2026-11-18 的生产就绪度审计发现三个相关缺口：

- 源 manifest 的 `publishConfig.directory` 被 npm 与 bun 忽略。在包目录直接发布会产出 `exports` 指向不存在的 `./src` 的坏包。该问题已复现。
- 仓库没有发布 workflow、tag 约定和变更记录。
- CI 的 `verify` 不运行发布包通道、发布关卡与完整 E2E。

20 个包锁步同版本，18 个插头对 `@go-like/core` 写精确对等依赖，所以发布集合不完整时无法安装。

## 决策

1. **只暂存，不公开。** 工作流使用 npm 可信发布（OIDC）执行 `npm stage publish`，npm 侧只允许暂存。维护者用 2FA 批准后才公开。自动化因此没有让包公开的权限。
2. **两个作业，权限分离。** `gate` 运行第三方代码，没有 `id-token`。`stage` 有 `id-token` 与 environment `npm`，只运行 `scripts/release.ts`，不安装依赖、不构建。两个作业的检出都固定在事件的提交上。
3. **打包一次。** `gate` 打包 20 个包并写 `release.json`，记录版本、提交与每个 tarball 的 sha512 与 sha1。`stage` 校验这些字节、提交，以及检出的版本和包集合，再暂存。
4. **锁步版本与 tag。** 根 `version` 是唯一来源，`bump` 与 `check` 维护锁步。tag 是带注解的 `vX.Y.Z`，必须等于根 `version`，提交必须在 `main` 上。预发布版本使用其第一个标识符作为 dist-tag，永远不是 `latest`。标识符必须以字母开头，且不能是 `latest`、`x` 或 `v` 加数字，因为 npm 拒绝形如 SemVer 范围的 tag。
5. **发布清单检查进入每个 PR。** `release:check` 接入 `verify`，校验源 manifest 的发布守卫与精确对等依赖，以及 dist 清单的 `repository.url`、`publishConfig` 与 `exports`。`packages/` 下不允许 private 包与重名包，避免静默少发。
6. **直接发布守卫。** 源 manifest 增加会失败的 `prepublishOnly`，并删除无效的 `publishConfig.directory`。`check` 会真的执行守卫并要求非零退出码。dist 清单不含 `scripts`，不受影响。
7. **脚本不信任 `release.json`。** 它来自运行第三方代码的作业，所以进入命令行的字段先过白名单，所有子进程用参数数组而不经 shell。查询 registry 失败时不假定“包不存在”，只有 `E404` 才算不存在，其余错误立即中止。选项解析是严格的，拼错的 `--dry-run` 不会变成真实暂存。
8. **失败恢复。** 暂存可撤销，批准不可撤销，所以任何异常先拒绝，再重来。已公开的坏版本只能 `npm deprecate` 并发布下一个补丁版本。先批准 `@go-like/core`，第一个批准动作失败即停止。`stage` 拒绝让 `latest` 回退的发布。
9. **首次建包。** 本机暂存一次让 npm 创建包，拒绝暂存版本，再配置可信发布。这一步用逐包循环，不使用整体失败即停的 `stage`。首次正式发布使用比建包时更高的版本。

## 否决的方案

- **直接 `npm publish`。** 一次点击公开 20 个不可撤销的版本，且自动化拥有公开权限。否决。
- **长期 `NPM_TOKEN`。** 违反 SECURITY.md，泄露后持续有效。否决。
- **在 `stage` 作业里重新构建。** 把第三方代码放进有 `id-token` 的作业。否决。残余风险是 `gate` 能改写 tarball，由冻结锁文件、provenance 与人工审查缓解。
- **environment 必需审批人。** 仓库只有一名协作者。禁止自我审批会让作业永远等待，否则没有独立性。待有第二名维护者后再启用。
- **`release.ts` 自动创建 GitHub Release。** 会让 `stage` 作业获得 `contents: write`。改为手工。
- **固定 Node 与 npm 版本。** 违反[工具链策略](../validation/toolchain-policy.md)。改为能力探测：缺少 `npm stage publish` 就失败。
- **显式传 `--provenance`。** 本机建包会被 npm 拒绝，CI 的可信发布本来就自动生成 provenance。

## 后果

- 发布需要维护者在场批准。这是刻意的人工门点。
- 首次发布前必须完成仓库之外的一次性准备：npm 组织、可信发布配置、GitHub environment 的标签策略与 tag ruleset。
- `gate` 作业包含完整 E2E 与 `release-disabled-cost` 门禁。该门禁在审计时于作者机器的 Bun 上九次失败八次，发布前需要先校准或修复。这是首次发布的已知阻断项，不是流程缺陷。
- 同一时间只能发布一个 tag，`release` 并发组只保留一个排队的 run。
- 每个 `verify` 多一次 `release:check`，真实仓库约 0.1 秒。
- 各语言的 `verification.md` 需要同步 `verify` 序列里新增的 `release:check`。

## 验证与未验证项

已验证：

- `test/release.test.ts` 覆盖 `check`、`bump`、`pack`、`stage`、`verify` 的主路径与上述各项拒绝分支，`pack` 用真实 `npm pack`，`stage` 与 `verify` 用 PATH 上的假 npm。
- 对真实仓库运行 `check` 与 `pack`。
- 对真实仓库的 20 个打包产物，用本机 npm 11.20 运行 `release.ts stage --dry-run`：20 个包都通过 `npm stage publish --dry-run`。这一步只读取 registry，没有写入。
- 在不含未跟踪草稿的副本里完整运行 `bun run verify`。
- `release.yml` 的 YAML 语法正确，所有 Action 固定提交 SHA，`run` 步骤没有表达式插值，`upload-artifact` 的 `overwrite` 等输入名已对照固定提交上的 `action.yml`。

没有验证：

- 真实的 `npm stage publish` 写入、批准、`npm trust`，以及 `release.yml` 在 GitHub 上的实际运行。
- 占位版本 `0.0.0-stage` 及其 dist-tag。官方的暂存文档同时写着包必须存在，需要对照。
- 被拒绝的暂存版本能否再次暂存。
- 暂存是否算可信发布配置的“首次成功发布”。
- 批准后 provenance 是否保留。
- 批量批准是否对账号开放。
- environment 的标签部署策略是否放行 tag 触发的部署。
- `gate` 作业在 GitHub 托管 runner 上的耗时。声明的 E2E 超时预算合计远超实测，240 分钟的上限来自预算而不是实测。
