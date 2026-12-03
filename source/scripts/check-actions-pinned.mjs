/* 检查所有 GitHub Actions workflow 的 uses: 是否按 40 位 commit SHA 固定。
 * 用法：node source/scripts/check-actions-pinned.mjs
 * 例外：本地 action（./...）与 docker:// 引用。
 * 失败即 exit 1，供 CI 的 supply-chain job 使用。 */
import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(import.meta.dirname, "../../.github/workflows");
const sha = /^[0-9a-f]{40}$/;
let bad = 0;

for (const f of fs
  .readdirSync(dir)
  .filter((x) => /\.ya?ml$/.test(x))
  .sort()) {
  const text = fs.readFileSync(path.join(dir, f), "utf8");
  for (const m of text.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
    const ref = m[1];
    if (ref.startsWith("./") || ref.startsWith("docker://")) continue;
    const at = ref.lastIndexOf("@");
    if (at < 0 || !sha.test(ref.slice(at + 1))) {
      console.error(`${f}: 未按 SHA 固定 -> ${ref}`);
      bad++;
    }
  }
}

if (bad) {
  console.error(`check-actions-pinned: 共 ${bad} 处浮动引用；请固定到 commit SHA 并保留 # vX.Y.Z 注释`);
  process.exit(1);
}
console.log("check-actions-pinned: OK");
