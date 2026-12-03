# Folio

> 把本地 Markdown 文件夹当成书库来阅读的 Windows 桌面应用。

Folio 是一个本地优先的 Markdown 阅读器。你可以直接打开一个文件夹，把里面的 `.md` 文档当作一本书来读；也可以切换成编辑模式修改内容，或导出为 HTML、PDF。文档保存在本地，不需要先导入云端。

当前版本：见 `source/package.json`（已发布版本见 GitHub Releases）

支持平台：Windows 10 1903+ / Windows 11

## 主要功能

| 功能 | 说明 |
|---|---|
| 本地书库 | 打开一个文件夹即可形成书库，左侧按目录树浏览文档 |
| 阅读优先 | 保留 Markdown 的标题层级、目录、图片、表格、代码块和引用块 |
| 阅读 / 编辑 | 阅读视图与 CodeMirror 6 编辑器切换，支持保存、自动保存提示和未保存状态 |
| 右键插入 | 编辑窗右键菜单支持剪切/复制/粘贴/删除/全选，以及表格、标题、代码块、图片、链接、列表与引用；一级/二级菜单按光标位置自动翻转、夹取 |
| 大纲导航 | 根据 `h1`–`h6` 生成大纲，点击可跳转章节 |
| 全文搜索 | 支持多文档搜索、命中高亮和结果跳转；中文检索使用 SQLite FTS5 trigram |
| Markdown 扩展 | 任务清单可直接勾选（改动进未保存状态，按「保存」落盘）；支持 Mermaid、ZenUML、MathJax 和常见代码高亮 |
| 主题与排版 | 深色、浅色、护眼米色三套主题，十二种强调色，并可调整字体、行高、页宽等 |
| 多标签页 | 同时打开多篇文档，保留各文档的阅读位置 |
| 导出 | 导出 HTML 时图片随行；支持 A4 PDF 导出，并生成 PDF 大纲书签 |
| 本地存储 | 文档索引、最近打开、阅读位置和设置保存在本地 SQLite 中 |

## 快速开始

### 直接使用安装包

构建后的 Windows 安装包位于：

```text
source/target/release/bundle/nsis/Folio_<主.次.修>_x64-setup.exe
```

安装后可直接打开 `.md` 文件，或从应用内选择要作为书库的文件夹。

### 从源码运行

开发环境需要：

- Windows 10 1903+ / Windows 11
- Node.js 20+
- Rust 1.85+（MSVC 工具链）
- Visual Studio Build Tools（含 C++ 桌面开发负载）和 Windows SDK
- WebView2 Runtime（Windows 10/11 通常已自带）

在 `source` 目录执行：

```bash
cd source

npm install          # 安装前端依赖
npm run dev          # 只启动前端，浏览器中调试 UI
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

> 编辑窗右键菜单已在正式版实现；`prototype/editor-ctxmenu.html` 保留为独立原型，可直接用浏览器打开，复核编辑动作、格式、块级三行图标，以及剪贴板操作、列表连点插入和表格/代码块子面板。

原型用于确认交互和视觉，不是最终发布版；正式的 Windows 桌面程序在 `source/` 中。

## 项目结构

```text
Folio/
├─ source/                正式版工程（Tauri 2 + Rust + SolidJS）
│  ├─ crates/             Markdown、SQLite、文件读写、搜索等 Rust 模块
│  ├─ src/                前端界面、编辑器和样式
│  ├─ src-tauri/          Tauri 壳、IPC 命令、窗口与安装配置
│  └─ tests/              前端逻辑测试
├─ prototype/             交互原型与评审记录（仅本地保存，不随仓库发布）
├─ docs/                  PRD/UI 规范、架构图等设计资料（仅本地保存，不随仓库发布）
├─ assets/                示例 Markdown 和测试素材（仅本地保存，不随仓库发布）
└─ README.md              本文件
```

## 技术栈

- 桌面壳：Tauri 2 + WebView2
- 前端：SolidJS + TypeScript + Vite
- 编辑器：CodeMirror 6
- 后端：Rust workspace
- 数据：SQLite + FTS5 trigram
- 文档渲染：Markdown、Mermaid、ZenUML、MathJax、highlight.js

## 测试

在 `source` 目录执行：

```bash
npm test                 # 前端逻辑测试
cargo test --workspace   # Rust 单元测试与集成测试
npm run build            # 类型检查与生产构建
```

## 相关文档

- [正式版开发说明](source/README.md)：环境、构建、版本机制和排障

## 升级

- 1.0.0 起内置自动更新：启动约 30 秒后静默检查（24 小时一次），关于页可手动「检查更新」。
- 0.3.1.x 及更早版本没有 updater，需要**手动安装一次 1.0.0**；之后 `1.0.1`、`1.0.2`… 自动升级。
- 更新包使用 minisign 签名，公钥内置于应用；每个 release 附 `SHA256SUMS.txt`。

## 当前状态

- Windows 桌面版正在持续迭代，当前版本见 `source/package.json`。
- `source/` 是正式产品工程；`prototype/` 是交互参考和回归基线。
- 编辑窗右键菜单（N-CTX-01）已实现：三行等分图标、剪贴板操作、列表连点插入、表格/标题/代码块子面板，一级与二级菜单会按光标位置翻转/夹取；实现见 `source/src/lib/mdInsert.ts`、`source/src/components/Overlays.tsx`、`source/src/components/EditorPane.tsx`。
- 项目优先保证本地阅读体验、Markdown 渲染质量和长文档导航。
