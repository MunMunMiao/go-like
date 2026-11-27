# 发布流程

本文是维护者手册，说明如何把 20 个 `@go-like/*` 包发布到 npm。决策与取舍见 [ADR 0010](research/adr/0010-release-process.md)，安全边界见 [SECURITY.md](SECURITY.md)。

当前没有任何包发布过。第一次发布前必须先完成“一次性准备”，并处理“发布前预检”里的已知阻断项。

## 原则

- **自动化只暂存，不公开。** 工作流用 OIDC 可信发布执行 `npm stage publish`，包进入 npm 暂存区。维护者用 2FA 在 npmjs.com 或 CLI 批准后，包才公开。
- **打包一次，发布同一份字节。** `gate` 作业打包并上传，`stage` 作业只校验并暂存这些 tarball。
- **20 个包锁步同版本。** 根 `package.json` 的 `version` 是唯一来源。内部对等依赖写精确版本。
- **tag 即版本。** 带注解的 `vX.Y.Z` 必须等于根 `version`，提交必须在 `main` 上。
- **出错先拒绝，再重来。** 暂存可撤销，批准不可撤销。npm 不允许覆盖已公开的版本。
- **不使用长期 token。** 仓库与 workflow 不保存 npm token。

## 角色与信任边界

| 作业或角色 | 权限                                                          | 运行的代码                                    |
| ---------- | ------------------------------------------------------------- | --------------------------------------------- |
| `gate`     | 只有 `contents: read`，没有 `id-token`，没有 secret           | 第三方依赖、构建、全部测试                    |
| `stage`    | `contents: read` 与 `id-token: write`，绑定 environment `npm` | 只有 `scripts/release.ts`，不安装依赖、不构建 |
| 维护者     | npm 账号 2FA                                                  | 审查并批准暂存包                              |

`gate` 里的任何代码都能改变 tarball 的内容，`stage` 无法重新构建它们。这是已知的残余风险。缓解办法是冻结锁文件、精确依赖版本、公开仓库的 provenance，以及批准前人工核对暂存包。

工作流里“tag 提交在 `main` 上”的检查只是数据校验，因为工作流文件随 tag 提交一起变化。真正的边界是 tag 权限规则加 npm 2FA 批准。

`release.ts` 的边界：CI 暂存只经 `release.yml` 与 `scripts/release.ts`。首次建包与最终批准是维护者手工操作，首次建包会产生公开的占位版本。

## 一次性准备

下列步骤都在仓库之外，工作流无法代做。

0. **本机 npm 能力。** 暂存需要 npm 11.15.0 以上，可信发布需要 11.5.1 以上。`npm trust` 与批准需要交互式 2FA 登录。

   ```bash
   npm stage publish --help >/dev/null && npm trust --help >/dev/null && echo ok
   ```

1. **npm 组织。** 在 npmjs.com 创建组织 `go-like`，所有维护者账号启用 2FA。
2. **漏洞私密报告。** SECURITY.md 把它列为发布阻断项。2026-11-18 的读数是已启用，发布前再确认一次：

   ```bash
   gh api repos/MunMunMiao/go-like/private-vulnerability-reporting
   ```

3. **GitHub environment `npm`。** 部署策略只允许 `main` 分支，tag 触发的发布会被拒绝。改为只允许标签 `v*`。
   - 网页：Settings → Environments → npm → Deployment branches and tags → Selected branches and tags，删除 `main` 分支规则，新增类型为 Tag 的 `v*`。
   - 或 API：

     ```bash
     gh api -X POST repos/MunMunMiao/go-like/environments/npm/deployment-branch-policies -f name='v*' -f type=tag
     id=$(gh api repos/MunMunMiao/go-like/environments/npm/deployment-branch-policies --jq '.branch_policies[] | select(.name=="main") | .id')
     gh api -X DELETE repos/MunMunMiao/go-like/environments/npm/deployment-branch-policies/$id
     ```

4. **审批人。** 当前仓库只有一名协作者，启用必需审批人与“禁止自我审批”会让 `stage` 永远等待，启用审批人而不禁止自我审批则没有独立性。单维护者模式下不设审批人，npm 的 2FA 批准是唯一的人工门点。增加第二名维护者后，再设置必需审批人并关闭管理员绕过。
5. **tag 规则。** 为 `v*` 创建 tag ruleset，限制创建、更新与删除，bypass 名单加入发布维护者。给 `main` 增加禁止强推与禁止删除的规则。拥有 bypass 的维护者仍然能移动 tag，工作流因此把检出固定在事件的提交上。
6. **预检。** 只读命令，应输出 `tag v*`，且 `main` 规则不在其中：

   ```bash
   gh api repos/MunMunMiao/go-like/environments/npm/deployment-branch-policies --jq '.branch_policies[] | .type + " " + .name'
   gh api repos/MunMunMiao/go-like/rulesets --jq '.[] | .name + " " + .target + " " + .enforcement'
   ```

7. **建包。** 可信发布按包配置，包必须先存在，npm 暂不支持用 OIDC 创建新包。在维护者本机用自己的凭据暂存一遍，npm 会为不存在的包先发布公开占位版本 `0.0.0-stage`。再到 npmjs.com 的 Staged Packages 拒绝这些暂存版本。

   ```bash
   bun install --frozen-lockfile
   bun run build
   bun scripts/release.ts pack --out .artifacts/release/bootstrap
   for tgz in .artifacts/release/bootstrap/*.tgz; do
     npm stage publish "$tgz" --tag bootstrap --access public || echo "FAILED $tgz"
   done
   for name in $(for f in packages/*/package.json; do node -p "require('./$f').name"; done); do
     npm view "$name" version >/dev/null 2>&1 || echo "MISSING $name"
   done
   ```

   逐包循环而不是 `release.ts stage`，因为单个包失败时要继续处理其余包，再重试失败项。不应有 `MISSING` 输出。建包用的是当前版本的 tarball，首次正式发布因此必须使用更高的版本，见“每次发布”第 1 步。

8. **可信发布配置。** 在准备打 tag 的前一刻执行。新配置必须在 2 天内完成首次成功发布，也就是批准后公开，仅仅暂存不算。过期的配置不可编辑，只能删除重建。

   ```bash
   for name in $(for f in packages/*/package.json; do node -p "require('./$f').name"; done); do
     npm trust github "$name" --file release.yml --repo MunMunMiao/go-like --env npm --allow-stage-publish -y
     sleep 2
   done
   npm trust list @go-like/core
   ```

   只允许 `npm stage publish`，自动化因此永远没有让包公开的权限。

9. **包设置。** 每个包在 npmjs.com 的 Settings 里选 “Require two-factor authentication and disallow tokens”。

## 发布前预检

1. 在发布提交上本地运行完整门禁，不要等 CI：

   ```bash
   bun run verify
   bun run test:e2e
   ```

2. 已知阻断项：`release-disabled-cost` 是 20 纳秒的计时门禁，2026-11-18 在作者机器的 Bun 上九次失败八次，Node 上通过。它包含在 `test:e2e` 里，失败会让 `gate` 作业停在 tag 之后。首次发布前先校准阈值或修复开销，再打 tag。
3. 在发布提交上运行 60 分钟 soak，结果写进 GitHub Release 说明。工作流不判定 soak：

   ```bash
   bun run test:e2e:soak
   ```

## 每次发布

1. 在 `main` 上提交版本变更。首次正式发布必须高于建包时的版本，例如：

   ```bash
   bun scripts/release.ts bump 0.1.0
   bun install
   ```

   在 `CHANGELOG.md` 把 `Unreleased` 的条目移到 `## [X.Y.Z] - YYYY-MM-DD`。`bun install` 会刷新 `bun.lock` 里的工作区版本，提交这个变化。合并后 `bun run verify` 会检查锁步与发布清单。

2. 在 `main` 的该提交上打带注解的 tag 并推送：

   ```bash
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

   同一时间只发布一个 tag。`release` 并发组只保留一个排队的 run，发布进行中再推送新 tag 会替换排队的 run。

3. `release.yml` 的 `gate` 作业运行 verify、完整 E2E、运行时依赖审计、tag 与变更记录检查，然后打包上传。作业超时为 240 分钟。预发布版本（`X.Y.Z-rc.N`）使用 `rc` 这样的 dist-tag，不会成为 `latest`。
4. `stage` 作业把 20 个包暂存到 npm，先暂存 `@go-like/core`。作业日志里每个包有一行 `staged <name>@<version>`。`stage` 只在 tag 推送时运行，手动触发不会暂存。
5. **审查暂存包。** 等 npmjs.com 的 Staged Packages 里每个包显示自动校验完成，再检查版本、dist-tag 与 SHASUM。SHASUM 与 `gate` 作业摘要表里的 shasum 列对照，需要时下载检查：

   ```bash
   npm stage list @go-like/core
   npm stage download <stage-id>
   ```

6. **批准。** 先单独批准 `@go-like/core`，等 `npm view @go-like/core@X.Y.Z version` 能看到，再批准其余 19 个。npmjs.com 的批量批准可能尚未对账号开放，可逐个批准。第一个批准动作失败就停止，按“失败恢复”处理。
7. 取回 `gate` 作业的产物并核对：

   ```bash
   gh run download <run-id> -n release -D release
   bun scripts/release.ts verify --from release --wait 1800
   ```

   `verify` 默认最多等 600 秒，逐个批准时用 `--wait 1800`。它比对每个包的 integrity 与 dist-tag，遇到 registry 错误立即失败。再确认 npmjs.com 上每个包显示 provenance。

8. 在 GitHub 创建 Release：引用 `CHANGELOG.md` 的该版本段落、soak 结果与 provenance 链接。工作流没有 `contents: write` 权限，这一步由维护者手工完成。

## 失败恢复

任何要重跑的场景，都在 Actions 页面选 “Re-run failed jobs”，不要选 “Re-run all jobs”。

| 状态                                                   | 处理                                                                                                                                                                                                     |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gate` 失败，或 `stage` 在首个成功暂存之前被拒绝或取消 | npm 上没有任何副作用。修复后重跑失败的作业。如果必须换提交，删除并重建 tag，这需要 tag ruleset 的 bypass                                                                                                 |
| `stage` 中途失败                                       | 脚本停在第一个失败的包并列出已暂存的包。到 npmjs.com 批量拒绝本次所有暂存版本，用 `npm stage list <包>` 逐包确认没有残留。tarball 与提交未变且没有包公开时，可重跑失败的作业。否则 bump 补丁号重新走流程 |
| 重跑时提示 `previously staged`                         | 暂存区里已有同版本。若 20 个包的集合完整且内容未变，直接审查并批准。否则全部拒绝后重来                                                                                                                   |
| 批准按钮不可用                                         | 自动校验还没完成。等校验完成，不要拒绝                                                                                                                                                                   |
| 批准动作失败                                           | 先确认不是校验未完成。确认失败后立即停止批准其余，拒绝剩余的暂存版本，对已公开的包逐个 `npm deprecate`，然后 bump 补丁号。只公开了一部分的版本集合不可安装，因为插头对 `@go-like/core` 精确对等依赖      |
| `verify` 报 `not public yet`                           | 超时而不是失败。用更长的 `--wait` 重跑，不要拒绝或重新暂存                                                                                                                                               |
| `verify` 报 integrity 不一致                           | 停止发布并调查，不要继续批准                                                                                                                                                                             |
| 已公开的版本有问题                                     | 不能 unpublish。对 20 个包逐个 `npm deprecate <包>@X.Y.Z "原因"`，发布下一个补丁版本                                                                                                                     |
| dist-tag 错误                                          | 批准前发现：拒绝后重新暂存。批准后发现：由持有 2FA 的维护者交互执行 `npm dist-tag`，不要给可信发布开放 dist-tag 权限                                                                                     |
| 可信发布配置过期，或暂存后超过 2 天才批准              | `npm trust list <包>` 查看，`npm trust revoke <包> --id <id>` 删除，重新创建，并在 2 天内完成批准公开                                                                                                    |
| 疑似凭据或工作流被滥用                                 | `npm trust revoke` 撤销全部配置，检查暂存区与最近版本，更换 2FA                                                                                                                                          |
| `stage` 提示 `latest` 比目标版本更新                   | tag 落后于已公开的版本。放弃该 tag，在最新的 `main` 上发布更高的版本                                                                                                                                     |

## 首次发布时需要核对的假设

下列行为来自 npm 官方文档或维护者回复，没有在本仓库实测。第一次发布时逐项确认，结果写回 ADR 0010。

- 为不存在的包暂存会先创建公开占位版本 `0.0.0-stage`，以及该占位版本是否占用 `latest`。官方的暂存文档同时写着包必须存在，两处需要对照。首个正式版本建议发布为稳定版本，`latest` 才会离开占位版本。若首发是预发布版本，核对 `latest`，必要时 `npm deprecate` 占位版本。
- 被拒绝的暂存版本，其版本号能否再次暂存。
- 一次成功的 `npm stage publish` 是否算可信发布配置的“首次成功发布”。文档只说“首次成功发布”，本手册按批准后公开处理。
- 暂存时生成的 provenance 在批准后是否仍然公开可见。
- 批量批准是否对本账号开放。
- 新的 `v*` 部署策略是否放行 tag 触发的部署。

## 命令参考

```bash
bun scripts/release.ts check [--tag vX.Y.Z]            # 锁步版本、发布清单、tag 与变更记录
bun scripts/release.ts bump <version>                   # 同步根、20 个包与内部精确范围
bun scripts/release.ts pack [--out dir]                 # 打包一次并写 release.json
bun scripts/release.ts stage --from dir [--dry-run]     # 校验后暂存，--dry-run 只演练
bun scripts/release.ts verify --from dir [--wait s]     # 批准后核对 integrity 与 dist-tag
```

脚本拒绝未知选项与缺少取值的选项。不要在包目录里直接运行 `npm publish` 或 `bun publish`。源 manifest 的 `exports` 指向 `src`，直接发布会得到无法导入的包，`prepublishOnly` 守卫会拦住这种操作。
