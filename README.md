# Folio

> 把本地 Markdown 文件夹当成书库来阅读的 Windows 桌面应用。

Folio 是一个本地优先的 Markdown 阅读器。你可以直接打开一个文件夹，把里面的 `.md` 文档当作一本书来读；也可以切换成编辑模式修改内容、给重要段落添加书签，或导出为 HTML、PDF。文档保存在本地，不需要先导入云端。

当前版本：`1.1.0`（见 `source/package.json` 与 GitHub Releases）

支持平台：Windows 10 1903+ / Windows 11（x64）

## 主要功能

| 功能 | 说明 |
|---|---|
| 本地书库 | 打开一个文件夹即可形成书库，左侧按目录树浏览文档；只索引，不复制、不移动源文件 |
| 阅读优先 | 保留 Markdown 的标题层级、目录、图片、表格、代码块、引用块、脚注与 front matter |
| Markdown 扩展 | GFM 基线，支持任务清单、GitHub 风格标注块、gemoji 短代码、Mermaid、ZenUML、MathJax 与常见代码高亮 |
| 阅读辅助 | 大纲折叠与键盘导航、章节跳转、阅读进度记忆、阅读窗源码行号、悬停铅笔就地编辑、图片点击放大 |
| 阅读书签 | 选中文字右键添加书签并写备注；书签存于文档同目录的 `.mk` 文件，随文档改名/另存为联动 |
| 全文搜索 | 全库或当前文档检索，命中高亮与结果跳转；中文使用 SQLite FTS5 trigram，短查询走字符位图预筛 |
| 阅读 / 编辑 | 阅读视图与 CodeMirror 6 编辑器切换，支持保存、未保存状态与异常退出草稿找回 |
| 编辑器工具 | Word 式撤销/重做及历史下拉、缩进/反缩进、源码格式化、实时分栏预览（含公式与图表、双向滚动同步） |
| 右键插入 | 剪贴板动作、行内格式、列表连点、表格/标题/代码块/标注块/Emoji/YAML 头等模板；一级与二级菜单按光标位置翻转、夹取 |
| 外部修改刷新 | 文件在外部变化时顶部提示，不自动刷新；有未保存修改时提供重新加载/保留修改选择 |
| 主题与排版 | 深色、浅色、护眼米色三套主题，十二种强调色，字体、行高、页宽、代码字号等可调 |
| 界面语言 | 简体中文 / English，可跟随 Windows 显示语言；内置欢迎页与指南同步切换 |
| 多标签页 | 同时打开多篇文档，保留各自阅读位置；启动时恢复上次开着的整组页签 |
| 导出 | HTML 图片随行；A4 PDF 生成标题大纲书签；导出结果不依赖 Folio 运行 |
| Markdown 翻译 | 当前文档一键翻译，或递归翻译左侧「打开文件夹」的整个库根；译文逐个另存，原文永不覆盖 |
| 翻译接口 | 外接大模型（20 家预设，含 OpenAI 兼容 / Anthropic / Gemini / 自建服务）、专业引擎（DeepL / Google / 免密钥 Google / 微软 / 百度 / 有道）与 Ollama 本地模型 |
| 翻译选项 | 术语表（CSV/JSON 导入导出）、自定义提示词、分块大小、1–8 并发、冲突处理与其它输出目录；密钥只存 Windows 凭据管理器 |
| 桌面整合 | 文件关联（`.md` / `.markdown` / `.txt`）、拖拽打开、`folio://` 深链、单实例、原生文件对话框 |
| 本地与更新 | 索引、最近打开、位置和设置存于本地 SQLite；1.0.0 起内置自动更新、运行日志与崩溃日志 |

## 快速开始

### 直接使用安装包

构建或下载后的 Windows 安装包通常位于：

```text
source/target/release/bundle/nsis/Folio_<主.次.修>_x64-setup.exe
source/target/release/bundle/msi/Folio_<主.次.修>_x64*.msi
```

安装后可直接双击 `.md` 文件，或从应用内选择要作为书库的文件夹。1.0.0 起内置自动更新；0.3.1.x 及更早版本需手动安装一次 1.0.0。需要翻译时，先到「设置 → 翻译」配置接口，再从工具栏「翻译」或「文档 → 翻译为…」开始。

### 从源码运行

开发环境需要：

- Windows 10 1903+ / Windows 11
- Node.js 22.20+（见 `.node-version`）
- Rust 1.100+（MSVC 工具链，见 `source/rust-toolchain.toml`）
- Visual Studio Build Tools（含 C++ 桌面开发负载）和 Windows SDK 10
- WebView2 Runtime（Windows 10/11 通常已自带）

在 `source` 目录执行：

```bash
cd source

npm install          # 安装前端依赖
npm run dev          # 只启动前端，浏览器中调试 UI（mock 数据）
npx tauri dev        # 启动真正的桌面窗口
```

构建发布版：

```bash
npm run build        # TypeScript 检查 + 前端构建
npx tauri build      # 生成 exe 和安装包
```

构建产物：

```text
source/target/release/folio-app.exe
source/target/release/bundle/nsis/
source/target/release/bundle/msi/
```

## 想先看界面

`prototype/prototype.html` 是交互原型（仅本地保存，不随仓库发布），在本地可直接用浏览器打开，不需要安装 Rust 或 Node.js。

> 编辑窗右键菜单已在正式版实现；`prototype/editor-ctxmenu.html` 保留为独立原型，可直接用浏览器打开，复核编辑动作、行内格式、块级图标行，以及剪贴板操作、列表连点插入和表格/代码块子面板。另有 `prototype/editor-history.html`、`prototype/external-change.html` 分别演示撤销/重做历史与外部修改刷新交互。

原型用于确认交互和视觉，不是最终发布版；正式的 Windows 桌面程序在 `source/` 中。

## 项目结构

```text
Folio/
├─ source/                正式版工程（Tauri 2 + Rust + SolidJS）
│  ├─ crates/             Markdown、SQLite、文件读写、搜索、翻译等 Rust 模块
│  ├─ src/                前端界面、编辑器和样式
│  ├─ src-tauri/          Tauri 壳、IPC 命令、窗口、更新与安装配置
│  └─ tests/              前端单元 + 跨语言契约测试
├─ prototype/             交互原型与评审记录（仅本地保存，不随仓库发布）
├─ docs/                  PRD/UI 规范、设计方案、使用指南等资料（仅本地保存，不随仓库发布）
├─ release-notes/         各版本 GitHub Release 说明
├─ assets/                示例 Markdown 和测试素材（仅本地保存，不随仓库发布）
└─ README.md              本文件
```

## 技术栈

- 桌面壳：Tauri 2 + WebView2
- 前端：SolidJS + TypeScript + Vite
- 编辑器：CodeMirror 6
- 后端：Rust workspace
- 数据：SQLite + FTS5 trigram（schema v10）
- 文档渲染：Markdown、Mermaid、ZenUML、MathJax、highlight.js
- 翻译：OpenAI 兼容 / Anthropic / Gemini / Ollama / DeepL / Google / 微软 / 百度 / 有道
- 自动更新：Tauri updater + minisign 签名

## 测试

在 `source` 目录执行：

```bash
npm test                 # 前端单元 + 跨语言契约测试
npm run test:e2e         # Playwright 浏览器层主路径测试
npm run check            # 版本 + 类型 + i18n + IPC 契约 + Biome + 测试
cargo test --workspace   # Rust 单元测试与集成测试
npm run build            # 类型检查与生产构建
```

## 相关文档

- [正式版开发说明](source/README.md)：环境、构建、版本机制和排障
- [使用指南](source/src/assets/guide.zh-CN.md)：面向用户的完整操作说明（也作为应用内置指南）
- [欢迎页](source/src/assets/welcome.zh-CN.md)：首次启动内置文档
- [版本说明](release-notes/README.md)：GitHub Release 说明约定
- 本地资料：`docs/说明文档/` 下另有使用指南副本、欢迎页副本与面向 AI 的结构化软件说明（`docs/` 不随仓库发布）

## 升级与自动更新

- 1.0.0 起内置自动更新：启动约 30 秒后静默检查（24 小时一次），关于页可手动「检查更新」。
- 0.3.1.x 及更早版本没有 updater，需要**手动安装一次 1.0.0**；之后 `1.0.1`、`1.0.2`… 自动升级。
- 更新包使用 minisign 签名，公钥内置于应用；每个 release 附 `SHA256SUMS.txt`。
- 运行日志按 10 MB 轮转、保留 7 份；崩溃时生成 `crash-*.log`，可从「关于 → 打开日志目录」定位。

## 当前状态

- Windows 桌面版持续迭代，当前版本 `1.1.0`。
- `source/` 是正式产品工程；`prototype/` 是交互参考和回归基线。
- 已具备：阅读、大纲、进度恢复、前进后退、全文搜索、编辑、任务勾选、阅读书签、外部修改刷新、实时分栏预览、撤销/重做历史、多标签与会话恢复、主题与中英文界面、HTML/PDF 导出、Markdown 翻译与批量翻译、文件关联、深链、单实例、自动更新与日志诊断。
- 项目优先保证本地阅读体验、Markdown 渲染质量和长文档导航。
