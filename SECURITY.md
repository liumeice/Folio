# 安全策略

## 报告漏洞

请通过 GitHub 的私密漏洞报告（Security → Advisories → Report a vulnerability）提交，不要开公开 issue。

报告里请尽量附上：

- Folio 版本（关于页可见）与 Windows 版本；
- 复现步骤或最小 Markdown 文件；
- 相关日志目录（关于页「打开日志目录」）中的脱敏片段。

## 支持范围

只支持最新一段发布线。Folio 从 1.0.0 起内置自动更新，旧版本会快速收敛到最新版；不再为更早的版本单独出补丁。

## 发布签名

- 安装包与更新包使用 minisign 签名，公钥内置于应用，私钥只保存在发布环境与离线备份中。
- 每个 release 附 `SHA256SUMS.txt`；下载后可本地复算。
- Windows Authenticode 代码签名在外部证书流程就绪后接入；未签名构建会在 release notes 注明。

## 依赖与构建审计

- PR 的 `npm audit --omit=dev --audit-level=high` 是提示性检查（`continue-on-error`），不因新 advisory 阻断普通 PR；
- `.github/workflows/audit.yml` 每周一执行 `cargo deny check advisories` 与 `npm audit`，作为阻断性检查；
- Dependabot 每周检查 cargo / npm / GitHub Actions，并提交升级 PR；
- GitHub Actions 全部按 commit SHA 固定；`.github/workflows/release.yml` 的 `build-windows` 使用 `release` environment，建议在仓库设置中配置 required reviewers。

## 密钥轮换与丢失

- 私钥丢失意味着已安装用户无法自动升级，只能手动下载安装新版本。私钥必须双份离线备份。
- 私钥泄露时：立即停止使用旧密钥发布，发一个「必须手动下载安装」的过渡版本，并在 release notes 与仓库公告中说明；随后用新密钥对后续版本签名。
- 轮换流程与备份位置只在发布环境与维护者之间流转，不写入仓库。