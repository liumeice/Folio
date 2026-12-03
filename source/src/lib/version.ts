/* 版本呈现的唯一出口。值由 vite define 注入（见 vite.config.ts）：
 *   正式版打包：tauri.conf.json 的三段号 → "1.0.0"
 *   开发/浏览器 mock：回落 "1.0.0-dev"（基线读自 tauri.conf.json）
 * declare 必须留在这里——tsc 不认识 define 注入的全局。 */
declare const __FOLIO_VERSION__: string;

export const APP_VERSION: string = __FOLIO_VERSION__;
export const IS_DEV: boolean = APP_VERSION.endsWith("-dev");
