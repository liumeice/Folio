/* Obsidian 语法纯解析 + md.ts 渲染契约（N-OBS-01，P0+P1）。
 * 语法依据：docs/设计方案/Obsidian链接嵌入语法_已核验版.md */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blockIdsOfSrc,
  flipTaskInSrc,
  headingsOfSrc,
  lineKinds,
  mdToHtml,
  renderEmbeddedHtml,
} from "../../src/lib/md.ts";
import { resolveBlockId } from "../../src/lib/nav.ts";
import {
  classifyOwTarget,
  findOwTokenAt,
  normalizeOwHeading,
  owDisplayName,
  parseWiki,
  splitMdImageAlt,
  splitOwBlockIdSuffix,
  stripOwBlockIdText,
} from "../../src/lib/obsidian.ts";

const wiki = (src: string, i = 0) => {
  const w = parseWiki(src, i);
  assert.ok(w, "应解析：" + src);
  return w;
};

test("Wiki 链接：目标 / 别名 / 锚点 / 默认显示文本", () => {
  const a = wiki("[[Note]]").piece;
  assert.equal(a.kind, "link");
  assert.equal(a.target, "Note");
  assert.equal(a.anchorKind, "none");
  assert.equal(a.alias, "");
  assert.equal(owDisplayName(a), "Note");

  const b = wiki("[[Note#章节|别名]]").piece;
  assert.equal(b.target, "Note");
  assert.equal(b.anchorKind, "heading");
  assert.equal(b.anchor, "章节");
  assert.equal(b.alias, "别名");
  assert.equal(owDisplayName(b), "别名");

  const c = wiki("[[Note#一级#二级]]").piece;
  assert.equal(c.anchorKind, "heading");
  assert.equal(c.anchor, "一级#二级");
  assert.equal(owDisplayName(c), "Note > 一级 > 二级");

  const d = wiki("[[#章节]]").piece;
  assert.equal(d.target, "");
  assert.equal(d.anchorKind, "heading");
  assert.equal(owDisplayName(d), "章节");

  const e = wiki("[[Notes/Guide.md]]").piece;
  assert.equal(owDisplayName(e), "Guide.md", "显式 .md 保留在显示文本里（Obsidian 口径）");
  assert.equal(owDisplayName(wiki("[[Note.md#章节]]").piece), "Note.md > 章节");
  assert.equal(owDisplayName(wiki("[[Note#章节]]").piece), "Note > 章节");

  const f = wiki("[[Note#^abc-1]]").piece;
  assert.equal(f.anchorKind, "block");
  assert.equal(f.anchor, "abc-1");
  assert.equal(owDisplayName(f), "Note ^abc-1");
  assert.equal(owDisplayName(wiki("[[#^abc-1]]").piece), "^abc-1");

  const g = wiki("[[Doc.pdf#page=3&height=400]]").piece;
  assert.equal(g.anchorKind, "pdf");
  assert.equal(owDisplayName(g), "Doc.pdf");

  const h = wiki("[[##关键词]]").piece;
  assert.equal(h.anchorKind, "unsupported");
  assert.equal(h.target, "");

  const table = wiki("[[Note\\|**别名**]]").piece;
  assert.equal(table.target, "Note");
  assert.equal(table.alias, "**别名**", "表格内 \\| 与 | 同义；别名保留字面");
});

test("Wiki 嵌入：尺寸只认第一个数字段，不识别 Alt", () => {
  const a = wiki("![[pic.png]]").piece;
  assert.equal(a.kind, "embed");
  assert.equal(a.width, undefined);
  const b = wiki("![[assets/pic.png|600]]").piece;
  assert.equal(b.width, 600);
  assert.equal(b.height, undefined);
  const c = wiki("![[assets/pic.png|600x400]]").piece;
  assert.deepEqual([c.width, c.height], [600, 400]);
  const d = wiki("![[pic.png|截图说明|600]]").piece;
  assert.equal(d.alias, "", "嵌入 | 段不识别 Alt");
  assert.equal(d.width, 600);
});

test("语法失败 / 回退：缺 ]]、跨行、空体、后接 ( [ 均返回 null", () => {
  assert.equal(parseWiki("[[Note", 0), null);
  assert.equal(parseWiki("[[a\nb]]", 0), null);
  assert.equal(parseWiki("[[  ]]", 0), null);
  assert.equal(parseWiki("[[foo]](url)", 0), null, "回退标准 Markdown 链接");
  assert.equal(parseWiki("![[foo]](url)", 0), null, "回退标准 Markdown 图片");
});

test("Markdown 图片尺寸：末段数字才生效，其余仍是 alt", () => {
  assert.deepEqual(splitMdImageAlt("Alt|600"), { alt: "Alt", width: 600, height: undefined });
  assert.deepEqual(splitMdImageAlt("Alt|600x400"), { alt: "Alt", width: 600, height: 400 });
  assert.deepEqual(splitMdImageAlt("Alt|notasize"), { alt: "Alt|notasize" });
  assert.deepEqual(splitMdImageAlt("600"), { alt: "", width: 600, height: undefined });
  assert.deepEqual(splitMdImageAlt("Alt|0"), { alt: "Alt|0" });
});

test("类型分类与标题归一", () => {
  assert.equal(classifyOwTarget("a.md"), "doc");
  assert.equal(classifyOwTarget("a"), "doc");
  assert.equal(classifyOwTarget("a.PNG"), "image");
  assert.equal(classifyOwTarget("a.webm"), "video");
  assert.equal(classifyOwTarget("a.mp3"), "audio");
  assert.equal(classifyOwTarget("a.pdf"), "pdf");
  assert.equal(classifyOwTarget("a.canvas"), "canvas");
  assert.equal(classifyOwTarget("a.exe"), "unsupported");
  assert.equal(normalizeOwHeading("**粗体** `code` [x](u)"), "粗体 code x");
});

test("md.ts：Wiki 链接/图片/尺寸渲染 + 开关关闭按字面", () => {
  const h = mdToHtml("[[Note]]");
  assert.ok(h.includes('<a class="ow-link" data-ow-link="1" data-ow-target="Note" href="#">Note</a>'), h);

  const img = mdToHtml("![[pic.png|600]]");
  assert.ok(img.includes('class="ow-img ow-sized"'), img);
  assert.ok(img.includes('data-ow-w="600"'), img);
  assert.ok(img.includes("width:600px;max-width:100%;height:auto"), img);

  const mdImg = mdToHtml("![Alt|600x400](pic.png)");
  assert.ok(mdImg.includes('class="ow-sized"'), mdImg);
  assert.ok(mdImg.includes('alt="Alt"'), mdImg);
  assert.ok(mdImg.includes("width:600px;height:400px"), mdImg);

  const off = mdToHtml("[[Note]] 和 ![Alt|600](pic.png)", { obsidianSyntax: false });
  assert.ok(off.includes("[[Note]]"), off);
  assert.ok(off.includes('alt="Alt|600"'), off);
  assert.ok(!off.includes("data-ow-"), off);
});

test("P2 块 ID：行尾/独立行/最后 token/转义/非法字符", () => {
  assert.equal(splitOwBlockIdSuffix("段落 ^intro").id, "intro");
  assert.equal(splitOwBlockIdSuffix("段落 ^intro").text, "段落");
  assert.equal(splitOwBlockIdSuffix("段落 ^old ^new").id, "new");
  assert.equal(splitOwBlockIdSuffix("段落 \\^literal").id, undefined);
  assert.equal(splitOwBlockIdSuffix("^standalone").id, undefined, "独立行不按行尾形态");
  assert.equal(stripOwBlockIdText("标题 ^steps"), "标题");
  assert.equal(stripOwBlockIdText("标题 ^bad_id"), "标题 ^bad_id", "非法 ID 保留字面");
  assert.equal(normalizeOwHeading("安装步骤 ^steps"), "安装步骤");

  const refs = blockIdsOfSrc("第一段 ^a\n\n第二段 ^a\n^b\n");
  assert.deepEqual(
    refs.map((r) => [r.id, r.line]),
    [
      ["a", 0],
      ["a", 2],
      ["b", 3],
    ],
  );
  assert.equal(refs[0].dup, true);
});

test("P2 块 ID：渲染附着、剥离与设置关闭", () => {
  const p = mdToHtml("段落 ^intro");
  assert.ok(p.includes('<p data-line-start="0" data-line-end="0" data-block-id="intro">段落</p>'), p);
  assert.ok(!p.includes("^intro"), p);

  const h = mdToHtml("### 安装步骤 ^steps");
  assert.ok(h.includes('data-sec-text="安装步骤"') && h.includes('data-block-id="steps"'), h);

  const li = mdToHtml("- [ ] 检查配置 ^task-1");
  assert.ok(li.includes('<li class="task"') && li.includes('data-block-id="task-1"'), li);
  assert.ok(li.includes("检查配置") && !li.includes("^task-1"), li);

  const setext = mdToHtml("标题\n^sid\n---");
  assert.ok(setext.includes('data-block-id="sid"') && setext.includes(">标题</h2>"), setext);

  const standalone = mdToHtml("段落\n^pid");
  assert.ok(standalone.includes('data-line-end="1" data-block-id="pid"'), standalone);

  const table = mdToHtml("| a | b |\n|---|---|\n| 1 | 2 |\n^table-1");
  assert.ok(table.includes('class="tw-tbl"') && table.includes('data-block-id="table-1"'), table);

  const code = mdToHtml("```js\nx\n```\n^code-1");
  assert.ok(code.includes('class="codeblock"') && code.includes('data-block-id="code-1"'), code);

  const list = mdToHtml("- a\n- b\n^list-1");
  assert.ok(list.includes('<ul data-line-start="0" data-line-end="2" data-block-id="list-1">'), list);

  const dup = mdToHtml("第一段 ^a\n\n第二段 ^a");
  assert.ok(dup.includes('data-block-id="a"'), dup);
  assert.ok(dup.includes('data-block-id="a" data-block-id-dup="1"'), dup);

  const off = mdToHtml("段落 ^intro", { obsidianSyntax: false });
  assert.ok(off.includes("段落 ^intro") && !off.includes("data-block-id"), off);
});

test("P2 坐标契约：块 ID 不改变行种类/标题/任务坐标", () => {
  const withIds = "# 标题 ^h\n\n- [ ] 任务 ^t\n\n段落 ^p\n";
  const without = "# 标题\n\n- [ ] 任务\n\n段落\n";
  assert.deepEqual(lineKinds(withIds), lineKinds(without));
  const h = headingsOfSrc(withIds);
  assert.equal(h.length, 1);
  assert.equal(h[0].text, "标题 ^h", "解析层保留原始标题文本，展示层才剥离");
  const flipped = flipTaskInSrc(withIds, 0);
  assert.ok(flipped?.includes("[x] 任务 ^t"), flipped ?? "");
  assert.equal(blockIdsOfSrc(withIds).length, 3);

  const refs = blockIdsOfSrc("第一段 ^x\n\n第二段 ^x");
  const hit = resolveBlockId(refs, "x");
  assert.deepEqual(hit, { line: 0, duplicate: true });
  assert.equal(resolveBlockId(refs, "nope"), null);

  const token = findOwTokenAt("前面 [[Note#^b]] 后面", 8);
  assert.equal(token?.piece.target, "Note");
  assert.equal(token?.piece.anchorKind, "block");
  assert.equal(findOwTokenAt("`[[Note]]`", 4)?.piece.target, "Note");
});

test("md.ts：整行嵌入升级 / static 模式只出卡片 / 嵌入正文无宿主坐标", () => {
  const live = mdToHtml("![[Note#章节]]", { embed: "live" });
  assert.ok(live.includes('data-ow-embed="note"'), live);
  assert.ok(live.includes('data-ow-state="loading"'), live);
  assert.ok(live.includes('data-line-start="0"'), "容器保留宿主行锚");

  const stat = mdToHtml("![[Note#章节]]", { embed: "static" });
  assert.ok(!stat.includes('data-ow-state="loading"'), stat);
  assert.ok(stat.includes("ow-embed-inline"), stat);

  const blockEmbed = mdToHtml("![[Note#^quote-1]]", { embed: "live" });
  assert.ok(
    blockEmbed.includes('data-ow-embed="note"') && blockEmbed.includes('data-ow-anchor-kind="block"'),
    blockEmbed,
  );
  assert.ok(blockEmbed.includes('data-ow-anchor="quote-1"'), blockEmbed);

  const emb = renderEmbeddedHtml("---\ntitle: x\n---\n\n# A\n\n- [ ] task\n\n段落 ^b\n\n![](a.png)", {
    basePath: "C:/vault/Note.md",
    depth: 1,
  });
  assert.ok(emb.includes('class="ow-embed-body"'), emb);
  assert.ok(emb.includes("<h1>A</h1>"), emb);
  assert.ok(emb.includes('data-block-id="b"'), "块嵌入提取依赖嵌入渲染保留块 ID");
  assert.ok(!emb.includes("data-sec"), emb);
  assert.ok(!emb.includes("data-task"), emb);
  assert.ok(!emb.includes("data-line-start"), emb);
  assert.ok(!emb.includes('id="sec-'), emb);
});
