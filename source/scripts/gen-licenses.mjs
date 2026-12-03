import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(root, "..");
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));

// npm 元数据缺 license 字段时的显式人工核对（依据包内 license 文件）。
const LICENSE_OVERRIDES = {
  khroma: "MIT", // node_modules/khroma/license: The MIT License
};

const npmRows = [];
for (const [p, meta] of Object.entries(lock.packages ?? {})) {
  if (!p.startsWith("node_modules/")) continue;
  if (meta.dev) continue; // 只列随产品分发的依赖；devDependencies 可另列
  const name = meta.name ?? p.slice("node_modules/".length);
  npmRows.push({
    name,
    version: meta.version,
    license: meta.license ?? LICENSE_OVERRIDES[name] ?? "UNKNOWN",
  });
}

const meta = JSON.parse(
  execFileSync(
    "cargo",
    // Folio 是 Windows-only；按目标平台过滤，避免 metadata 去拉 Android-only 依赖（如 android_log-sys）
    ["metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ),
);
const cargoRows = meta.packages
  .filter((p) => !p.source || !p.source.startsWith("path+")) // 排除 workspace 自身
  .map((p) => ({ name: p.name, version: p.version, license: p.license ?? "UNKNOWN" }));

const rows = [...npmRows, ...cargoRows].sort((a, b) => a.name.localeCompare(b.name));
const lines = [
  "# 第三方许可清单",
  "",
  "> 由 `source/scripts/gen-licenses.mjs` 生成；vendored 组件（MathJax、Inter）需手工维护。",
  "",
  "| 包 | 版本 | 许可 |",
  "|---|---|---|",
  ...rows.map((r) => `| ${r.name} | ${r.version} | ${r.license} |`),
  "",
  "## Vendored",
  "",
  "| 组件 | 版本 | 许可 | 落点 |",
  "|---|---|---|---|",
  "| MathJax | 3.2.2 | Apache-2.0 | `source/public/vendor/mathjax/`（已补 LICENSE/NOTICE） |",
  "| Inter | 随包字体 | OFL-1.1 | `source/public/fonts/OFL-Inter.txt`、`source/src/assets/fonts/OFL.txt` |",
  "| Mermaid / ZenUML / highlight.js | npm | MIT / MIT / BSD-3-Clause | 由 npm 段覆盖 |",
  "",
];
fs.writeFileSync(path.join(repoRoot, "THIRD_PARTY_LICENSES.md"), lines.join("\n"));
console.log(`已生成 ${rows.length} 条依赖 + 3 条 vendored -> THIRD_PARTY_LICENSES.md`);