/* Obsidian 链接/嵌入水合（N-OBS-01 §7.5）：阅读窗与编辑窗「实时预览」共用。
 * 解析全部走 Rust；这里只发批量 IPC、回填链接/图片/媒体/笔记嵌入。
 * 嵌入递归：深度 ≤ 2、单文档 ≤ 20、循环链检测；正文插入后清宿主坐标属性。 */

import { api } from "./api";
import { applyColorChips } from "./colorchip";
import { t } from "./i18n";
import { headingsOfSrc, type RenderOptions, renderEmbeddedHtml } from "./md";
import { normalizeOwHeading, owBaseName } from "./obsidian";
import type { OwResolved, OwTargetRef } from "./types";

const MAX_EMBED_DEPTH = 2;
const MAX_EMBEDS = 20;

export interface HydrateObsidianOptions {
  /** 渲染容器（阅读正文 article / 编辑分栏预览 article） */
  root: HTMLElement;
  /** 宿主文档路径：相对目标解析、嵌入读取的基准 */
  docPath: string;
  vaultRoot: string | null;
  /** 宿主渲染选项（与 mdToHtml 同一份；嵌入正文沿用） */
  renderOptions: () => RenderOptions;
  /** 异步返回时判断这一版 DOM 是否已作废（重渲/切文档）；调用方按渲染序号实现 */
  isStale?: () => boolean;
}

export function owFailText(status: OwResolved["status"]): string {
  if (status === "ambiguous") return t("markdown.ow.linkAmbiguous");
  if (status === "outside") return t("markdown.ow.linkOutside");
  if (status === "unsupported") return t("markdown.ow.unsupported");
  return t("markdown.ow.linkMissing");
}

function owEmbedError(el: HTMLElement, msg: string) {
  el.dataset.owState = "broken";
  el.classList.add("ow-broken");
  const b = el.querySelector(".ow-embed-loading");
  if (!b) return;
  const box = document.createElement("div");
  box.className = "ow-embed-error";
  box.textContent = "⚠ " + msg;
  b.replaceWith(box);
}

function cleanEmbedDom(root: HTMLElement) {
  root.querySelectorAll("[data-line-start],[data-line-end],[data-sec],[data-task]").forEach((el) => {
    el.removeAttribute("data-line-start");
    el.removeAttribute("data-line-end");
    el.removeAttribute("data-sec");
    el.removeAttribute("data-task");
  });
  root.querySelectorAll('[id^="sec-"],[id^="fn-"],[id^="fnref-"]').forEach((el) => el.removeAttribute("id"));
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 章节切片（§7.4）：`#一级#二级` 按 outline 层级链下钻；找不到返回 null。 */
function sliceEmbedByHeading(src: string, anchor: string): string | null {
  const want = anchor.split("#").map(normalizeOwHeading).filter(Boolean);
  if (!want.length) return src;
  const hs = headingsOfSrc(src);
  let startIdx = -1;
  let level = 0;
  let pi = 0;
  for (let k = 0; k < hs.length; k++) {
    const h = hs[k];
    const text = normalizeOwHeading(h.text);
    if (pi === 0) {
      if (text === want[0]) {
        startIdx = k;
        level = h.level;
        pi = 1;
        if (pi >= want.length) break;
      }
      continue;
    }
    if (pi < want.length && h.level > level && text === want[pi]) {
      pi++;
      level = h.level;
      if (pi >= want.length) break;
    }
  }
  if (startIdx < 0 || pi < want.length) return null;
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let end = lines.length;
  for (let k = startIdx + 1; k < hs.length; k++) {
    if (hs[k].level <= level) {
      end = hs[k].line;
      break;
    }
  }
  return lines.slice(hs[startIdx].line, end).join("\n");
}

export async function hydrateObsidian(opts: HydrateObsidianOptions): Promise<void> {
  const { root, docPath, vaultRoot, renderOptions } = opts;
  const stale = opts.isStale ?? (() => false);
  const budget = { n: 0 };

  async function hydrateRoot(rootEl: ParentNode, basePath: string, depth: number, chain: string[]): Promise<void> {
    // 标准 Markdown 相对链接收编到同一解析/点击链路（文档目录优先，vault 回退）
    rootEl.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
      if (a.dataset.owHydrated || a.classList.contains("ow-link")) return;
      const href = (a.getAttribute("href") || "").trim();
      if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
      const [rawPath, rawFrag] = href.split("#");
      const path = decodeSafe(rawPath.split("?")[0]);
      if (!/\.(md|markdown|txt)$/i.test(path)) return;
      a.dataset.owLink = "1";
      a.dataset.owStandard = "1";
      a.dataset.owTarget = path;
      a.classList.add("ow-link");
      a.removeAttribute("target");
      if (rawFrag) {
        a.dataset.owAnchorKind = "heading";
        a.dataset.owAnchor = decodeSafe(rawFrag);
      }
    });

    type Item = { el: HTMLElement; type: "link" | "image" | "media" | "embed"; base: string };
    const items: Item[] = [];
    const refs: OwTargetRef[] = [];
    const seen = new Set<string>();
    const push = (el: HTMLElement, type: Item["type"], mode: "link" | "embed", preferBase = false) => {
      if (el.dataset.owHydrated) return;
      const base = el.closest<HTMLElement>("[data-ow-base]")?.dataset.owBase || basePath;
      const target = el.dataset.owTarget ?? "";
      if (type === "link" && el.hasAttribute("data-ow-block")) {
        el.dataset.owHydrated = "1";
        el.classList.add("ow-broken");
        el.title = t("markdown.ow.blockUnsupported");
        return;
      }
      if (!target) {
        // 同文档链接：路径即宿主；空锚点无动作
        el.dataset.owHydrated = "1";
        el.dataset.owState = "ok";
        el.dataset.owPath = basePath;
        el.dataset.owKind = "doc";
        return;
      }
      const key = base + "\0" + mode + "\0" + target;
      if (seen.has(key)) {
        // 同一目标多个 DOM：单独入 items，但只发一次 ref
        items.push({ el, type, base });
      } else {
        seen.add(key);
        items.push({ el, type, base });
        refs.push({ target, mode, basePath: base, preferBase });
      }
    };

    rootEl
      .querySelectorAll<HTMLElement>("[data-ow-link]")
      .forEach((el) => push(el, "link", "link", el.dataset.owStandard === "1"));
    rootEl.querySelectorAll<HTMLImageElement>('img[data-ow-embed="image"]').forEach((el) => push(el, "image", "embed"));
    rootEl
      .querySelectorAll<HTMLMediaElement>("audio[data-ow-embed],video[data-ow-embed]")
      .forEach((el) => push(el, "media", "embed"));
    rootEl
      .querySelectorAll<HTMLElement>('[data-ow-embed="note"],[data-ow-embed="canvas"],[data-ow-embed="base"]')
      .forEach((el) => push(el, "embed", "embed"));

    if (!items.length) return;
    const resolved = await api.resolveObsidianTargets(vaultRoot, refs);
    if (stale()) return;
    const byKey = new Map<string, OwResolved>();
    for (let i = 0; i < refs.length; i++)
      byKey.set(refs[i].basePath + "\0" + refs[i].mode + "\0" + refs[i].target, resolved[i]);

    const assets: (string | null)[] = resolved.map((r) =>
      (r.status === "ok" || r.status === "ambiguous") &&
      r.path &&
      (r.kind === "image" || r.kind === "audio" || r.kind === "video")
        ? r.path
        : null,
    );
    const assetUrls = await api.toAssetSrcs(assets);
    if (stale()) return;

    for (const it of items) {
      const r = byKey.get(
        it.base + "\0" + (it.type === "link" ? "link" : "embed") + "\0" + (it.el.dataset.owTarget ?? ""),
      );
      if (!r) continue;
      if (it.type === "link") {
        it.el.dataset.owHydrated = "1";
        it.el.dataset.owState = r.status;
        if ((r.status === "ok" || r.status === "ambiguous") && r.path) {
          it.el.dataset.owPath = r.path;
          it.el.dataset.owKind = r.kind;
          if (r.status === "ambiguous") {
            it.el.classList.add("ow-ambiguous");
            it.el.title = t("markdown.ow.linkAmbiguous");
          }
          if (r.kind === "pdf") it.el.title = t("markdown.ow.pdfLinkTitle");
        } else {
          it.el.classList.add("ow-broken");
          it.el.title = owFailText(r.status);
        }
        continue;
      }
      if (it.type === "image") {
        const img = it.el as HTMLImageElement;
        img.dataset.owHydrated = "1";
        const idx = resolved.indexOf(r);
        const url = assetUrls[idx];
        if ((r.status === "ok" || r.status === "ambiguous") && r.path && url) {
          img.src = url;
          img.dataset.folioLocal = r.path;
          img.dataset.owPath = r.path;
          img.dataset.owState = r.status;
          img.dataset.owKind = "image";
        } else {
          img.dataset.owState = r.status;
          img.classList.add("img-missing");
          img.alt = owBaseName(img.dataset.owTarget || "") + " · " + owFailText(r.status);
          img.title = img.alt;
        }
        continue;
      }
      if (it.type === "media") {
        const media = it.el as HTMLMediaElement;
        media.dataset.owHydrated = "1";
        const idx = resolved.indexOf(r);
        const url = assetUrls[idx];
        if ((r.status === "ok" || r.status === "ambiguous") && r.path && url) {
          media.src = url;
          media.dataset.owPath = r.path;
          media.dataset.owState = r.status;
        } else {
          const ph = document.createElement("span");
          ph.className = "ow-media-missing";
          ph.textContent = "⚠ " + (media.dataset.owTarget || "") + " · " + owFailText(r.status);
          media.replaceWith(ph);
        }
        continue;
      }
      // 笔记/画布/数据库块级嵌入
      const el = it.el;
      el.dataset.owHydrated = "1";
      if ((r.status !== "ok" && r.status !== "ambiguous") || !r.path) {
        owEmbedError(el, owFailText(r.status));
        continue;
      }
      if (r.kind === "canvas" || r.kind === "base") {
        el.dataset.owState = "ready";
        const b = el.querySelector(".ow-embed-loading");
        if (b) {
          const card = document.createElement("div");
          card.className = "ow-broken-card";
          card.textContent = (r.kind === "canvas" ? "Canvas" : "Base") + " · " + t("markdown.ow.embedUnsupported");
          b.replaceWith(card);
        }
        continue;
      }
      if (r.kind !== "doc") {
        owEmbedError(el, t("markdown.ow.embedUnsupported"));
        continue;
      }
      if (chain.includes(r.path)) {
        owEmbedError(el, t("markdown.ow.embedCycle") + " · " + owBaseName(r.path));
        continue;
      }
      if (depth >= MAX_EMBED_DEPTH) {
        owEmbedError(el, t("markdown.ow.embedDepth") + " · " + owBaseName(r.path));
        continue;
      }
      if (budget.n >= MAX_EMBEDS) {
        owEmbedError(el, t("markdown.ow.embedDepth"));
        continue;
      }
      const anchorKind = el.dataset.owAnchorKind || (el.dataset.owAnchor ? "heading" : "none");
      if (anchorKind === "block") {
        owEmbedError(el, t("markdown.ow.blockUnsupported"));
        continue;
      }
      let src: string;
      try {
        src = await api.readEmbedDoc(docPath, vaultRoot, r.path);
      } catch {
        owEmbedError(el, t("markdown.ow.embedMissing"));
        continue;
      }
      if (stale()) return;
      let body = src;
      if (anchorKind === "heading" && el.dataset.owAnchor) {
        const sliced = sliceEmbedByHeading(body, el.dataset.owAnchor);
        if (sliced == null) {
          owEmbedError(el, t("markdown.ow.embedNoHeading"));
          continue;
        }
        body = sliced;
      }
      budget.n++;
      const holder = document.createElement("div");
      holder.innerHTML = renderEmbeddedHtml(body, {
        basePath: r.path,
        depth: depth + 1,
        renderOptions: renderOptions(),
      });
      const box = holder.firstElementChild as HTMLElement | null;
      if (!box) {
        owEmbedError(el, t("markdown.ow.embedMissing"));
        continue;
      }
      cleanEmbedDom(box);
      el.querySelector(".ow-embed-loading")?.remove();
      el.appendChild(box);
      el.dataset.owState = "ready";
      const st = el.querySelector(".eh-status");
      if (st) st.textContent = owBaseName(r.path);
      applyColorChips(box);
      await hydrateRoot(box, r.path, depth + 1, chain.concat([r.path]));
      if (stale()) return;
    }
  }

  await hydrateRoot(root, docPath, 0, [docPath]);
}
