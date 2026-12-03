/* 生成 updater 演练用的 latest.json（T-27）。
 * 用法：
 *   node scripts/make-latest-json.mjs --version 1.0.0-rc.2 --url http://127.0.0.1:8000/Folio_1.0.0-rc.2_x64-setup.exe --sig target/release/bundle/nsis/Folio_1.0.0-rc.2_x64-setup.exe.sig --out latest.json
 * 注意：只用于本地/测试 endpoint；正式 manifest 由 tauri-action 生成。 */
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const version = arg("--version");
const url = arg("--url");
const sigPath = arg("--sig");
const out = arg("--out", "latest.json");
if (!version || !url || !sigPath) {
  console.error(
    "用法: node scripts/make-latest-json.mjs --version <v> --url <exe url> --sig <sig file> [--out latest.json]",
  );
  process.exit(2);
}
const signature = fs.readFileSync(path.resolve(sigPath), "utf8").trim();
const platform = { signature, url };
const manifest = {
  version,
  notes: `Folio ${version} local updater drill`,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": platform,
    "windows-x86_64-nsis": platform,
  },
};
fs.writeFileSync(path.resolve(out), JSON.stringify(manifest, null, 2) + "\n");
console.log(`wrote ${out} (${version})`);
