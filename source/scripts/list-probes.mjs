/* 探针盘点（T-37 的非破坏版本）：列出 source/ 根下的 _cdp_* / _cbx* / _probe / _patch 等，
 * 标注 tracked/untracked 与首条注释，供人工决定哪些进 e2e/probes、哪些删除。
 * 用法：node scripts/list-probes.mjs
 * 删除前先备份：仓库根 backups/probes-YYYYMMDD.tar.gz。 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const tracked = new Set(
  execFileSync("git", ["ls-files", "_cdp_*.mjs", "_cbx*.mjs", "_probe_*.mjs", "_patch_*.py", "md-table-test.mjs"], {
    cwd: root,
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter(Boolean),
);

const files = fs
  .readdirSync(root)
  .filter((f) => /^_(cdp_|cbx|probe_|patch_)|^md-table-test\.mjs$/.test(f))
  .sort();

for (const f of files) {
  const text = fs.readFileSync(path.join(root, f), "utf8");
  const note =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.startsWith("//") || l.startsWith("/*") || l.startsWith("#")) ?? "";
  console.log(`${tracked.has(f) ? "tracked  " : "untracked"}  ${f}  ${note.slice(0, 90)}`);
}
console.log(`\n${files.length} 个探针；tracked ${files.filter((f) => tracked.has(f)).length}`);
