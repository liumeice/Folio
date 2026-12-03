# 参与 Folio

## 环境

- Windows 10 1903+ / Windows 11
- Rust stable（≥1.100；`source/rust-toolchain.toml` 会自动选通道）
- Node.js 22.20.0（见 `.node-version`）
- Visual Studio Build Tools（C++ 桌面负载）与 Windows SDK 10
- WebView2 Runtime

## 开发

```bash
cd source
npm ci
npm run dev            # 浏览器 mock
npx tauri dev          # 真实窗口
```

## 合并前必须通过

```bash
cd source
npm run check          # 版本 + typecheck + i18n + IPC 契约 + Biome + 361 测试
npm run test:e2e       # Playwright 5 条主路径（读/编/搜/设/导出）
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --locked
```

## Markdown 解析的双实现纪律

`src/lib/md.ts` 与 `crates/folio-core/src/markdown.rs` 必须同坐标系。改任一侧的分块、围栏、标题编号、任务序号或任务翻转，另一侧必须同步，并同时跑：

```bash
cargo test --workspace
node --experimental-strip-types --test tests/unit/md.test.ts
```

契约夹具在 `tests/fixtures/*.json`；改字段时同步 `tests/contract/*.test.ts` 与 Rust 侧。

## 依赖治理

```bash
cd source
npm run knip          # 人工看未使用导出/依赖报告；暂不设门禁
npm run sbom          # 生成 CycloneDX SBOM：sbom.cdx.json
cargo machete         # 需本机安装；先人工确认报告
```

## 提交与发布

- 一个 PR 只做一件事；格式化/重排单独提交，避免淹没逻辑 diff。
- 发布走 GitHub Actions：打 `v<主.次.修>` tag → gate/CI 状态/最小测试校验 → 构建 → 自动发布；发布说明缺失会在 gate 阶段失败。不要在本机用 `release.sh` 发版。
- 只允许从 `main` 上 CI 全绿的 commit 打 `v*` tag；仓库应开启 `v*` tag protection（限制维护者创建/更新/删除）。
- 更新签名私钥不在仓库里；需要发布权限时找维护者配置 `TAURI_SIGNING_PRIVATE_KEY`。
- 用户可见文案必须同时进 `src/lib/i18n/catalog/zh-CN.ts` 与 `en-US.ts`，`npm run check:i18n` 会拦硬编码中文。

## 问题报告

请附 Folio 版本（关于页）、Windows 版本、复现步骤/最小 Markdown，以及关于页「打开日志目录」里的脱敏日志片段。安全漏洞走私密报告，见 `SECURITY.md`。