/* 设置面板与翻译页之间的窄桥：翻译页是草稿态，保存/取消由设置面板的按钮驱动。 */
export interface TranslationPanelBridge {
  /** 写入翻译配置；false = 保存失败，面板保持打开 */
  commit?: () => Promise<boolean>;
  /** 面板关闭：未提交的草稿丢弃并从后端重载 */
  close?: () => void;
  /** 面板打开：从后端载入 */
  reload?: () => void;
  /** 恢复翻译默认项（不删除已存 Provider） */
  reset?: () => void;
}

export const translationPanel: TranslationPanelBridge = {};
