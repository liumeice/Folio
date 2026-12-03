import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const fail = (msg) => {
  console.error(`版本检查失败：${msg}`);
  process.exit(1);
};

const pkg = JSON.parse(read("package.json")).version;
const lock = JSON.parse(read("package-lock.json"));
const conf = JSON.parse(read("src-tauri/tauri.conf.json")).version;
const cargo = read("Cargo.toml").match(/\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];

const expected = pkg;
if (lock.version !== expected) fail(`package-lock.json=${lock.version}，package.json=${expected}`);
if (lock.packages?.[""]?.version !== expected) {
  fail(`package-lock.packages[""].version=${lock.packages?.[""]?.version}`);
}
if (conf !== expected) fail(`tauri.conf.json=${conf}，package.json=${expected}`);
if (cargo !== expected) fail(`Cargo.toml=[workspace.package].version=${cargo}，package.json=${expected}`);

const cargoLock = read("Cargo.lock");
const entries = [...cargoLock.matchAll(/\[\[package\]\]\s+name = "(folio-[^"]+)"\s+version = "([^"]+)"/g)];
if (entries.length < 5) fail(`Cargo.lock 只找到 ${entries.length} 个 folio-* 包，期望 5 个`);
for (const [, name, ver] of entries) {
  if (ver !== expected) fail(`Cargo.lock ${name}=${ver}，package.json=${expected}`);
}

// 发布门禁：tag 必须等于 v<version>
const tagIdx = process.argv.indexOf("--tag");
if (tagIdx >= 0) {
  const tag = process.argv[tagIdx + 1];
  if (tag !== `v${expected}`) fail(`tag=${tag}，期望 v${expected}`);
}

console.log(`check-versions: ${expected}（6 处一致）`);
