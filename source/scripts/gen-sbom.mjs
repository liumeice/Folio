/* 生成精简 CycloneDX 1.5 SBOM（T-41）：npm 生产依赖 + Windows 目标的 cargo 依赖。
 * 用法：node scripts/gen-sbom.mjs [--out sbom.cdx.json]
 * 说明：这是分发自证材料，不替代 cargo-deny / npm audit；版本与 package-lock/Cargo.lock 对齐。 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const out = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "sbom.cdx.json";
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));

const components = [];
const npmSeen = new Set();
for (const [p, meta] of Object.entries(lock.packages ?? {})) {
  if (!p.startsWith("node_modules/") || meta.dev) continue;
  const name = meta.name ?? p.slice("node_modules/".length);
  const key = `${name}@${meta.version}`;
  if (npmSeen.has(key)) continue;
  npmSeen.add(key);
  components.push({
    type: "library",
    name,
    version: meta.version,
    purl: `pkg:npm/${name.replace("/", "%2F")}@${meta.version}`,
  });
}

const meta = JSON.parse(
  execFileSync(
    "cargo",
    ["metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ),
);
const cargoSeen = new Set();
for (const p of meta.packages) {
  if (!p.source || p.source.startsWith("path+")) continue;
  const key = `${p.name}@${p.version}`;
  if (cargoSeen.has(key)) continue;
  cargoSeen.add(key);
  components.push({
    type: "library",
    name: p.name,
    version: p.version,
    purl: `pkg:cargo/${p.name}@${p.version}`,
  });
}

const bom = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    tools: [{ vendor: "Folio", name: "gen-sbom.mjs", version: "1" }],
    component: { type: "application", name: "folio", version: pkg.version },
  },
  components: components.sort((a, b) => a.purl.localeCompare(b.purl)),
};
fs.writeFileSync(path.join(root, out), JSON.stringify(bom, null, 2) + "\n");
console.log(`wrote ${out}: ${components.length} components`);
