/* 20 种目标语言：设置页、翻译对话框、命名共用同一份常量（v0.3 §8.3）。 */
import { type MessageKey, t } from "../i18n";
import { zhCN } from "../i18n/catalog/zh-CN";

export const LANG_TAGS = [
  "en",
  "zh-CN",
  "zh-TW",
  "ja",
  "ko",
  "de",
  "fr",
  "es",
  "pt",
  "ru",
  "it",
  "ar",
  "hi",
  "th",
  "vi",
  "id",
  "tr",
  "nl",
  "pl",
  "uk",
] as const;

export type LangTag = (typeof LANG_TAGS)[number];

export function langName(tag: string): string {
  const key = `translation.lang.${tag}` as MessageKey;
  const v = t(key);
  return v === key ? tag : v;
}

/** 输出文件名「语言名称」后缀使用本地语言名，与 Rust naming::LANGS.native 对齐。
 * 直接取源语言目录（zh-CN）里的语言名：该目录始终用各语言的本地写法，不随界面语言变化。 */
export function langNative(tag: string): string {
  const key = `translation.lang.${tag}` as MessageKey;
  return (zhCN as Record<string, string>)[key] ?? tag;
}

/** 去掉文件名主干末尾已有的语言后缀（标签或本地语言名），与 Rust 同口径。 */
export function stripLangSuffix(stem: string): string {
  const lower = stem.toLowerCase();
  for (const tag of LANG_TAGS) {
    for (const label of [tag, langNative(tag)]) {
      const suffix = `.${label}`;
      if (lower.length > suffix.length && lower.endsWith(suffix.toLowerCase())) {
        return stem.slice(0, stem.length - suffix.length);
      }
    }
  }
  return stem;
}

export function langLabel(tag: string): string {
  return `${langName(tag)} (${tag})`;
}
