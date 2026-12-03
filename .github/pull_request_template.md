## 改了什么

<!-- 一句话说明用户可见变化；纯内部改动也写清楚动机 -->

## 怎么验证

- [ ] `cd source && npm run check`
- [ ] `cargo fmt --all --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `cargo test --workspace --locked`
- [ ] 手动路径：<!-- 阅读/编辑/搜索/设置/导出/升级，按实际勾 -->

## 影响面

- [ ] 用户可见文案（zh-CN/en-US 都已加）
- [ ] Markdown 解析/渲染（TS 与 Rust 已同步）
- [ ] IPC 命令/契约（`check:ipc` 通过）
- [ ] 发布/更新/版本号
- [ ] 仅内部重构（无行为变化）

## 截图/日志

<!-- 有 UI 改动请附图；崩溃/导出问题附脱敏日志 -->