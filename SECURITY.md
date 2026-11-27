# 安全策略

## 支持范围

go-like 尚未发布稳定版本。安全修复只面向最新正式发布版本和 `main` 上尚未发布的下一版本；更早的 `0.x`
版本不承诺回移植。

## 报告漏洞

仓库启用 GitHub private vulnerability reporting 后，请通过 **Security > Report a vulnerability** 私密报告，不要先
创建公开 Issue。报告应包含受影响包与版本、可复现步骤、影响分析和最小验证材料；请勿提交真实凭据、个人数据或生产
数据。

GitHub private vulnerability reporting 是否可用由仓库外部设置决定，本文件不证明它已经启用或关闭。维护者必须在
公开发布前确认私密报告入口已启用且可用；未完成确认仍是发布阻断项。若页面没有该入口，不要把漏洞详情、凭据或生产数据写入公开 Issue。

维护者完成初步确认前不会公开漏洞细节。修复和披露时间取决于影响范围、兼容性与发布验证结果，不作未经核实的固定
时限承诺。

## 发布边界

CI 暂存只通过 [release.yml](.github/workflows/release.yml) 与 `scripts/release.ts` 进行，流程见 [RELEASING.md](RELEASING.md) 与 [ADR 0010](research/adr/0010-release-process.md)。源码与 workflow 不得保存 npm token。工作流使用 OIDC 可信发布，只能把候选包放进 npm 暂存区；包是否公开，由维护者用 2FA 在 npmjs.com 或 CLI 批准。首次建包与最终批准是维护者的手工操作，首次建包会产生公开的占位版本 `0.0.0-stage`。

仓库当前没有任何包已发布到 npm。推送源码、CI 验证成功、暂存成功都不代表包已公开。首次发布前必须完成 RELEASING.md 的“一次性准备”，包括 npm 组织、可信发布配置、GitHub environment 的标签策略与 tag ruleset。未完成前不要推送 `v*` tag。
