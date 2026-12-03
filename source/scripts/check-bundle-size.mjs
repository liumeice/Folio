/* 包体预算（T-35 的前端部分）：读 dist 与 public/vendor/mathjax，超预算即红。
 * 用法：npm run build && node scripts/check-bundle-size.mjs
 * 性能基准（criterion）另见后续 T-35；这里只守包体，防无意把大依赖带进首包。 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const budgets = JSON.parse(fs.readFileSync(path.join(root, "perf/budgets.json"), "utf8"));
const dist = path.join(root, "dist");
if (!fs.existsSync(dist)) {
  console.error("check-bundle: dist 不存在，先跑 npm run build");
  process.exit(1);
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    e.isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}

const files = walk(dist);
const total = files.reduce((s, f) => s + fs.statSync(f).size, 0);
const js = files.filter((f) => f.endsWith(".js")).map((f) => ({ f, size: fs.statSync(f).size }));
const jsTotal = js.reduce((s, x) => s + x.size, 0);
const largest = js.sort((a, b) => b.size - a.size)[0];
const mathjax = path.join(root, "public/vendor/mathjax/tex-svg-full.js");
const mathjaxSize = fs.existsSync(mathjax) ? fs.statSync(mathjax).size : 0;

const fmt = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;
const rows = [
  ["dist 总量", total, budgets.distTotalBytes],
  ["JS 总量", jsTotal, budgets.jsTotalBytes],
  ["最大 chunk", largest?.size ?? 0, budgets.largestChunkBytes],
  ["MathJax vendor", mathjaxSize, budgets.mathjaxVendorBytes],
];
let bad = false;
for (const [name, value, limit] of rows) {
  const ok = value <= limit;
  bad ||= !ok;
  console.log(`${ok ? "✔" : "✘"} ${name}: ${fmt(value)} / 预算 ${fmt(limit)}`);
}
if (largest) console.log(`  最大 chunk 文件: ${path.basename(largest.f)}`);
if (bad) {
  console.error("check-bundle: 超预算；确认是否引入了不必要的大依赖，再调整 perf/budgets.json");
  process.exit(1);
}
