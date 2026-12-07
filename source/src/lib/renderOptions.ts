/* 阅读渲染 chrome 文案（P4b，设计 §4.6.1）：阅读窗与编辑窗「实时预览」共用同一份。
 * callout 五标签复用 editor.callout.*（与编辑右键菜单同术语）。
 * 读取 t()/locale() 信号，放进 createMemo 即随界面语言重算。 */

import { locale, t } from "./i18n";
import type { RenderOptions } from "./md";

export function buildRenderOptions(opts?: { obsidianSyntax?: boolean; embed?: "live" | "static" }): RenderOptions {
  return {
    callout: {
      note: t("editor.callout.note"),
      tip: t("editor.callout.tip"),
      important: t("editor.callout.important"),
      warning: t("editor.callout.warning"),
      caution: t("editor.callout.caution"),
    },
    copyCode: t("markdown.code.copy"),
    copyCodeTitle: t("markdown.code.copyTitle"),
    taskToggle: t("markdown.task.toggle"),
    taskNestedDisabled: t("markdown.task.nestedDisabled"),
    frontmatter: t("markdown.frontmatter"),
    footnotes: t("markdown.footnotes"),
    footnoteBack: t("markdown.footnoteBack"),
    mermaidError: t("markdown.mermaid.error"),
    mermaidAlt: t("markdown.mermaid.alt"),
    mathError: t("markdown.math.error"),
    zenumlError: t("markdown.zenuml.error"),
    zenumlLoadError: t("markdown.zenuml.loadError"),
    zenumlParseError: t("markdown.zenuml.invalidContent"),
    zenumlLineColumn: (d) => t("markdown.zenuml.lineColumn", { line: d.line, column: d.column, msg: d.msg }),
    zenumlRenderError: t("markdown.zenuml.renderError"),
    zenumlAlt: t("markdown.zenuml.alt"),
    uiLang: locale(),
    obsidianSyntax: opts?.obsidianSyntax !== false,
    embed: opts?.embed ?? "static",
    ow: {
      embedLoading: t("markdown.ow.embedLoading"),
      embedMissing: t("markdown.ow.embedMissing"),
      embedDepth: t("markdown.ow.embedDepth"),
      embedCycle: t("markdown.ow.embedCycle"),
      embedNoHeading: t("markdown.ow.embedNoHeading"),
      embedUnsupported: t("markdown.ow.embedUnsupported"),
      embedInline: t("markdown.ow.embedInline"),
      blockUnsupported: t("markdown.ow.blockUnsupported"),
      mediaMissing: t("markdown.ow.mediaMissing"),
      linkMissing: t("markdown.ow.linkMissing"),
      linkAmbiguous: t("markdown.ow.linkAmbiguous"),
      linkOutside: t("markdown.ow.linkOutside"),
      unsupported: t("markdown.ow.unsupported"),
      pdfTitle: t("markdown.ow.pdfLinkTitle"),
    },
  };
}
