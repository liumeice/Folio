/* 路径比较 / 显示 / 深链解析的纯函数（2026-12-04，v2.1）。
 * 与 UI 状态解耦，供 actions.ts 与单元测试共用；Rust parse_folio 保持同口径。 */

/** 取末段显示名：D:\ → D:；\\server\share\ → share；空串回退原值。 */
export function leaf(p: string): string {
  const s = p.replace(/[\\/]+$/, "");
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s || p;
}

/** 路径比较专用归一：去 \\?\ 前缀、统一分隔符、去尾、裸盘符补 /、小写。
 *  不改写实际扫描路径（用户可见路径保持原样）。 */
export function normDir(raw: string): string {
  let p = raw
    .replace(/^\\\\\?\\/, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  if (/^[A-Za-z]:$/.test(p)) p += "/";
  return p.toLowerCase();
}

export function sameDir(a: string, b: string): boolean {
  return normDir(a) === normDir(b);
}

/** 扫描输入归一：裸盘符 D: → D:\，去尾分隔符；保留分隔符风格。 */
export function normalizeRoot(raw: string): string {
  let dir = raw.replace(/[\\/]+$/, "") || raw;
  if (/^[A-Za-z]:$/.test(dir)) dir += "\\";
  return dir;
}

/** 与 Rust parse_folio 同口径：folio://open?doc=… 与 folio://doc/<slug>。 */
export function parseFolioUrl(raw: string): { slug: string | null; path: string | null; sec: string | null } | null {
  const tail = raw.replace(/^folio:\/\//i, "");
  const [rawHead, qs = ""] = tail.split("?", 2);
  const head = rawHead.replace(/\/+$/, "");
  if (head.toLowerCase() === "open") {
    const q = new URLSearchParams(qs);
    const doc = q.get("doc");
    if (!doc) return null;
    const sec = q.get("sec");
    if (doc.includes("\\") || doc.includes("/") || doc.endsWith(".md")) {
      return { slug: null, path: doc, sec };
    }
    return { slug: doc, path: null, sec };
  }
  const m = head.match(/^doc\/(.+)$/i);
  if (!m) return null;
  try {
    return { slug: decodeURIComponent(m[1]), path: null, sec: null };
  } catch {
    return { slug: m[1], path: null, sec: null };
  }
}
