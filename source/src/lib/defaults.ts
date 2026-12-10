import type { Settings } from "./types";

/* 首启默认＝浅色主题 + 石青强调（需求方 2026-11-18 定夺）。
 * 必须与 folio-core::Settings::default() 逐字段一致：生产首启实际走 Rust 默认
 * （db.settings() 无行时 unwrap_or_default），此处服务于浏览器 mock 与导入兜底。 */
/** 发送给 Rust 前把整数字段收口：拖动分隔条可能产生 560.4 这类浮点，
 * serde 对 i64/usize 会直接拒绝（invalid type: floating point）。 */
export function normalizeSettings(s: Settings): Settings {
  return {
    ...s,
    width: Math.round(s.width),
    scanLimit: s.scanLimit == null ? null : Math.round(s.scanLimit),
    sideWidth: s.sideWidth == null ? null : Math.round(s.sideWidth),
    translation: {
      ...s.translation,
      chunkChars: Math.round(s.translation.chunkChars),
      concurrency: Math.round(s.translation.concurrency),
    },
  };
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "light",
  accent: "#1B6372",
  serif: true,
  fsSerif: 15.5,
  fsSans: 14,
  width: 900,
  lh: 1.85,
  libraryRoot: null,
  scanLimit: null,
  sideWidth: null,
  letterSpacing: 0,
  paraSpacing: 1.0,
  align: "left",
  codeFs: 12.5,
  tableDensity: "standard",
  restoreOnLaunch: true,
  softBreakBr: true,
  obsidianSyntax: true,
  showBlockIds: false,
  showEditPencil: true,
  showLineNumbers: true,
  language: "auto",
  translation: {
    defaultProviderId: null,
    targetLang: "en",
    suffixStyle: "tag",
    conflictPolicy: "number",
    translateFrontmatter: false,
    addTranslatedMetadata: false,
    openAfterSave: true,
    outputMode: "same_dir",
    outputDir: null,
    preserveStructure: true,
    chunkChars: 1000,
    concurrency: 2,
    glossaryText: "",
    customPrompt: "",
  },
};
