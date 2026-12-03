import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? "")) {
  console.error("用法: node scripts/set-version.mjs 1.0.0");
  process.exit(1);
}
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const write = (p, s) => fs.writeFileSync(path.join(root, p), s);

const pkg = JSON.parse(read("package.json"));
pkg.version = version;
write("package.json", JSON.stringify(pkg, null, 2) + "\n");

const lock = JSON.parse(read("package-lock.json"));
lock.version = version;
if (lock.packages?.[""]) lock.packages[""].version = version;
write("package-lock.json", JSON.stringify(lock, null, 2) + "\n");

const cargo = read("Cargo.toml");
const cargoNext = cargo.replace(/(\[workspace\.package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, `$1${version}$2`);
if (cargoNext === cargo) throw new Error("Cargo.toml 未找到 [workspace.package].version");
write("Cargo.toml", cargoNext);

const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
conf.version = version;
write("src-tauri/tauri.conf.json", JSON.stringify(conf, null, 2) + "\n");

// 刷新 Cargo.lock 里的 5 个 workspace 包版本。
// 注意不能加 --no-deps：那样只读元数据、不写 Cargo.lock，CI 的 --locked 会失败。
execFileSync("cargo", ["metadata", "--format-version", "1"], {
  cwd: root,
  stdio: ["ignore", "ignore", "inherit"],
});

console.log(`已写入 ${version}`);
console.log(`下一步: git add -A && git commit -m "发布：${version}" && git tag v${version} && git push --follow-tags`);
