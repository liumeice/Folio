/* 等待 tag commit 上的必需 CI check-runs 全绿（release gate 用）。
 * 用法（GitHub Actions 内自动读取 GITHUB_*）：
 *   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo GITHUB_SHA=... node scripts/check-ci-status.mjs
 * 可调：CI_REQUIRED_CHECKS=frontend,rust,supply-chain CI_WAIT_MS=900000 CI_POLL_MS=30000
 * 规则：每个必需 check 取最新一次 run；出现失败结论立即失败；全部 success 才通过；超时失败。 */
import { setTimeout as sleep } from "node:timers/promises";

const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const sha = process.env.GITHUB_SHA;
const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
const required = (process.env.CI_REQUIRED_CHECKS ?? "frontend,rust,supply-chain")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const waitMs = Number(process.env.CI_WAIT_MS ?? 15 * 60 * 1000);
const pollMs = Number(process.env.CI_POLL_MS ?? 30 * 1000);

if (!token || !repo || !sha) {
  console.error("check-ci-status: 需要 GITHUB_TOKEN / GITHUB_REPOSITORY / GITHUB_SHA");
  process.exit(2);
}

const BAD = new Set(["failure", "cancelled", "timed_out", "action_required", "stale"]);

async function fetchRuns() {
  const url = `${api}/repos/${repo}/commits/${sha}/check-runs?per_page=100`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const body = await res.json();
  return body.check_runs ?? [];
}

function latestByName(runs) {
  const map = new Map();
  // check-run id 单调递增；重跑会产生更大的 id。不要用 started_at：排队中的重跑可能为空。
  const key = (x) => String(x.id).padStart(12, "0");
  for (const r of runs) {
    if (!required.includes(r.name)) continue;
    const prev = map.get(r.name);
    if (!prev || key(r) > key(prev)) map.set(r.name, r);
  }
  return map;
}

const deadline = Date.now() + waitMs;
let attempt = 0;

for (;;) {
  attempt++;
  let runs;
  try {
    runs = await fetchRuns();
  } catch (e) {
    console.error(`check-ci-status: 查询失败（第 ${attempt} 次）：${e.message}`);
    if (Date.now() >= deadline) process.exit(1);
    await sleep(pollMs);
    continue;
  }

  const latest = latestByName(runs);
  const rows = required.map((name) => {
    const r = latest.get(name);
    return { name, status: r?.status ?? "missing", conclusion: r?.conclusion ?? "" };
  });

  console.log(`check-ci-status（第 ${attempt} 次）：`);
  for (const r of rows) console.log(`  ${r.name}: ${r.status}${r.conclusion ? ` / ${r.conclusion}` : ""}`);

  const failed = rows.filter((r) => BAD.has(r.conclusion));
  if (failed.length) {
    console.error(`::error::必需 CI check 失败：${failed.map((r) => r.name).join(", ")}`);
    process.exit(1);
  }

  if (rows.every((r) => r.conclusion === "success")) {
    console.log("check-ci-status: 全部必需 CI check 已通过");
    process.exit(0);
  }

  if (Date.now() >= deadline) {
    const pending = rows.filter((r) => r.conclusion !== "success").map((r) => r.name);
    console.error(`::error::等待 CI 超时；未完成：${pending.join(", ")}`);
    process.exit(1);
  }

  await sleep(pollMs);
}
