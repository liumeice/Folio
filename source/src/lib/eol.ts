/* 行尾口径（2026-12-03）：CodeMirror 的 Text 内部只存行，doc.toString() 恒用 LF。
 * 读盘原文可能是 CRLF/CR；编辑器文本回写 store 前必须还原原行尾，
 * 否则「编辑 → 阅读」会被脏标记误判，保存还会静默把整篇改成 LF。 */

export type Eol = "\n" | "\r\n" | "\r";

/** 取文档的主行尾；无换行或空文档按 LF。混合行尾取出现次数最多的一种。 */
export function detectEol(src: string): Eol {
  let lf = 0;
  let crlf = 0;
  let cr = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (c === 13) {
      if (src.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else {
        cr++;
      }
    } else if (c === 10) {
      lf++;
    }
  }
  if (crlf > lf && crlf >= cr) return "\r\n";
  if (cr > lf && cr > crlf) return "\r";
  return "\n";
}

/** 先统一成 LF，再转目标行尾；用于把编辑器文本还原成文件原行尾。 */
export function withEol(text: string, eol: Eol): string {
  return normalizeEol(text).replace(/\n/g, eol);
}

/** 只比较内容时使用：CRLF / CR / LF 一律折叠为 LF。 */
export function normalizeEol(text: string): string {
  return text.replace(/\r\n|\r/g, "\n");
}
