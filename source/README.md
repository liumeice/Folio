# Folio · source 正式版开发说明

Folio 的 Windows 桌面正式版工程，当前版本见同目录 `package.json`。

技术栈：Tauri 2 + Rust workspace + SolidJS + TypeScript + CodeMirror 6 + SQLite FTS5。1.1.0 起内置 Markdown 翻译（大模型 / 专业引擎 / Ollama）。

- 产品介绍、功能和构建入口：仓库根 `README.md`
- 交互原型：`../prototype/prototype.html`（仅本地保存，不随仓库发布）
- 产品需求和 UI 规范等 Markdown 资料仅本地保存，不随仓库提交

## 1. 环境要求

| 工具 | 要求 | 用途 |
|---|---|---|
| Windows | Windows 10 1903+ / Windows 11 | 运行和打包 |
| Rust | 1.100+，MSVC 工具链 | Rust workspace |
| Visual Studio Build Tools | 含 C++ 桌面开发负载 | 链接 Windows 原生依赖 |
| Windows SDK | 10 | Windows API 和资源编译 |
| Node.js | 22.20+ | 前端开发和构建 |
| WebView2 Runtime | Evergreen | 应用运行时 |
| Git Bash | 可选 | 运行 `release.sh` |

包管理器使用 `npm`。`tauri.conf.json` 中的开发和构建命令也固定为 `npm run …`，不依赖 pnpm。

## 2. 快速开始

以下命令默认在 `source/` 目录执行。

### 安装依赖

```bash
npm install
```

### 开发

```bash
npm run dev            # 只启动前端，浏览器中使用 mock 数据
npx tauri dev          # 启动真正的 Windows 桌面窗口
./dev-desktop.sh       # 同上（Git Bash）：联合调试启动器
dev-desktop.cmd        # 同上（CMD / 双击）：联合调试启动器
```

`npm run dev` 不编译 Rust，适合调 UI；涉及文件系统、SQLite、窗口、深链或导出时，使用 `npx tauri dev`。

`dev-desktop.sh` / `dev-desktop.cmd` 只是 `npx tauri dev` 的壳：Vite 由 CLI 的 `beforeDevCommand` 拉起，Rust 改动自动重编译重启；脚本额外做单实例 / 5173 端口占用告警，并默认打开 WebView2 CDP 端口 9223（`FOLIO_NO_CDP=1` 关闭，`FOLIO_CDP_PORT` 改端口，供 `_cdp_*.mjs` 探针使用）。

### 测试

```bash
npm test                  # 前端单元 + 跨语言契约测试（node:test）
npm run test:e2e          # Playwright 浏览器层主路径测试（读/编/搜/设/导出）
npm run test:coverage     # 前端测试 + 覆盖率报告
cargo check --workspace   # Rust 类型检查
cargo test --workspace    # Rust 单测 + 集成测试
npm run typecheck         # 只做 TypeScript 检查
npm run build             # TypeScript 检查 + 前端生产构建
npm run check             # 版本 + 类型 + i18n + IPC 契约 + Biome + 测试
```

单独运行某个前端测试：

```bash
node --experimental-strip-types --test tests/unit/md.test.ts
```

真实数据库副本的迁移冒烟测试（发布前可选）：

```powershell
$env:FOLIO_DB_COPY="$env:APPDATA\app.folio.desktop\folio.db"
cargo test -p folio-db -- --ignored --nocapture migrate_real_user_copy
```

该测试只操作临时副本，不会改动真实数据库。

### 构建安装包

```bash
npx tauri build
```

`tauri build` 会依次：

1. 执行 `npm run build`（TypeScript 检查 + 前端生产构建）；
2. 编译 Rust release；
3. 生成 exe、NSIS 安装包和 MSI 安装包；
4. 在签名私钥可用时生成 updater 更新包与签名。

首次构建可能需要联网下载 NSIS/WiX 等打包工具。

### 版本化打包

推荐使用：

```bash
./release.sh
```

`release.sh` 先校验版本、在本地存在 `$HOME/.tauri/folio.key` 时加载签名私钥，再调用 `npx tauri build`；不再发号或改名，正式发布走 CI。Windows 下请使用 Git Bash 运行。

## 3. 构建产物

| 产物 | 路径 |
|---|---|
| 可执行文件 | `target/release/folio-app.exe` |
| NSIS 安装包 | `target/release/bundle/nsis/Folio_<主.次.修>_x64-setup.exe` |
| MSI 安装包 | `target/release/bundle/msi/Folio_<主.次.修>_x64_en-US.msi` |

`npx tauri build` 直接按三段版本命名；发布由 CI 打 tag 构建，不再在本机改名。

## 4. 项目结构

```text
source/
├─ Cargo.toml              Rust workspace
├─ crates/
│  ├─ folio-core/          Markdown 解析、模型、统计和任务回写
│  ├─ folio-db/            SQLite、schema 和迁移
│  ├─ folio-fs/            文件读写、目录扫描
│  ├─ folio-search/        搜索查询规划与结果片段
│  └─ folio-translate/     Markdown 分段、分块、术语表、命名与翻译接口适配
├─ src-tauri/
│  ├─ src/commands.rs      IPC 命令的纯逻辑
│  ├─ src/translation.rs   翻译任务编排、供应商持久化、扫描、取消与进度事件
│  ├─ src/watcher.rs       当前文档父目录的外部修改监听（notify）
│  ├─ src/lib.rs           Tauri 命令包装、窗口、深链、更新、导出与日志
│  ├─ tauri.conf.json      窗口、CSP、文件关联、更新和打包配置
│  └─ build.rs             版本资源和构建注入
├─ src/
│  ├─ components/          阅读器、编辑器、侧栏、弹层、设置与翻译对话框
│  ├─ lib/                 状态、API、解析、导航、书签、i18n、更新、导出与翻译逻辑
│  ├─ styles/              主题 token 和界面样式（含 translation.css）
│  └─ assets/              内置欢迎页/使用指南与字体等构建输入
├─ tests/                  前端单元 + 跨语言契约测试
├─ e2e/                    Playwright 浏览器层主路径测试
├─ scripts/                版本校验、i18n/IPC 检查、SBOM 等工程脚本
└─ release.sh              版本化打包脚本
```

## 5. 架构

### 5.1 Rust

Rust workspace 包含五个业务 crate，`src-tauri` 只是桌面壳：

- `folio-core`：Markdown 解析口径的唯一权威实现，负责标题、锚点、统计、slug、任务清单回写和翻译设置模型。
- `folio-db`：SQLite schema v10，保存文档登记、FTS 索引、短查询字符位图、阅读位置、设置、文件夹根、最近打开与翻译供应商配置。
- `folio-fs`：文件读写、目录扫描、原子写和编码容错。
- `folio-search`：根据查询长度选择 FTS5 或 LIKE，并生成搜索片段。
- `folio-translate`：Markdown 分段与结构占位符、分块、术语表、输出命名、质量检查，以及大模型 / 专业引擎 / Ollama 适配。
- `src-tauri/commands.rs`：不依赖 Tauri 的命令逻辑，方便单测。
- `src-tauri/translation.rs`：翻译任务编排、密钥与供应商配置、文件夹扫描、并发、重试、取消和事件。
- `src-tauri/lib.rs`：命令注册、单实例、深链、PDF/HTML 导出和错误转换。

新增 IPC 命令通常要同步三处：

1. `commands.rs` 写逻辑；
2. `lib.rs` 添加 `#[tauri::command]` 并注册到 `generate_handler!`；
3. `src/lib/api.ts` 添加前端入口和浏览器 mock。

### 5.2 前端

- `src/lib/store.tsx`：产品状态，包括文档、最近打开、文件夹根、阅读位置、设置和未保存状态。
- `src/lib/ui.tsx`：瞬时界面状态，包括弹层、搜索高亮、阅读进度和右键菜单。
- `src/lib/api.ts`：Tauri IPC 与浏览器 mock 的适配层。
- `src/lib/md.ts`：Markdown 渲染器，必须与 Rust 解析器保持同一坐标系。
- `src/lib/nav.ts`：阅读、历史和编辑模式之间的位置换算。
- `src/lib/bookmarks.ts`：阅读书签的锚点、重定位与 `.mk` 数据校验。
- `src/lib/i18n/`：中英文文案目录、语言解析、数字/日期格式与内容语言检测。
- `src/lib/updater.ts`：自动更新的节流判定与错误分类（Tauri 运行时动态加载插件）。
- `src/lib/translation/`：翻译 IPC、供应商/引擎预设、语言标签与翻译设置面板桥。
- `src/components/EditorPane.tsx`：CodeMirror 6 编辑器，按需加载，含撤销历史与分栏预览。
- `src/components/Reader.tsx`：正文渲染、大纲联动、任务勾选、阅读书签与就地编辑。
- `src/components/TranslateDialog.tsx`：翻译设置 / 运行 / 完成 / 失败四态对话框。
- `src/components/TranslationSettings.tsx`：设置 › 翻译整页（大模型、引擎、Ollama）。

### 5.3 数据

当前数据库为 schema v10，主要表：

- `documents`：文档登记、路径、slug、统计、置顶和内置标记。
- `docs_fts`：FTS5 trigram 搜索索引。
- `doc_chars`：1–2 字短查询的字符位图预筛。
- `positions`：每篇文档的阅读位置（含章节内源码行偏移）。
- `settings`：JSON 格式的设置（含翻译默认项）。
- `roots`：当前打开的文件夹根，最多一行。
- `recents`：最近打开记录。
- `translation_providers`：每家翻译供应商一份配置（schema v9；v10 迁移旧的 60 秒超时默认值）。密钥不在此表，存 Windows 凭据管理器。

阅读书签不进入数据库，保存在文档同目录的 `.mk` 文件（旧 `.bmk` 只读兼容）。

关键规则：

- 打开单个文件只增加最近打开记录，不加入当前文件夹目录树。
- 只有“打开文件夹”会登记文件夹及其子目录中的文档。
- 同一时间只维护一个文件夹根；再次打开文件夹是替换，不是追加。
- `documents.in_library` 只表示“是否由打开文件夹登记”，不是最近打开状态。

### 5.4 导出

- HTML 导出：生成精简 HTML，并把正文图片输出到同级 `images/` 目录。
- PDF 导出：通过 WebView2 进程内 CDP `Page.printToPDF` 生成 A4 PDF，并用 `generateDocumentOutline` 生成标题书签。
- PDF 页面底色：`actions.ts` 把阅读窗底色传给 Rust，Rust 在导出期间设置 WebView2 `DefaultBackgroundColor`，完成后还原。
- 如果修改导出逻辑，保留“等待正文稳定”和“导出互斥”两个守卫，避免长文档截断或重复导出。

### 5.5 翻译

- `folio-translate` 只负责纯逻辑：Markdown 分段（代码、链接、公式等结构片段不进翻译）、分块、术语表、输出命名与质量检查。
- Provider 适配在 `crates/folio-translate/src/providers/`：OpenAI 兼容、Anthropic 原生、Gemini 原生/兼容、Ollama，以及 DeepL / Google / 微软 / 百度 / 有道等引擎。
- 任务编排在 `src-tauri/src/translation.rs`：扫描、文件级进度、并发、分块重试、取消、原子写盘和事件推送。
- 翻译范围：当前文档，或左侧「打开文件夹」的库根（含子目录）。文件夹批量上限 20000 个 `.md` / `.markdown`，单文件 10 MB，不限制总大小。
- 原文永不覆盖；输出默认同目录 `原名.<语言>.md`，也可另选目录并保留相对结构。冲突按设置自动编号 / 询问 / 覆盖。
- 请求默认总超时 600 秒；单个分块失败自动重试 3 次；取消通过 `tokio::sync::watch` 立即中止在途请求。
- 供应商配置存 `translation_providers`，API Key 只存 Windows 凭据管理器，前端只拿掩码。

## 6. 无 Rust 前端开发

`src/lib/api.ts` 会自动判断运行环境：

- Tauri 中运行：使用真实 IPC。
- 浏览器中运行：使用 localStorage mock 和内置示例文档。

mock 只用于 UI 开发，不是产品行为。mock 与 Rust 不一致时，以 Rust 为准。

## 7. 版本机制

版本号格式为纯三段 semver：

```text
主.次.修复
```

例如 `1.0.0`。

- 版本必须同时存在于六处：
  - `package.json`
  - `package-lock.json`（`version` 与 `packages[""].version`）
  - `Cargo.toml` 的 `[workspace.package].version`
  - `Cargo.lock` 里的 6 个 `folio-*` 包
  - `src-tauri/tauri.conf.json`
- 改版本：`node scripts/set-version.mjs 1.0.1`（会同步上述文件并刷新 `Cargo.lock`）。
- 校验：`node scripts/check-versions.mjs`；发布门禁用 `--tag v1.0.1` 同时校验 tag。
- 发布走 CI：打 `v<主.次.修>` tag → `.github/workflows/release.yml` 的 gate/CI 状态/最小测试校验 → 构建 → 自动发布；发布说明缺失会在 gate 阶段失败。
- `release.sh` 只用于本地打包，不再发号、不再改名；不存在第四段 / `.build` 游标 / `bump-build.cjs`。
- 本地打包需要更新签名私钥：`release.sh` 会自动读取 `$HOME/.tauri/folio.key`；CI 由 Secrets 注入 `TAURI_SIGNING_PRIVATE_KEY`。私钥丢失将无法签更新包，必须异地备份。

## 8. 已知边界

- 无 BOM 的纯中文 UTF-16 无法可靠判断端序（没有空字节可依据），不承诺自动识别；带 BOM 的 UTF-16 LE/BE 与 GBK/GB18030 已自动探测并按原编码回写。
- 超长文档尚未引入虚拟滚动，按真实样本压测。
- 端到端测试使用 Playwright 跑浏览器层 mock（`npm run test:e2e`）；真实窗口运行态由 `scripts/smoke-window.mjs` 覆盖（`.github/workflows/smoke.yml`，手动/nightly），窗口几何、PDF 导出等仍建议真机复核。
- 企业离线安装的固定 WebView2 runtime 尚未内置，仍使用下载引导。
- 屏幕阅读器的深度语义支持仍在后续范围。
- 内置更新器从 1.0.0 起生效；旧版本无法自动升级到 1.0.0，需要手动安装一次。
- 翻译需要配置可用的模型或引擎；Ollama 需先启动本机服务。云端接口会把可翻译文本片段发送到对应服务，代码、URL、路径等结构内容留在本机。

## 9. 排障

### 打包相关

- **Tauri 找不到 pnpm**：本项目使用 npm；不要把 `beforeDevCommand` 或 `beforeBuildCommand` 改回 pnpm。
- **打包前先关闭正在运行的 `folio-app.exe`**：运行中的进程会锁住文件，导致 NSIS/MSI 打包失败。
- **手动 `cargo build --release` 不能代替 `npx tauri build`**：可能缺少 Tauri 注入，产物会回落加载开发地址。
- **MSI 报 `LGHT0311`**：进入安装器的字符串必须是 ASCII，中文描述需要 WiX 多语言配置。
- **前端改了但界面没变**：确认构建后的资源哈希和运行中的程序一致；单实例可能把新启动转发给旧进程。

### 启动与界面

- **`npm run dev` 打开空白**：确认 Vite 启动在 5173 端口。
- **启动 panic `state() called before manage()`**：检查 `tauri.conf.json` 中配置的插件是否都在 `builder.plugin(...)` 中注册。
- **窗口纯黑**：先检查 `<html data-theme>` 和 CSS 变量是否生效，再看控制台是否有组件树异常。
- **PDF 四周有黑色边框**：这是 WebView2 `DefaultBackgroundColor` 被 `printToPDF` 铺到页边距造成的，不是正文 CSS `border`。导出时保留 `bg_color` 设置和完成后还原逻辑。
- **Solid 组件黑屏但无 DevTools 报错**：检查是否使用了未初始化的 `let x!: T[]`，ref 数组应写成 `const x: T[] = []`。

### CSP 与调试

- Tauri v2 的 IPC 地址是 `http://ipc.localhost`，CSP 的 `connect-src` 必须包含它。
- Solid 运行时样式需要 `style-src 'unsafe-inline'`，不要给 style-src 注入 nonce。
- 可用下面的方式启动远程调试：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9223"
.\target\release\folio-app.exe
```

然后用 `source/_cdp_*.mjs` 做 DOM 探针和截图。

### 网络

`cargo` 拉取依赖超时或连接重置时，可在 `~/.cargo/config.toml` 中配置镜像、`http.multiplexing = false` 和较长的超时时间。

## 10. 代码约定

- 行为变化先核对 PRD 和测试，再改实现。
- TypeScript 与 Rust 的 Markdown 解析必须同步修改。
- 修改数据库 schema 时，迁移必须可重复执行。
- 新增设置项只展示真实落地的字段。
- 新增 Tauri 命令时，同步后端、注册表和前端 API。
- 翻译改动至少跑 `cargo test -p folio-translate` 与 `cargo test -p folio-app translation`；涉及设置保存时再跑前端 `npm run check`。
- 修改前端后，最终用 `npx tauri build` 验证正式产物。

## 11. 第三方许可

- **Inter**（英文界面 UI 字体，可变字重 100–900）：SIL Open Font License 1.1，Copyright (c) 2016–2020 The Inter Project Authors。
  字体文件在 `src/assets/fonts/inter-latin-wght-normal.woff2`，由 `src/styles/app.css` 的 `@font-face` 本地引用（Vite 打包，无外联）。
  许可全文见 `src/assets/fonts/OFL.txt`；发行包内副本为 `public/fonts/OFL-Inter.txt`（构建后位于 `dist/fonts/`，随安装包分发）。
