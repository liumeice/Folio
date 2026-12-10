/* IPC 契约对账（T-36 第一步）：generate_handler! 注册的命令 vs api.ts 的 invoke 字符串。
 * 只比唯一命令名；export_pdf 的 cfg(windows)/cfg(not(windows)) 双实现只算一个。
 * 失败即红，防「后端加了命令前端没入口 / 前端 invoke 打错名」。 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const lib = read("src-tauri/src/lib.rs");
const handler = lib.match(/generate_handler!\[([\s\S]*?)\]/);
if (!handler) {
  console.error("check-ipc: 未找到 generate_handler![...]");
  process.exit(1);
}
const commands = new Set(
  handler[1]
    .split(",")
    .map((s) =>
      s
        .trim()
        .replace(/\/\/.*$/m, "")
        .trim()
        .replace(/^.*::/, ""),
    )
    .filter((s) => /^[a-z_][a-z0-9_]*$/.test(s)),
);

const walk = (dir) =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return walk(rel);
    return e.isFile() && e.name.endsWith(".ts") ? [rel] : [];
  });
// 翻译等新功能把 invoke 放在 src/lib 子目录：契约对账扫全部 lib TS，避免漏检。
const api = walk("src/lib").map(read).join("\n");
const invokes = new Set([...api.matchAll(/invoke(?:<[^>]*>)?\("([a-z_][a-z0-9_]*)"/g)].map((m) => m[1]));

const missingInFront = [...commands].filter((c) => !invokes.has(c)).sort();
const missingInBack = [...invokes].filter((c) => !commands.has(c)).sort();

if (missingInFront.length || missingInBack.length) {
  if (missingInFront.length) console.error(`后端注册但前端未 invoke：${missingInFront.join(", ")}`);
  if (missingInBack.length) console.error(`前端 invoke 但后端未注册：${missingInBack.join(", ")}`);
  process.exit(1);
}

console.log(`check-ipc: ${commands.size} 个唯一命令，前后端一致`);
