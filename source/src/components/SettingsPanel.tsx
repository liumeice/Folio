/* 设置中心：逐像素移植原型 MoPage 布局——左分组导航 + 右内容（抬头→分组标题→圆角卡片→一行行）。
 * 2026-11-16 形态对齐原型：居中独立浮窗（.st-win 1060×640 上限）+ 轻遮罩（.st-panel 全屏容器），
 * 主界面保持可见且挂载；关闭=Esc / 点遮罩空白（见根节点 onClick）/ 标题栏 ⚙ 再点 / 确定 / 取消。
 * 抬头动作（需求方 2026-11-18 定名）：取消 / 确定（主按钮）/ 导入配置 · 导出配置（图标钮）。
 * 本视图不做数据判断：有哪几组、每组哪几行、每行吃什么控件、取值域、文案，全在 lib/settings-spec.ts（可单测）。
 * 即时写 SQLite 语义保留：改动即时落库；「取消」= 回滚到打开面板时的快照并关窗；「确定」= 直接关窗（早已即时保存）。 */
import { createEffect, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import { ACCENTS } from "../lib/accent";
import { revealInFolder } from "../lib/actions";
import { api } from "../lib/api";
import { t, tp } from "../lib/i18n";
import { formatNumber } from "../lib/i18n/format";
import { activeDomain, bump, GROUPS, ITEMS, resetPatch, type SettingItem } from "../lib/settings-spec";
import { useStore } from "../lib/store";
import { translationPanel } from "../lib/translation/panelBridge";
import * as ui from "../lib/ui";
import LangSelect from "./LangSelect";
import TranslationSettings from "./TranslationSettings";

/** 三张主题卡的迷你预览配色（纹路第 1/4 条走 var(--accent)，随所选强调色实时变；其余为各主题中性色） */
/** 确认框里的数据库文件大小：按 B/KB/MB 取一档，保留 1 位小数 */
function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const THEME_PREVIEW: Record<string, { bg: string; side: string; bar: string }> = {
  dark: { bg: "#101A2C", side: "#0E1728", bar: "#2A3B58" },
  light: { bg: "#FFFFFF", side: "#E9ECF3", bar: "#DBE0E9" },
  sepia: { bg: "#FAF4E6", side: "#EAE0C4", bar: "#DED2B9" },
};

function Control(props: { item: SettingItem; disabled?: boolean }) {
  const s = useStore();
  const st = () => s.settings();
  const val = () => props.item.get(st());
  const apply = (raw: number | string | boolean) => s.saveSettings(props.item.set(st(), raw));

  if (props.item.control.kind === "themeCard") {
    return (
      <div class="thcs">
        <For each={props.item.control.options}>
          {([v, labelKey]) => {
            const p = THEME_PREVIEW[v] ?? THEME_PREVIEW.dark;
            return (
              <div
                class="thc"
                role="button"
                tabindex={0}
                aria-pressed={val() === v}
                title={t(labelKey)}
                onClick={() => apply(v)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    apply(v);
                  }
                }}
              >
                <div class="prev" style={{ background: p.bg }}>
                  <span class="side" style={{ background: p.side }} />
                  <span class="l" style={{ background: "var(--accent)", width: "62%" }} />
                  <span class="l" style={{ background: p.bar, width: "90%" }} />
                  <span class="l" style={{ background: p.bar, width: "82%" }} />
                  <span class="l" style={{ background: "var(--accent)", width: "55%" }} />
                </div>
                <div class="meta">{t(labelKey)}</div>
              </div>
            );
          }}
        </For>
      </div>
    );
  }

  if (props.item.control.kind === "swatch") {
    const cur = () => String(val()).toLowerCase();
    return (
      <div class="swatches">
        <For each={ACCENTS}>
          {(a) => (
            <button
              type="button"
              class="swatch"
              title={
                a.tiered
                  ? t("settings.panel.accentTiered", { name: t(a.nameKey), light: a.light, dark: a.dark })
                  : t(a.nameKey)
              }
              aria-label={t(a.nameKey)}
              classList={{ on: cur() === a.id.toLowerCase() }}
              style={{ background: a.tiered ? `linear-gradient(135deg, ${a.light} 0 50%, ${a.dark} 50% 100%)` : a.id }}
              onClick={() => apply(a.id)}
            >
              <span class="dot" />
            </button>
          )}
        </For>
      </div>
    );
  }

  if (props.item.control.kind === "segment") {
    return (
      <div class="st-radios">
        <For each={props.item.control.options}>
          {([v, labelKey]) => (
            <button type="button" class="st-radio" aria-pressed={val() === v} onClick={() => apply(v)}>
              {t(labelKey)}
            </button>
          )}
        </For>
      </div>
    );
  }
  // switch：布尔开关（§4.8 控件表 34×20 胶囊；aria-checked 驱动配色与钮位）
  if (props.item.control.kind === "switch") {
    const on = () => val() === true;
    return (
      <button
        type="button"
        class="st-sw"
        role="switch"
        aria-checked={on()}
        aria-disabled={props.disabled ? "true" : "false"}
        aria-label={t(props.item.labelKey)}
        disabled={props.disabled}
        onClick={() => {
          if (!props.disabled) apply(!on());
        }}
      >
        <span class="st-sw-knob" />
      </button>
    );
  }
  // language：界面语言下拉（旗帜 + 自身语言名；紧凑形态，后续加语言只加菜单项）
  if (props.item.control.kind === "language") return <LangSelect />;
  const num = () => val() as number;
  const d = () => activeDomain(props.item, st())!;
  const shown = () => (props.item.fmt ? props.item.fmt(val() as number, st()) : String(val()));

  if (props.item.control.kind === "range") {
    return (
      <div class="st-ctlrow">
        <input
          type="range"
          class="st-slider"
          aria-label={t(props.item.labelKey)}
          min={d().min}
          max={d().max}
          step={d().step}
          value={num()}
          onInput={(e) => apply(Number(e.currentTarget.value))}
          onChange={() => s.flushSettings()}
        />
        <span class="st-value">{shown()}</span>
      </div>
    );
  }
  // stepper：− 值 +
  return (
    <div class="st-ctlrow">
      <button
        type="button"
        class="st-btn"
        aria-label={t("settings.panel.decrease", { label: t(props.item.labelKey) })}
        onClick={() => apply(bump(props.item, st(), -1))}
      >
        −
      </button>
      <span class="st-value">{shown()}</span>
      <button
        type="button"
        class="st-btn"
        aria-label={t("settings.panel.increase", { label: t(props.item.labelKey) })}
        onClick={() => apply(bump(props.item, st(), 1))}
      >
        +
      </button>
    </div>
  );
}

export default function SettingsPanel() {
  const s = useStore();
  const items = (gid: string) => ITEMS.filter((i) => i.group === gid);
  const itemOn = (key: string) => ITEMS.find((i) => i.key === key)?.get(s.settings()) === true;
  const isDisabled = (item: SettingItem) => !!item.parentKey && !itemOn(item.parentKey);
  const hasSub = (item: SettingItem) => ITEMS.some((i) => i.parentKey === item.key);
  const [active, setActive] = createSignal<string>(GROUPS[0]?.id ?? "appearance");
  const isTranslation = () => active() === "translation";
  const normalGroups = GROUPS.filter((g) => g.id !== "translation");
  let baseline: ReturnType<typeof s.settings> | null = null;
  /** 只有本次打开设置期间真正进过翻译页，点「确定」才提交翻译草稿；
   *  否则仅改主题等普通设置也会把翻译页自动播种的 Provider 一并落库。 */
  let translationVisited = false;

  // CON-03：快照只依赖 settingsOpen 的「打开」沿。此前 effect 里裸读 s.settings()，
  // 任何一次改设置都会重跑本 effect 并把基线刷成"刚改完的值"——撤销成了空操作。
  // on() 限定追踪源 + untrack() 取值：只有面板从关到开才抓一次真快照。
  createEffect(
    on(ui.settingsOpen, (open) => {
      if (open) {
        baseline = untrack(() => ({ ...s.settings() }));
        translationVisited = isTranslation();
        translationPanel.reload?.();
        queueMicrotask(onBodyScroll); // 打开时先按当前滚动位置校准一次高亮
      } else {
        s.flushSettings(); // 任何关闭路径（确定/取消/Esc/遮罩）都把待写设置落库
        translationPanel.close?.(); // 未提交的翻译草稿在关闭时回滚
      }
    }),
  );

  // 外部（如翻译对话框「更换」）打开设置时定位到指定分组；设置已开时也能切换。
  createEffect(() => {
    const target = ui.settingsGroup();
    if (!target || !ui.settingsOpen()) return;
    setActive(target);
    translationVisited = target === "translation";
    ui.setSettingsGroup(null);
  });

  /* 滚动定位（bug 2026-11-23：滚动详情页时导航高亮不跟随）。
   * 判定线=详情区视口顶 + 12px：最后一个「标题已越过判定线」的分组为当前组；
   * 滚到底时强制最后一组（末组内容短、标题永远到不了判定线的场景）。 */
  let bodyEl: HTMLDivElement | undefined;
  let spyMuteUntil = 0;
  let scrollRaf = 0;
  onCleanup(() => {
    if (scrollRaf) cancelAnimationFrame(scrollRaf);
  });
  function onBodyScroll() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      measureBodyScroll();
    });
  }
  function measureBodyScroll() {
    if (!bodyEl || isTranslation() || Date.now() < spyMuteUntil) return;
    const line = bodyEl.getBoundingClientRect().top + 12;
    const secs = [...bodyEl.querySelectorAll<HTMLElement>(".st-group")];
    if (!secs.length) return;
    let cur = secs[0].id;
    for (const sec of secs) {
      if (sec.getBoundingClientRect().top <= line) cur = sec.id;
    }
    if (bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 2) cur = secs[secs.length - 1].id;
    const gid = cur.replace(/^cfg-/, "");
    if (gid && gid !== active()) setActive(gid);
  }

  function goGroup(gid: string) {
    setActive(gid);
    if (gid === "translation") {
      translationVisited = true;
      return;
    }
    spyMuteUntil = Date.now() + 650; // 平滑滚动期间不要被滚动监听抢回上一组
    requestAnimationFrame(() =>
      document.getElementById(`cfg-${gid}`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  }

  async function onExport() {
    const path = await api.exportSettings(s.settings());
    s.toast(path ? t("settings.panel.exported", { path }) : t("settings.panel.exportCancelled"));
  }
  /* 清空本地数据库：确认框 → 删 SQLite 数据 → 重新加载（浏览器 mock 清演示数据）。
   * 只动本地库，不碰磁盘上的 Markdown 文件；设置的「取消」不参与（已删除的数据无法快照回滚）。 */
  async function onClearDb() {
    // 确认框展示数据库文件完整路径与占用大小（2026-11-25）；点路径在资源管理器中定位。
    // 取不到信息时不阻断清空，退回纯说明文案。
    let rows: [string, string | { text: string; onClick?: () => void }[], (() => void)?][] | undefined;
    try {
      const info = await api.dbInfo();
      // 只显示文件名（2026-11-25）；点击仍在资源管理器中定位完整路径
      const name = info.path.split(/[\\/]/).pop() || info.path;
      rows = [
        [
          t("settings.panel.clearDbPath"),
          [
            {
              text: name,
              onClick: () => {
                void revealInFolder(info.path, s);
              },
            },
            { text: fmtSize(info.size) },
            { text: tp("settings.panel.clearDbDocsInline", info.docs, { count: formatNumber(info.docs) }) },
          ],
        ],
      ];
    } catch {
      /* 数据库信息不可用：只显示原有说明 */
    }
    const ok = await ui.ask({
      title: t("settings.panel.clearDbTitle"),
      note: t("settings.panel.clearDbNote"),
      icon: "i-warn-tri",
      ok: t("settings.panel.clearDbConfirm"),
      rows,
      plainBox: true,
    });
    if (ok !== true) return;
    try {
      await api.resetDatabase();
      location.reload();
    } catch (e) {
      s.toast(t("settings.panel.clearDbFailed") + ui.fmtErr(e));
    }
  }

  async function onImport() {
    const r = await api.importSettings(); // UI-12：取消/无效/成功 三态分开提示
    if (r.kind === "cancel") return; // 取消保持零打扰（与其它对话框口径一致）
    if (r.kind === "invalid") {
      s.toast(t("settings.panel.importFailed") + r.why);
      return;
    }
    s.saveSettings(r.settings); // 整份覆盖并即时落库（字段已过白名单/夹紧校验）
    s.toast(t("settings.panel.imported"));
  }
  /* 取消 = 恢复打开面板时的快照并关闭窗口（需求方 2026-11-18：撤销更改→取消）。
   * 不弹 toast：窗子一关、界面回退本身就是反馈，取消类操作零打扰（§5.3）。 */
  async function onCancel() {
    if (baseline) s.saveSettings(baseline);
    s.flushSettings(); // 回滚也必须立即落库，不能等防抖
    translationPanel.close?.();
    ui.setSettingsOpen(false);
  }

  async function onOk() {
    if (translationVisited && translationPanel.commit) {
      const ok = await translationPanel.commit();
      if (!ok) return;
    }
    s.flushSettings();
    ui.setSettingsOpen(false);
  }

  return (
    <aside
      class="st-panel"
      id="settings-panel"
      role="region"
      aria-label={t("settings.panel.title")}
      onClick={(e) => {
        if (e.target === e.currentTarget) ui.setSettingsOpen(false);
      }}
    >
      <div class="st-win">
        <nav class="stabs" aria-label={t("settings.panel.sections")}>
          <div class="stabs-hd">
            <span class="avatar">F</span>
            {t("settings.panel.title")}
          </div>
          <For each={GROUPS}>
            {(g) => (
              <>
                <Show when={g.id === "translation"}>
                  <span class="stab-sep" aria-hidden="true" />
                </Show>
                <button type="button" class="stab" classList={{ on: active() === g.id }} onClick={() => goGroup(g.id)}>
                  <svg class="ico ico-14" aria-hidden="true">
                    <use href={`#${g.icon}`} />
                  </svg>
                  {t(g.titleKey)}
                  <Show when={g.isNew}>
                    <span class="stab-new">{t("settings.translation.new")}</span>
                  </Show>
                </button>
              </>
            )}
          </For>
        </nav>

        <div class="st-main">
          <header class="st-head">
            <div class="st-headtext">
              <div class="st-title">
                {isTranslation() ? t("settings.translation.pageTitle") : t("settings.panel.title")}
              </div>
              <div class="st-desc">
                {isTranslation() ? t("settings.translation.pageDesc") : t("settings.panel.desc")}
              </div>
            </div>
            <span class="st-spacer" />
            <button
              type="button"
              class="st-action"
              title={t("settings.panel.importTitle")}
              onClick={() => void onImport()}
            >
              <svg class="ico ico-14">
                <use href="#i-upload" />
              </svg>
            </button>
            <button
              type="button"
              class="st-action"
              title={t("settings.panel.exportTitle")}
              onClick={() => void onExport()}
            >
              <svg class="ico ico-14">
                <use href="#i-download" />
              </svg>
            </button>
            {/* §8.2 按钮组口径：等宽、取消（dismiss）居左、主操作居右 */}
            <span class="mfb">
              <button
                type="button"
                class="st-action"
                title={t("settings.panel.cancelTitle")}
                onClick={() => void onCancel()}
              >
                <svg class="ico ico-14">
                  <use href="#i-x" />
                </svg>
                {t("common.action.cancel")}
              </button>
              <button
                type="button"
                class="st-action primary"
                title={t("settings.panel.okTitle")}
                onClick={() => void onOk()}
              >
                <svg class="ico ico-14">
                  <use href="#i-check" />
                </svg>
                {t("common.action.ok")}
              </button>
            </span>
          </header>

          <div class="st-body" id="st-body" ref={bodyEl} onScroll={onBodyScroll} hidden={isTranslation()}>
            <For each={normalGroups}>
              {(g) => (
                <Show when={items(g.id).length > 0}>
                  <section class="st-group" id={`cfg-${g.id}`}>
                    <div class="st-group-title">{t(g.titleKey)}</div>
                    <div class="st-card">
                      <For each={items(g.id)}>
                        {(item) => (
                          <div
                            class="st-row"
                            classList={{
                              "st-row-sub": !!item.parentKey,
                              "has-sub": hasSub(item),
                              "is-disabled": isDisabled(item),
                            }}
                            aria-disabled={isDisabled(item) ? "true" : undefined}
                          >
                            <div class="st-info">
                              <div class="st-label">{t(item.labelKey)}</div>
                              <Show when={item.hintKey}>
                                <div class="st-hint">
                                  {t(isDisabled(item) && item.disabledHintKey ? item.disabledHintKey : item.hintKey!)}
                                </div>
                              </Show>
                            </div>
                            <div class="st-ctlbox">
                              <Control item={item} disabled={isDisabled(item)} />
                            </div>
                          </div>
                        )}
                      </For>
                    </div>
                  </section>
                </Show>
              )}
            </For>

            {/* 预览样张已于 2026-11-16 移除（需求方点名）：正文本就实时吃这些设置，样张属重复 */}

            {/* 破坏性动作放滚动区最末（需求 2026-11-24）：需要主动滚到底才可见，不占抬头/页脚显眼位 */}
            <div class="st-danger-zone">
              <button
                type="button"
                class="st-action danger"
                title={t("settings.panel.clearDbTitle")}
                onClick={() => void onClearDb()}
              >
                <svg class="ico ico-14" aria-hidden="true">
                  <use href="#i-co-warning" />
                </svg>
                {t("settings.panel.clearDb")}
              </button>
            </div>
          </div>

          <div class="st-body" id="st-translate-body" hidden={!isTranslation()}>
            <TranslationSettings />
          </div>

          <footer class="st-foot">
            <button
              type="button"
              class="st-action"
              title={isTranslation() ? t("settings.translation.resetTitle") : t("settings.panel.resetTitle")}
              onClick={() => {
                if (isTranslation()) {
                  translationPanel.reset?.();
                  s.toast(t("settings.translation.resetDone"));
                  return;
                }
                s.saveSettings(resetPatch());
                s.toast(t("settings.panel.defaultsRestored"));
              }}
            >
              {t("settings.panel.reset")}
            </button>
            <span class="st-spacer" />
            <span class="st-foot-hint">
              {isTranslation()
                ? t("settings.translation.footerHint")
                : t("settings.panel.footer", { count: ITEMS.length })}
            </span>
          </footer>
        </div>
      </div>
    </aside>
  );
}
