/* 20 种目标语言：设置页、翻译对话框、命名共用同一份常量（v0.3 §8.3）。 */
import { type MessageKey, t } from "../i18n";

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

export function langLabel(tag: string): string {
  return `${langName(tag)} (${tag})`;
}
