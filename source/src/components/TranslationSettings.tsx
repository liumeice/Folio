/* 设置 > 翻译（方案 v0.3 §7.2/§7.3；界面严格对齐原型 2.2）。
 * 草稿态：打开时从后端载入，确定时一次性提交 settings + providers + 变更的密钥；
 * 取消/遮罩/Esc 丢弃草稿并重载。 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { DEFAULT_SETTINGS } from "../lib/defaults";
import { type MessageKey, t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { translationApi } from "../lib/translation/api";
import { LANG_TAGS, langLabel, langNative } from "../lib/translation/langs";
import { translationPanel } from "../lib/translation/panelBridge";
import type {
  ApiStyle,
  EngineConfig,
  LlmCaps,
  LlmConfig,
  OllamaConfig,
  ProviderProfile,
  ProviderStatus,
  SecretChange,
  TranslationSettings as TranslationDefaults,
} from "../lib/translation/types";
import {
  ENGINE_GROUPS,
  ENGINES,
  engineById,
  VENDOR_GROUPS,
  VENDOR_LABEL_KEYS,
  VENDORS,
  vendorById,
} from "../lib/translation/vendors";
import * as ui from "../lib/ui";

function clone<T>(v: T): T {
  return structuredClone(v);
}

function headersToText(h: Record<string, string>): string {
  return Object.entries(h)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function textToHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

/** 下拉菜单挂 body 的 fixed 定位：水平夹取，垂直放不下时向上翻转。 */
function placeFixedMenu(
  anchor: HTMLElement | undefined,
  menu: HTMLElement | undefined,
  minWidth: number,
  set: (pos: { left: number; top: number; width: number }) => void,
) {
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  const pad = 8;
  const width = Math.max(r.width, minWidth);
  // 先按目标宽度排版再量高度，避免初始 width:0 把菜单撑成超高、导致翻转判断错误。
  if (menu) menu.style.width = `${width}px`;
  const mh = menu?.offsetHeight ?? 0;
  const left = Math.min(Math.max(pad, r.left), Math.max(pad, window.innerWidth - width - pad));
  let top = r.bottom + 2;
  if (mh && top + mh > window.innerHeight - pad) top = Math.max(pad, r.top - mh - 2);
  set({ left, top, width });
}

function baseCaps(apiStyle: ApiStyle, jsonMode: LlmCaps["jsonMode"]): LlmCaps {
  return {
    apiStyle,
    jsonMode,
    supportsTemperature: true,
    supportsStream: true,
    hasModelsEndpoint: true,
    reasoningDeltaKey: null,
    chatPathTemplate: null,
    authHeader: null,
  };
}

function seedLlm(vendorId: string, apiStyle?: ApiStyle, label?: string): ProviderProfile {
  const preset = vendorById(vendorId) ?? VENDORS[0];
  const style = apiStyle ?? preset.apiStyle;
  const nativeAnthropic = style === "anthropic_messages" && preset.protocolSwitch === "anthropic";
  const nativeGemini = style === "gemini_generate" && preset.protocolSwitch === "gemini";
  const model = preset.models[0] ?? "";
  const caps = baseCaps(style, nativeAnthropic || nativeGemini ? "json_schema_strict" : preset.jsonMode);
  if (preset.id === "gemini" && !nativeGemini) {
    caps.reasoningDeltaKey = "reasoning_content";
  }
  if (preset.id === "azure") {
    caps.hasModelsEndpoint = false;
    caps.chatPathTemplate = "{base}/openai/deployments/{model}/chat/completions?api-version={apiVersion}";
    caps.authHeader = "api-key";
  }
  const config: LlmConfig = {
    vendor: preset.id,
    apiStyle: style,
    baseUrl: preset.baseUrl,
    model,
    temperature: 0.2,
    maxTokens: 4096,
    timeoutSecs: 600,
    firstByteSecs: 60,
    extraHeaders: {},
    caps,
    privacyAck: null,
    apiVersion: preset.apiVersion ?? null,
  };
  return {
    id: `llm:${preset.id}`,
    profileKey: `llm:${preset.id}`,
    kind: "llm",
    name: `${label ?? preset.name}${model ? ` · ${model}` : ""}`,
    enabled: true,
    hasSecret: false,
    config,
  };
}

function seedEngine(engineId: string): ProviderProfile {
  const preset = engineById(engineId) ?? ENGINES[0];
  const config: EngineConfig = {
    engine: preset.id,
    endpoint: preset.endpoint,
    appId: null,
    region: null,
    formality: null,
    glossaryId: null,
    jsonPath: preset.id === "custom" ? "translations" : null,
    extraHeaders: {},
    timeoutSecs: 600,
    firstByteSecs: 60,
    batch: null,
  };
  return {
    id: `engine:${preset.id}`,
    profileKey: `engine:${preset.id}`,
    kind: "engine",
    name: preset.name,
    enabled: true,
    hasSecret: false,
    config,
  };
}

function seedOllama(): ProviderProfile {
  const config: OllamaConfig = {
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen3:8b",
    numCtx: 8192,
    numPredict: 4096,
    temperature: 0.2,
    keepAlive: "10m",
    timeoutSecs: 180,
    firstByteSecs: 120,
  };
  return {
    id: "ollama",
    profileKey: "ollama",
    kind: "ollama",
    name: "Ollama",
    enabled: true,
    hasSecret: false,
    config,
  };
}

export default function TranslationSettings() {
  const s = useStore();
  const [draft, setDraft] = createSignal<TranslationDefaults>(clone(s.settings().translation));
  const [providers, setProviders] = createSignal<ProviderProfile[]>([]);
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);
  const [kind, setKind] = createSignal<"llm" | "engine" | "ollama">("llm");
  const [secretInput, setSecretInput] = createSignal("");
  const [secretEditing, setSecretEditing] = createSignal(false);
  const [showSecret, setShowSecret] = createSignal(false);
  const [vendorOpen, setVendorOpen] = createSignal(false);
  const [vendorPos, setVendorPos] = createSignal({ left: 0, top: 0, width: 0 });
  const [engineOpen, setEngineOpen] = createSignal(false);
  const [enginePos, setEnginePos] = createSignal({ left: 0, top: 0, width: 0 });
  const [savedKeys, setSavedKeys] = createSignal<Set<string>>(new Set());
  const [models, setModels] = createSignal<string[]>([]);
  const [status, setStatus] = createSignal<ProviderStatus | null>(null);
  const [testError, setTestError] = createSignal<string | null>(null);
  const [testing, setTesting] = createSignal(false);
  const [fetching, setFetching] = createSignal(false);
  const [fetchState, setFetchState] = createSignal<"ok" | "bad" | null>(null);
  const [fetchError, setFetchError] = createSignal<string | null>(null);
  const [glossaryStat, setGlossaryStat] = createSignal("");
  let pendingSecrets = new Map<string, string>();
  let committed = false;
  let vendorWrap: HTMLDivElement | undefined;
  let vendorMenu: HTMLDivElement | undefined;
  let engineWrap: HTMLDivElement | undefined;
  let engineMenu: HTMLDivElement | undefined;

  const current = createMemo(() => providers().find((p) => p.profileKey === selectedKey()));
  const llm = createMemo(() => (current()?.kind === "llm" ? (current()!.config as LlmConfig) : null));
  const engine = createMemo(() => (current()?.kind === "engine" ? (current()!.config as EngineConfig) : null));
  const ollama = createMemo(() => (current()?.kind === "ollama" ? (current()!.config as OllamaConfig) : null));
  const vendor = createMemo(() => vendorById(llm()?.vendor ?? ""));
  const enginePreset = createMemo(() => engineById(engine()?.engine ?? ""));
  function vendorLabel(v: { id: string; name: string } | undefined): string {
    if (!v) return "";
    const key = VENDOR_LABEL_KEYS[v.id];
    return key ? t(key as MessageKey) : v.name;
  }
  const secretDisplay = createMemo(() => {
    const p = current();
    if (secretEditing() || !p?.hasSecret) return secretInput();
    return p.secretMask ?? "••••••••••••";
  });
  function vendorTested(vendorId: string): boolean {
    const key = `llm:${vendorId}`;
    if (!savedKeys().has(key)) return false;
    const p = providers().find((x) => x.profileKey === key);
    return p?.kind === "llm" && !!(p.config as LlmConfig).lastTestOk;
  }
  function engineTested(engineId: string): boolean {
    const key = `engine:${engineId}`;
    if (!savedKeys().has(key)) return false;
    const p = providers().find((x) => x.profileKey === key);
    return p?.kind === "engine" && !!(p.config as EngineConfig).lastTestOk;
  }

  // 两个下拉都挂 body 用 fixed 定位，绕开设置卡片和滚动容器的 overflow 裁剪。
  function placeVendorMenu() {
    placeFixedMenu(vendorWrap, vendorMenu, 220, setVendorPos);
  }
  function placeEngineMenu() {
    placeFixedMenu(engineWrap, engineMenu, 220, setEnginePos);
  }

  function patchDraft(patch: Partial<TranslationDefaults>) {
    setDraft((d) => ({ ...d, ...patch }));
  }

  // 「同原文件」命名只在另存到其它文件夹时成立；默认保存位置仍是同目录时回落到语言标签。
  createEffect(() => {
    if (draft().suffixStyle === "none" && draft().outputMode === "same_dir") {
      patchDraft({ suffixStyle: "tag" });
    }
  });

  function putProfile(profile: ProviderProfile) {
    setProviders((list) => {
      const i = list.findIndex((p) => p.profileKey === profile.profileKey);
      if (i < 0) return [...list, profile];
      const next = list.slice();
      next[i] = profile;
      return next;
    });
  }

  function invalidateTest() {
    setStatus(null);
    setTestError(null);
  }

  function resetFetchState() {
    setFetchState(null);
    setFetchError(null);
  }

  function updateLlm(patch: Partial<LlmConfig>) {
    const p = current();
    if (!p) return;
    invalidateTest();
    if (patch.baseUrl !== undefined || patch.apiStyle !== undefined) resetFetchState();
    const next = { ...(p.config as LlmConfig), ...patch };
    putProfile({
      ...p,
      name: `${vendorLabel(vendorById(next.vendor)) || next.vendor}${next.model ? ` · ${next.model}` : ""}`,
      config: next,
    });
  }

  function updateEngine(patch: Partial<EngineConfig>) {
    const p = current();
    if (!p) return;
    invalidateTest();
    putProfile({ ...p, config: { ...(p.config as EngineConfig), ...patch } });
  }

  function updateOllama(patch: Partial<OllamaConfig>) {
    const p = current();
    if (!p) return;
    invalidateTest();
    if (patch.baseUrl !== undefined) resetFetchState();
    putProfile({ ...p, config: { ...(p.config as OllamaConfig), ...patch } });
  }

  function selectProfile(key: string) {
    setSelectedKey(key);
    setSecretInput("");
    setSecretEditing(false);
    setShowSecret(false);
    setVendorOpen(false);
    setEngineOpen(false);
    setModels([]);
    resetFetchState();
    setStatus(null);
    setTestError(null);
    const p = providers().find((x) => x.profileKey === key);
    if (p) {
      setKind(p.kind);
      patchDraft({ defaultProviderId: key });
    }
  }

  function chooseKind(k: "llm" | "engine" | "ollama") {
    setKind(k);
    const found = providers().find((p) => p.kind === k);
    if (found) {
      selectProfile(found.profileKey);
      return;
    }
    if (k === "ollama") {
      const p = seedOllama();
      putProfile(p);
      selectProfile(p.profileKey);
    } else if (k === "llm") {
      const p = seedLlm(VENDORS[0].id, undefined, vendorLabel(VENDORS[0]));
      putProfile(p);
      selectProfile(p.profileKey);
    } else {
      const p = seedEngine(ENGINES[0].id);
      putProfile(p);
      selectProfile(p.profileKey);
    }
  }

  function chooseVendor(vendorId: string) {
    const key = `llm:${vendorId}`;
    const found = providers().find((p) => p.profileKey === key);
    if (found) {
      selectProfile(key);
    } else {
      const p = seedLlm(vendorId, undefined, vendorLabel(vendorById(vendorId)));
      putProfile(p);
      selectProfile(key);
    }
    setModels([]);
  }

  function chooseEngine(engineId: string) {
    const key = `engine:${engineId}`;
    const found = providers().find((p) => p.profileKey === key);
    if (found) {
      selectProfile(key);
    } else {
      const p = seedEngine(engineId);
      putProfile(p);
      selectProfile(key);
    }
  }

  function switchProtocol(style: ApiStyle) {
    const cfg = llm();
    const v = vendor();
    if (!cfg || !v) return;
    const caps = { ...cfg.caps, apiStyle: style };
    let baseUrl = cfg.baseUrl;
    if (v.protocolSwitch === "anthropic") {
      baseUrl = style === "anthropic_messages" ? "https://api.anthropic.com" : "https://api.anthropic.com/v1";
      caps.jsonMode = "json_schema_strict";
      caps.supportsTemperature = style !== "openai_chat";
    }
    if (v.protocolSwitch === "gemini") {
      baseUrl =
        style === "gemini_generate"
          ? "https://generativelanguage.googleapis.com/v1beta"
          : "https://generativelanguage.googleapis.com/v1beta/openai";
      caps.jsonMode = style === "gemini_generate" ? "json_schema_strict" : "json_object";
      caps.reasoningDeltaKey = style === "openai_chat" ? "reasoning_content" : null;
    }
    updateLlm({ apiStyle: style, baseUrl, caps });
  }

  async function openConsole(url: string) {
    if (s.isTauri) {
      try {
        const { openUrl } = await import("@tauri-apps/plugin-opener");
        await openUrl(url);
      } catch {
        s.toast(t("about.openLinkFailed"));
      }
    } else {
      window.open(url, "_blank", "noopener");
    }
  }

  function errMessage(e: unknown): string {
    const code = (e as { code?: string } | null)?.code;
    if (code) {
      const k = `translation.error.${code}` as MessageKey;
      const v = t(k);
      if (v !== k) return v;
    }
    return ui.fmtErr(e);
  }

  async function reload() {
    try {
      const cfg = await translationApi.getConfig();
      setDraft(clone(cfg.settings.translation));
      setProviders(cfg.providers);
      setSavedKeys(new Set(cfg.providers.map((p) => p.profileKey)));
      pendingSecrets = new Map();
      committed = false;
      const preferred =
        cfg.providers.find((p) => p.profileKey === cfg.settings.translation.defaultProviderId) ?? cfg.providers[0];
      if (preferred) {
        setSelectedKey(preferred.profileKey);
        setKind(preferred.kind);
      } else {
        const p = seedLlm(VENDORS[0].id, undefined, vendorLabel(VENDORS[0]));
        setProviders([p]);
        setSelectedKey(p.profileKey);
        setKind("llm");
      }
      setSecretInput("");
      setSecretEditing(false);
      setVendorOpen(false);
      setEngineOpen(false);
      setModels([]);
      resetFetchState();
      setStatus(null);
      setTestError(null);
      setGlossaryStat("");
    } catch (e) {
      s.toast(t("settings.translation.loadFailed") + ui.fmtErr(e));
    }
  }

  async function commit(): Promise<boolean> {
    try {
      const secrets: SecretChange[] = [];
      for (const [key, value] of pendingSecrets) {
        secrets.push({ profileId: key, action: "set", value });
      }
      const base = s.settings();
      const next = {
        ...base,
        translation: { ...draft(), defaultProviderId: selectedKey() ?? draft().defaultProviderId },
      };
      const cfg = await translationApi.saveConfig(next, providers(), secrets);
      s.saveSettings({ translation: cfg.settings.translation });
      setDraft(clone(cfg.settings.translation));
      setProviders(cfg.providers);
      setSavedKeys(new Set(cfg.providers.map((p) => p.profileKey)));
      setSecretEditing(false);
      setVendorOpen(false);
      setEngineOpen(false);
      pendingSecrets = new Map();
      committed = true;
      s.toast(t("settings.translation.saved"));
      return true;
    } catch (e) {
      s.toast(t("settings.translation.saveFailed", { reason: errMessage(e) }));
      return false;
    }
  }

  function close() {
    if (committed) {
      committed = false;
      return;
    }
    void reload();
  }

  function resetDraft() {
    setDraft(clone(DEFAULT_SETTINGS.translation));
    resetFetchState();
    setStatus(null);
    setTestError(null);
    setGlossaryStat("");
    setSecretEditing(false);
    setVendorOpen(false);
    setEngineOpen(false);
  }

  onMount(() => {
    translationPanel.reload = () => void reload();
    translationPanel.commit = commit;
    translationPanel.close = close;
    translationPanel.reset = resetDraft;
    void reload();
  });

  onMount(() => {
    const onDocDown = (e: MouseEvent) => {
      const tgt = e.target as Node;
      if (vendorOpen() && vendorWrap && !vendorWrap.contains(tgt) && !vendorMenu?.contains(tgt)) setVendorOpen(false);
      if (engineOpen() && engineWrap && !engineWrap.contains(tgt) && !engineMenu?.contains(tgt)) setEngineOpen(false);
    };
    const onScroll = (e: Event) => {
      const tgt = e.target as Node | null;
      // 菜单自身滚动不算；设置页一旦滚动就收起，避免菜单与锚点脱节。
      if (vendorOpen() && !(tgt && vendorMenu?.contains(tgt))) setVendorOpen(false);
      if (engineOpen() && !(tgt && engineMenu?.contains(tgt))) setEngineOpen(false);
    };
    const onResize = () => {
      if (vendorOpen()) setVendorOpen(false);
      if (engineOpen()) setEngineOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    onCleanup(() => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    });
  });

  function markTested(key: string, ok: boolean) {
    setProviders((list) =>
      list.map((x) => {
        if (x.profileKey !== key) return x;
        if (x.kind === "llm") return { ...x, config: { ...(x.config as LlmConfig), lastTestOk: ok } };
        if (x.kind === "engine") return { ...x, config: { ...(x.config as EngineConfig), lastTestOk: ok } };
        return x;
      }),
    );
  }

  /** 测试通过即保存：只把被测试的这一家合并进已持久化配置，不提交其他草稿。 */
  async function persistTested(profile: ProviderProfile, secret: string) {
    const base = await translationApi.getConfig();
    const tested: ProviderProfile =
      profile.kind === "llm"
        ? { ...profile, config: { ...(profile.config as LlmConfig), lastTestOk: true } }
        : profile.kind === "engine"
          ? { ...profile, config: { ...(profile.config as EngineConfig), lastTestOk: true } }
          : profile;
    const merged = base.providers.some((x) => x.profileKey === tested.profileKey)
      ? base.providers.map((x) => (x.profileKey === tested.profileKey ? tested : x))
      : [...base.providers, tested];
    const secrets: SecretChange[] = secret.trim()
      ? [{ profileId: tested.profileKey, action: "set", value: secret }]
      : [];
    const saved = await translationApi.saveConfig(base.settings, merged, secrets);
    setProviders(saved.providers);
    setSavedKeys(new Set(saved.providers.map((x) => x.profileKey)));
    if (secret.trim()) {
      pendingSecrets.delete(tested.profileKey);
      setSecretInput("");
      setSecretEditing(false);
    }
  }

  async function testConnection() {
    const p = current();
    if (!p) return;
    const secret = secretInput();
    setTesting(true);
    setTestError(null);
    setStatus(null);
    try {
      const st = await translationApi.testProvider(p, secret || undefined);
      setStatus(st);
      markTested(p.profileKey, st.ok);
      if (st.ok && p.kind !== "ollama") {
        try {
          await persistTested(p, secret);
        } catch (e) {
          s.toast(t("settings.translation.saveFailed", { reason: errMessage(e) }));
        }
      }
    } catch (e) {
      setTestError(errMessage(e));
      markTested(p.profileKey, false);
    } finally {
      setTesting(false);
    }
  }

  async function fetchModels() {
    const p = current();
    if (!p) return;
    const key = p.profileKey;
    setFetching(true);
    resetFetchState();
    try {
      const list = await translationApi.listModels(p, secretInput() || undefined);
      if (selectedKey() !== key) return;
      setModels(list.map((m) => m.id));
      setFetchState("ok");
    } catch (e) {
      if (selectedKey() !== key) return;
      setFetchState("bad");
      setFetchError(errMessage(e));
    } finally {
      setFetching(false);
    }
  }

  async function importGlossary() {
    try {
      const r = await translationApi.glossaryImport(draft().glossaryText);
      if (!r) return;
      patchDraft({ glossaryText: r.text });
      setGlossaryStat(
        `${t("settings.translation.glossaryImported", { imported: r.imported, updated: r.updated })}${
          r.invalid ? ` · ${t("settings.translation.glossaryInvalid", { invalid: r.invalid })}` : ""
        }`,
      );
    } catch (e) {
      s.toast(errMessage(e));
    }
  }

  async function exportGlossary() {
    try {
      const path = await translationApi.glossaryExport(draft().glossaryText, "csv");
      if (path) s.toast(path);
    } catch (e) {
      s.toast(errMessage(e));
    }
  }

  const capsText = createMemo(() => {
    const c = llm();
    if (!c) return "";
    const v = vendor();
    if (v?.protocolSwitch === "anthropic") {
      return c.apiStyle === "anthropic_messages"
        ? t("settings.translation.caps.anthropicNative")
        : t("settings.translation.caps.anthropicCompat");
    }
    if (v?.protocolSwitch === "gemini") {
      return c.apiStyle === "gemini_generate"
        ? t("settings.translation.caps.geminiNative")
        : t("settings.translation.caps.geminiCompat");
    }
    // 通用 OpenAI 兼容供应商不再显示接口地址提示；地址本身已在“接口地址”输入框里。
    return "";
  });

  const modelChoices = createMemo(() => {
    const list = new Set<string>();
    const cur = llm()?.model;
    if (cur) list.add(cur);
    for (const m of vendor()?.models ?? []) list.add(m);
    for (const m of models()) list.add(m);
    return [...list];
  });

  const previewName = createMemo(() => {
    if (draft().suffixStyle === "none") return { stem: "guide", label: "", ext: "md" };
    const label = draft().suffixStyle === "name" ? langNative(draft().targetLang) : draft().targetLang;
    return {
      stem: "guide",
      label,
      ext: "md",
    };
  });

  const statusClass = createMemo(() => {
    if (testing()) return "testing";
    if (testError()) return "bad";
    return status()?.ok ? "ok" : "";
  });
  const statusText = createMemo(() => {
    if (testing()) return t("settings.translation.testing");
    if (testError()) return t("settings.translation.status.failed");
    if (status()?.ok) return t("settings.translation.status.connected");
    return t("settings.translation.status.untested");
  });
  const testMessage = createMemo(() => {
    if (testing()) return { kind: "testing", text: t("settings.translation.testing") };
    if (testError()) return { kind: "bad", text: t("settings.translation.testFailed", { reason: testError()! }) };
    if (status()?.ok) {
      return {
        kind: "ok",
        text: t("settings.translation.testOk", { latency: status()!.latencyMs }),
      };
    }
    return null;
  });

  function secretRow() {
    return (
      <div class="tp-in-row">
        <input
          class="tp-in"
          type={showSecret() || (current()?.hasSecret && !secretEditing()) ? "text" : "password"}
          value={secretDisplay()}
          placeholder={
            current()?.hasSecret ? t("settings.translation.apiKeySaved") : t("settings.translation.pasteKey")
          }
          onFocus={() => {
            if (current()?.hasSecret && !secretEditing()) {
              setSecretEditing(true);
              setSecretInput("");
            }
          }}
          onBlur={() => {
            if (!secretInput()) setSecretEditing(false);
          }}
          onInput={(e) => {
            const v = e.currentTarget.value;
            invalidateTest();
            resetFetchState();
            setSecretInput(v);
            const key = selectedKey();
            if (key) {
              if (v) pendingSecrets.set(key, v);
              else pendingSecrets.delete(key);
            }
          }}
        />
        <button
          type="button"
          class="iconbtn"
          title={showSecret() ? t("settings.translation.hideKey") : t("settings.translation.showKey")}
          onClick={() => {
            if (current()?.hasSecret && !secretEditing()) {
              setSecretEditing(true);
              setSecretInput("");
            }
            setShowSecret((v) => !v);
          }}
        >
          <svg class="ico ico-14">
            <use href={showSecret() ? "#i-eye-off" : "#i-eye"} />
          </svg>
        </button>
      </div>
    );
  }

  function testButton() {
    const msg = testMessage();
    return (
      <div class="tp-test-wrap">
        <button type="button" class="btn" onClick={() => void testConnection()}>
          <svg class="ico ico-14">
            <use href="#i-check-circle" />
          </svg>
          {t("settings.translation.test")}
        </button>
        {/* 结果显示在按钮右侧；空态不占宽，出现结果时不会改变操作区高度。 */}
        <span class={"tp-test-result " + (msg?.kind ?? "")} aria-live="polite" title={msg?.text ?? ""}>
          {msg?.text ?? ""}
        </span>
      </div>
    );
  }

  function fetchMark() {
    return (
      <Show when={fetchState()}>
        {(state) => (
          <span
            class={"tp-fetch-mark " + state()}
            role="img"
            title={
              state() === "ok"
                ? t("settings.translation.fetchOk")
                : (fetchError() ?? t("settings.translation.fetchFailed"))
            }
            aria-label={
              state() === "ok"
                ? t("settings.translation.fetchOk")
                : (fetchError() ?? t("settings.translation.fetchFailed"))
            }
          >
            <svg class="ico ico-12">
              <use href={state() === "ok" ? "#i-check" : "#i-x"} />
            </svg>
          </span>
        )}
      </Show>
    );
  }

  function fetchModelsAction() {
    return (
      <span class="tp-file-actions tp-fetch-row">
        <button type="button" disabled={fetching()} onClick={() => void fetchModels()}>
          <svg class="ico" classList={{ spin: fetching() }}>
            <use href="#i-refresh" />
          </svg>
          {fetching() ? t("settings.translation.fetching") : t("settings.translation.fetchModels")}
        </button>
        {fetchMark()}
      </span>
    );
  }

  function llmForm() {
    const p = llm();
    if (!p) return null;
    const v = vendor();
    return (
      <div class="tp-form2">
        <div class="pf-main">
          <div class="tp-col-title">{t("settings.translation.col.auth")}</div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.vendor")}</span>
              <Show when={v?.consoleUrl} fallback={<span class="hint">{t("settings.translation.vendorHint")}</span>}>
                <button
                  type="button"
                  class="tp-console-link"
                  title={v!.consoleUrl}
                  onClick={() => void openConsole(v!.consoleUrl!)}
                >
                  {t("settings.translation.officialLink")}
                </button>
              </Show>
            </div>
            <div class="tp-vendor" ref={vendorWrap}>
              <button
                type="button"
                class="tp-sel tp-vendor-btn"
                id="llmVendor"
                aria-haspopup="listbox"
                aria-expanded={vendorOpen()}
                onClick={() => setVendorOpen((v) => !v)}
              >
                <span>{vendorLabel(v) || p.vendor}</span>
                <svg class="ico ico-12 tp-vendor-chev">
                  <use href="#i-chev-d" />
                </svg>
              </button>
              <Show when={vendorOpen()}>
                <Portal mount={document.body}>
                  <div
                    ref={(el) => {
                      vendorMenu = el;
                      placeVendorMenu();
                    }}
                    class="tp-vendor-menu tp-menu-portal"
                    role="listbox"
                    style={{
                      left: `${vendorPos().left}px`,
                      top: `${vendorPos().top}px`,
                      width: `${vendorPos().width}px`,
                    }}
                  >
                    <For each={VENDOR_GROUPS}>
                      {([group, ids]) => (
                        <div class="tp-vendor-group">
                          <div class="tp-vendor-group-label">
                            {t(`settings.translation.vendorGroup.${group}` as MessageKey)}
                          </div>
                          <For each={VENDORS.filter((x) => (ids as readonly string[]).includes(x.id))}>
                            {(x) => (
                              <button
                                type="button"
                                class="tp-vendor-item"
                                classList={{ on: p.vendor === x.id }}
                                role="option"
                                aria-selected={p.vendor === x.id}
                                onClick={() => {
                                  chooseVendor(x.id);
                                  setVendorOpen(false);
                                }}
                              >
                                <span>{vendorLabel(x)}</span>
                                <Show when={vendorTested(x.id)}>
                                  <svg class="ico ico-12 tp-vendor-check">
                                    <use href="#i-check" />
                                  </svg>
                                </Show>
                              </button>
                            )}
                          </For>
                        </div>
                      )}
                    </For>
                  </div>
                </Portal>
              </Show>
            </div>
          </div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.baseUrl")}</span>
              <span class="hint">
                {v?.protocolSwitch
                  ? p.apiStyle === "openai_chat"
                    ? t("settings.translation.protocol.compat")
                    : t("settings.translation.protocol.native")
                  : t("settings.translation.protocol.compat")}
              </span>
            </div>
            <input
              class="tp-in"
              value={p.baseUrl}
              placeholder={v?.baseUrl || "https://api.example.com/v1"}
              onInput={(e) => updateLlm({ baseUrl: e.currentTarget.value })}
            />
            <div class="tp-help">
              <Show when={v?.baseUrl} fallback={t("settings.translation.noDefaultUrl")}>
                {t("settings.translation.baseUrlDefault", { url: v!.baseUrl })}
                {" · "}
                <button type="button" class="linkbtn" onClick={() => updateLlm({ baseUrl: v!.baseUrl })}>
                  {t("settings.translation.restoreDefault")}
                </button>
              </Show>
            </div>
          </div>
          <Show when={v?.protocolSwitch}>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.protocol")}</span>
              </div>
              <div class="tp-protos">
                <Show when={v?.protocolSwitch === "anthropic"}>
                  <button
                    type="button"
                    class="proto"
                    aria-pressed={p.apiStyle === "anthropic_messages"}
                    onClick={() => switchProtocol("anthropic_messages")}
                  >
                    <i />
                    {t("settings.translation.protocol.native")} · /v1/messages
                  </button>
                  <button
                    type="button"
                    class="proto"
                    aria-pressed={p.apiStyle === "openai_chat"}
                    onClick={() => switchProtocol("openai_chat")}
                  >
                    <i />
                    {t("settings.translation.protocol.compatExperimental")}
                  </button>
                </Show>
                <Show when={v?.protocolSwitch === "gemini"}>
                  <button
                    type="button"
                    class="proto"
                    aria-pressed={p.apiStyle === "openai_chat"}
                    onClick={() => switchProtocol("openai_chat")}
                  >
                    <i />
                    {t("settings.translation.protocol.compat")} · v1beta/openai
                  </button>
                  <button
                    type="button"
                    class="proto"
                    aria-pressed={p.apiStyle === "gemini_generate"}
                    onClick={() => switchProtocol("gemini_generate")}
                  >
                    <i />
                    {t("settings.translation.protocol.native")} · generateContent
                  </button>
                </Show>
              </div>
            </div>
          </Show>
          <Show when={capsText()}>
            <div class="tp-caps">
              <b>{t("settings.translation.capsLabel")}</b>
              {capsText()}
            </div>
          </Show>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.apiKey")}</span>
              <span class="hint">
                {current()?.hasSecret
                  ? t("settings.translation.apiKeySaved")
                  : v?.needsKey
                    ? t("settings.translation.keyStored")
                    : t("settings.translation.keyOptional")}
              </span>
            </div>
            {secretRow()}
          </div>
          <div class="tp-side-note">{t("settings.translation.keyNote")}</div>
        </div>
        <div class="pf-side">
          <div class="tp-col-title">{t("settings.translation.col.params")}</div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">
                {v?.deploymentName ? t("settings.translation.deployment") : t("settings.translation.model")}
              </span>
              <Show when={!v?.deploymentName}>{fetchModelsAction()}</Show>
              <span class="hint">
                {v?.deploymentName || v?.id === "custom" ? t("settings.translation.manual") : ""}
              </span>
            </div>
            <Show
              when={!v?.deploymentName && v?.id !== "custom" && modelChoices().length > 0}
              fallback={
                <input
                  class="tp-in"
                  value={p.model}
                  placeholder={t("settings.translation.modelPlaceholder")}
                  onInput={(e) => updateLlm({ model: e.currentTarget.value })}
                />
              }
            >
              <select class="tp-sel" value={p.model} onChange={(e) => updateLlm({ model: e.currentTarget.value })}>
                <For each={modelChoices()}>{(m) => <option value={m}>{m}</option>}</For>
              </select>
            </Show>
          </div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.temperature")}</span>
              <span class="hint">
                {!p.caps.supportsTemperature ? t("settings.translation.temperatureOmitted") : ""}
              </span>
            </div>
            <input
              class="tp-in"
              type="number"
              min="0"
              max="2"
              step="0.1"
              value={p.temperature}
              onInput={(e) => updateLlm({ temperature: Number(e.currentTarget.value) })}
            />
          </div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.maxTokens")}</span>
            </div>
            <input
              class="tp-in"
              type="number"
              min="512"
              max="32768"
              step="256"
              value={p.maxTokens}
              onInput={(e) => updateLlm({ maxTokens: Math.round(Number(e.currentTarget.value)) })}
            />
          </div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.timeout")}</span>
            </div>
            <input
              class="tp-in"
              type="number"
              min="10"
              max="600"
              step="10"
              value={p.timeoutSecs}
              onInput={(e) => updateLlm({ timeoutSecs: Math.round(Number(e.currentTarget.value)) })}
            />
          </div>
          <div class="tp-side-note">{t("settings.translation.paramNote")}</div>
        </div>
        <div class="tp-actions">
          {testButton()}
          <span class="sp" />
          <span class="tp-action-note">
            {v?.jsonMode === "prompt_only" ? t("settings.translation.llmNote") : t("settings.translation.llmNote")}
          </span>
        </div>
      </div>
    );
  }

  function engineForm() {
    const p = engine();
    if (!p) return null;
    const preset = enginePreset();
    return (
      <div class="tp-form2 one-col">
        <div class="pf-main">
          <div class="tp-col-title">{t("settings.translation.engineCol")}</div>
          <div class="tp-row2">
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.engine")}</span>
                <Show when={preset?.consoleUrl}>
                  <button
                    type="button"
                    class="tp-console-link"
                    title={preset!.consoleUrl}
                    onClick={() => void openConsole(preset!.consoleUrl!)}
                  >
                    {t("settings.translation.officialLink")}
                  </button>
                </Show>
              </div>
              <div class="tp-vendor" ref={engineWrap}>
                <button
                  type="button"
                  class="tp-sel tp-vendor-btn"
                  aria-haspopup="listbox"
                  aria-expanded={engineOpen()}
                  onClick={() => setEngineOpen((v) => !v)}
                >
                  <span>{preset?.labelKey ? t(preset.labelKey as MessageKey) : (preset?.name ?? p.engine)}</span>
                  <svg class="ico ico-12 tp-vendor-chev">
                    <use href="#i-chev-d" />
                  </svg>
                </button>
                <Show when={engineOpen()}>
                  <Portal mount={document.body}>
                    <div
                      ref={(el) => {
                        engineMenu = el;
                        placeEngineMenu();
                      }}
                      class="tp-vendor-menu tp-menu-portal"
                      role="listbox"
                      style={{
                        left: `${enginePos().left}px`,
                        top: `${enginePos().top}px`,
                        width: `${enginePos().width}px`,
                      }}
                    >
                      <For each={ENGINE_GROUPS}>
                        {([group, ids]) => (
                          <div class="tp-vendor-group">
                            <div class="tp-vendor-group-label">
                              {t(`settings.translation.engineGroup.${group}` as MessageKey)}
                            </div>
                            <For each={ENGINES.filter((x) => (ids as readonly string[]).includes(x.id))}>
                              {(x) => (
                                <button
                                  type="button"
                                  class="tp-vendor-item"
                                  classList={{ on: p.engine === x.id }}
                                  role="option"
                                  aria-selected={p.engine === x.id}
                                  onClick={() => {
                                    chooseEngine(x.id);
                                    setEngineOpen(false);
                                  }}
                                >
                                  <span>{x.labelKey ? t(x.labelKey as MessageKey) : x.name}</span>
                                  <Show when={engineTested(x.id)}>
                                    <svg class="ico ico-12 tp-vendor-check">
                                      <use href="#i-check" />
                                    </svg>
                                  </Show>
                                </button>
                              )}
                            </For>
                          </div>
                        )}
                      </For>
                    </div>
                  </Portal>
                </Show>
              </div>
            </div>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.endpoint")}</span>
              </div>
              <input
                class="tp-in"
                value={p.endpoint}
                onInput={(e) => updateEngine({ endpoint: e.currentTarget.value })}
              />
            </div>
          </div>
          <Show when={p.engine === "deepl"}>
            <div class="tp-row2">
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">{t("settings.translation.formality")}</span>
                </div>
                <select
                  class="tp-sel"
                  value={p.formality ?? "default"}
                  onChange={(e) => updateEngine({ formality: e.currentTarget.value })}
                >
                  <option value="default">{t("settings.translation.engine.default")}</option>
                  <option value="prefer_more">{t("settings.translation.engine.moreFormal")}</option>
                  <option value="prefer_less">{t("settings.translation.engine.lessFormal")}</option>
                </select>
              </div>
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">{t("settings.translation.glossaryId")}</span>
                </div>
                <input
                  class="tp-in"
                  value={p.glossaryId ?? ""}
                  placeholder={t("settings.translation.optional")}
                  onInput={(e) => updateEngine({ glossaryId: e.currentTarget.value })}
                />
              </div>
            </div>
          </Show>
          <Show when={p.engine === "microsoft"}>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.region")}</span>
                <span class="hint">{t("settings.translation.engine.regionHint")}</span>
              </div>
              <input
                class="tp-in"
                value={p.region ?? ""}
                onInput={(e) => updateEngine({ region: e.currentTarget.value })}
              />
            </div>
          </Show>
          <Show when={p.engine === "baidu" || p.engine === "youdao"}>
            <div class="tp-row2">
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">
                    {p.engine === "youdao" ? t("settings.translation.appKey") : t("settings.translation.appId")}
                  </span>
                </div>
                <input
                  class="tp-in"
                  value={p.appId ?? ""}
                  onInput={(e) => updateEngine({ appId: e.currentTarget.value })}
                />
              </div>
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">
                    {p.engine === "youdao" ? t("settings.translation.appSecret") : t("settings.translation.secret")}
                  </span>
                </div>
                {secretRow()}
              </div>
            </div>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.engine.batch")}</span>
                <span class="hint">{t("settings.translation.engine.batchHint")}</span>
              </div>
              <button
                type="button"
                class="tp-switch"
                role="switch"
                aria-checked={p.batch === true}
                aria-label={t("settings.translation.engine.batchEnable")}
                onClick={() => updateEngine({ batch: !(p.batch === true) })}
              />
            </div>
          </Show>
          <Show when={p.engine === "custom"}>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.jsonPath")}</span>
                <span class="hint">{t("settings.translation.jsonPathPlaceholder")}</span>
              </div>
              <input
                class="tp-in"
                value={p.jsonPath ?? ""}
                placeholder={t("settings.translation.jsonPathPlaceholder")}
                onInput={(e) => updateEngine({ jsonPath: e.currentTarget.value })}
              />
            </div>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.extraHeaders")}</span>
                <span class="hint">{t("settings.translation.extraHeadersHint")}</span>
              </div>
              <textarea
                class="tp-ta"
                value={headersToText(p.extraHeaders)}
                onInput={(e) => updateEngine({ extraHeaders: textToHeaders(e.currentTarget.value) })}
              />
            </div>
          </Show>
          <Show when={p.engine !== "baidu" && p.engine !== "youdao" && p.engine !== "google_free"}>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">
                  {p.engine === "microsoft"
                    ? t("settings.translation.subscriptionKey")
                    : t("settings.translation.engineApiKey")}
                </span>
                <span class="hint">{preset?.needsSecret ? t("settings.translation.keyStored") : ""}</span>
              </div>
              {secretRow()}
            </div>
          </Show>
        </div>
        <div class="tp-actions">
          {testButton()}
          <span class="sp" />
          <span class="tp-action-note">{t("settings.translation.engineNote")}</span>
        </div>
      </div>
    );
  }

  function ollamaForm() {
    const p = ollama();
    if (!p) return null;
    const local = p.baseUrl.includes("127.0.0.1") || p.baseUrl.includes("localhost");
    return (
      <div class="tp-form2 one-col">
        <div class="pf-main">
          <div class="tp-col-title">{t("settings.translation.ollamaCol")}</div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.ollamaAddr")}</span>
              <span class="hint">
                {local ? t("settings.translation.localOnly") : t("settings.translation.localWarning")}
              </span>
            </div>
            <div class="tp-in-row">
              <input
                class="tp-in"
                value={p.baseUrl}
                placeholder="http://127.0.0.1:11434"
                onInput={(e) => updateOllama({ baseUrl: e.currentTarget.value })}
              />
              <span class={"tp-status " + (local ? "ok" : "testing")}>
                <span class="d" />
                {local ? t("settings.translation.thisMachine") : t("settings.translation.lan")}
              </span>
            </div>
            <div class="tp-help">{t("settings.translation.ollamaHelp")}</div>
          </div>
          <div class="tp-field">
            <div class="tp-lab">
              <span class="lb">{t("settings.translation.ollamaModel")}</span>
              <span class="hint">{t("settings.translation.fromTags")}</span>
            </div>
            <div class="tp-in-row">
              <select class="tp-sel" value={p.model} onChange={(e) => updateOllama({ model: e.currentTarget.value })}>
                <For each={models().length ? models() : [p.model]}>{(m) => <option value={m}>{m}</option>}</For>
              </select>
              <button type="button" class="btn" disabled={fetching()} onClick={() => void fetchModels()}>
                <svg class="ico ico-14">
                  <use href="#i-refresh" />
                </svg>
                {fetching() ? t("settings.translation.fetching") : t("settings.translation.refresh")}
              </button>
              {fetchMark()}
            </div>
          </div>
          <div class="tp-row4">
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.numCtx")}</span>
              </div>
              <select
                class="tp-sel"
                value={String(p.numCtx)}
                onChange={(e) => updateOllama({ numCtx: Number(e.currentTarget.value) })}
              >
                <For each={[4096, 8192, 16384, 32768]}>{(n) => <option value={String(n)}>{n}</option>}</For>
              </select>
            </div>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.numPredict")}</span>
              </div>
              <input
                class="tp-in"
                type="number"
                min="512"
                max="16384"
                step="256"
                value={p.numPredict}
                onInput={(e) => updateOllama({ numPredict: Math.round(Number(e.currentTarget.value)) })}
              />
            </div>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.temperature")}</span>
              </div>
              <input
                class="tp-in"
                type="number"
                min="0"
                max="1"
                step="0.1"
                value={p.temperature}
                onInput={(e) => updateOllama({ temperature: Number(e.currentTarget.value) })}
              />
            </div>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.keepAlive")}</span>
              </div>
              <input
                class="tp-in"
                value={p.keepAlive}
                onInput={(e) => updateOllama({ keepAlive: e.currentTarget.value })}
              />
            </div>
          </div>
          <div class="tp-row2">
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.timeout")}</span>
                <span class="hint">{t("settings.translation.ollamaTimeoutHint")}</span>
              </div>
              <input
                class="tp-in"
                type="number"
                min="10"
                max="600"
                step="10"
                value={p.timeoutSecs}
                onInput={(e) => updateOllama({ timeoutSecs: Math.round(Number(e.currentTarget.value)) })}
              />
            </div>
          </div>
        </div>
        <div class="tp-actions">
          {testButton()}
          <span class="sp" />
          <span class="tp-action-note">{t("settings.translation.ollamaNote")}</span>
        </div>
      </div>
    );
  }

  return (
    <div class="tp-page">
      <div class="tp-intro">
        <div class="ti">
          <p>{t("settings.translation.intro")}</p>
        </div>
      </div>

      <div>
        <div class="tp-section-title">
          <span>{t("settings.translation.section.kinds")}</span>
          <span class="sp" />
          <span class="sub">{t("settings.translation.section.kindsSub")}</span>
        </div>
        <div class="tp-kinds">
          <For each={["llm", "engine", "ollama"] as const}>
            {(k) => (
              <button type="button" class="tp-kind" aria-pressed={kind() === k} onClick={() => chooseKind(k)}>
                <span class="kh">
                  <span class="ki">
                    <svg class="ico ico-18">
                      <use href={k === "llm" ? "#i-cloud" : k === "engine" ? "#i-globe" : "#i-cpu"} />
                    </svg>
                  </span>
                  <span>
                    <b>{t(`settings.translation.tab.${k}` as MessageKey)}</b>
                    <span class="ks">{t(`settings.translation.kind.${k}.sub` as MessageKey)}</span>
                  </span>
                </span>
                <span class="kd">{t(`settings.translation.kind.${k}.desc` as MessageKey)}</span>
                <span class="chips">
                  <Show when={k === "llm"}>
                    <span class="tp-chip cloud">{t("settings.translation.chip.cloud")}</span>
                    <span class="tp-chip">SSE</span>
                    <span class="tp-chip">JSON</span>
                  </Show>
                  <Show when={k === "engine"}>
                    <span class="tp-chip cloud">{t("settings.translation.chip.cloud")}</span>
                    <span class="tp-chip">{t("settings.translation.chip.batch")}</span>
                    <span class="tp-chip">{t("settings.translation.chip.term")}</span>
                  </Show>
                  <Show when={k === "ollama"}>
                    <span class="tp-chip local">{t("settings.translation.chip.local")}</span>
                    <span class="tp-chip">{t("settings.translation.chip.offline")}</span>
                    <span class="tp-chip">{t("settings.translation.chip.stream")}</span>
                  </Show>
                </span>
                <span class="check">
                  <svg class="ico ico-12">
                    <use href="#i-check" />
                  </svg>
                </span>
              </button>
            )}
          </For>
        </div>
      </div>

      <div class="tp-stack">
        <div class="tp-card">
          <div class="tp-card-h">
            <b>{t("settings.translation.connection")}</b>
            <span class="sp" />
            <span class="sub">{t("settings.translation.connection.sub")}</span>
            <span class={"tp-status " + statusClass()}>
              <span class="d" />
              {statusText()}
            </span>
          </div>
          <div class="tp-card-b">
            <Show when={kind() === "llm"}>{llmForm()}</Show>
            <Show when={kind() === "engine"}>{engineForm()}</Show>
            <Show when={kind() === "ollama"}>{ollamaForm()}</Show>
          </div>
        </div>

        <details class="tp-advanced">
          <summary>
            <svg class="ico ico-14 chev">
              <use href="#i-chev-r" />
            </svg>
            <b>{t("settings.translation.advanced")}</b>
            <span class="sp" />
            <span class="sub">{t("settings.translation.advancedHint")}</span>
          </summary>
          <div class="adv-body">
            <div class="tp-row4" style={{ "margin-top": "10px" }}>
              <div class="tp-field tp-span2">
                <div class="tp-lab">
                  <span class="lb">{t("settings.translation.chunkPreset")}</span>
                </div>
                <select
                  class="tp-sel"
                  value={draft().chunkChars >= 2000 ? "throughput" : "interactive"}
                  onChange={(e) =>
                    patchDraft({
                      chunkChars: e.currentTarget.value === "throughput" ? 3000 : 1000,
                    })
                  }
                >
                  <option value="interactive">{t("settings.translation.chunkPresetInteractive")}</option>
                  <option value="throughput">{t("settings.translation.chunkPresetThroughput")}</option>
                </select>
              </div>
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">{t("settings.translation.chunkChars")}</span>
                  <span class="hint">{t("settings.translation.chars")}</span>
                </div>
                <input
                  class="tp-in"
                  type="number"
                  min="500"
                  max="8000"
                  step="100"
                  value={draft().chunkChars}
                  onInput={(e) => patchDraft({ chunkChars: Math.round(Number(e.currentTarget.value)) })}
                />
              </div>
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">{t("settings.translation.concurrency")}</span>
                </div>
                <select
                  class="tp-sel"
                  value={String(draft().concurrency)}
                  onChange={(e) => patchDraft({ concurrency: Number(e.currentTarget.value) })}
                >
                  <For each={[1, 2, 3, 4, 5, 6, 7, 8]}>
                    {(n) => (
                      <option value={String(n)}>{t(`settings.translation.concurrency.${n}` as MessageKey)}</option>
                    )}
                  </For>
                </select>
              </div>
            </div>
            <div class="tp-row2">
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">{t("settings.translation.glossary")}</span>
                  <span class="hint">{t("settings.translation.glossaryLineHint")}</span>
                </div>
                <textarea
                  class="tp-ta"
                  value={draft().glossaryText}
                  placeholder={t("settings.translation.glossaryPlaceholder")}
                  onInput={(e) => patchDraft({ glossaryText: e.currentTarget.value })}
                />
                <div class="tp-file-actions">
                  <button type="button" onClick={() => void importGlossary()}>
                    <svg class="ico">
                      <use href="#i-upload" />
                    </svg>
                    {t("settings.translation.glossaryImport")}
                  </button>
                  <button type="button" onClick={() => void exportGlossary()}>
                    <svg class="ico">
                      <use href="#i-download" />
                    </svg>
                    {t("settings.translation.glossaryExport")}
                  </button>
                  <span class="hint">{glossaryStat()}</span>
                </div>
              </div>
              <div class="tp-field">
                <div class="tp-lab">
                  <span class="lb">{t("settings.translation.customPrompt")}</span>
                  <span class="hint">{t("settings.translation.customPromptHintShort")}</span>
                </div>
                <textarea
                  class="tp-ta"
                  value={draft().customPrompt}
                  placeholder={t("settings.translation.promptPlaceholder")}
                  onInput={(e) => patchDraft({ customPrompt: e.currentTarget.value })}
                />
              </div>
            </div>
          </div>
        </details>

        <div class="tp-card">
          <div class="tp-card-h">
            <b>{t("settings.translation.defaults")}</b>
            <span class="sp" />
            <span class="sub">{t("settings.translation.defaultsHint")}</span>
          </div>
          <div class="tp-card-b tp-def2">
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.targetLang")}</span>
              </div>
              <select
                class="tp-sel"
                value={draft().targetLang}
                onChange={(e) => patchDraft({ targetLang: e.currentTarget.value })}
              >
                <For each={LANG_TAGS}>{(tag) => <option value={tag}>{langLabel(tag)}</option>}</For>
              </select>
            </div>
            <div class="tp-field">
              <div class="tp-lab">
                <span class="lb">{t("settings.translation.suffixStyle")}</span>
                <span class="hint">{t("settings.translation.conflictPolicy")}</span>
              </div>
              <div class="tp-row2">
                <select
                  class="tp-sel"
                  value={draft().suffixStyle}
                  onChange={(e) => {
                    const v = e.currentTarget.value;
                    patchDraft({
                      suffixStyle:
                        v === "none" && draft().outputMode === "same_dir" ? "tag" : (v as "tag" | "name" | "none"),
                    });
                  }}
                >
                  <option value="tag">{t("settings.translation.suffix.tag")}</option>
                  <option value="name">{t("settings.translation.suffix.name")}</option>
                  <option value="none" disabled={draft().outputMode === "same_dir"}>
                    {t("settings.translation.suffix.none")}
                  </option>
                </select>
                <select
                  class="tp-sel"
                  value={draft().conflictPolicy}
                  onChange={(e) =>
                    patchDraft({ conflictPolicy: e.currentTarget.value as TranslationDefaults["conflictPolicy"] })
                  }
                >
                  <option value="number">{t("settings.translation.conflict.number")}</option>
                  <option value="ask">{t("settings.translation.conflict.ask")}</option>
                  <option value="overwrite">{t("settings.translation.conflict.overwrite")}</option>
                </select>
              </div>
            </div>
            <div class="tp-preview">
              <span class="pico">
                <svg class="ico ico-14">
                  <use href="#i-file" />
                </svg>
              </span>
              <span class="pname">
                {previewName().stem}
                {previewName().label ? <em>.{previewName().label}</em> : null}.{previewName().ext}
              </span>
            </div>
            <div class="tp-help">{t("settings.translation.previewHelp")}</div>

            <div class="tp-switches">
              <div class="tp-switch-row">
                <div class="si">
                  <b>{t("settings.translation.translateFrontmatter")}</b>
                  <span>{t("settings.translation.switch.frontmatter")}</span>
                </div>
                <button
                  type="button"
                  class="tp-switch"
                  role="switch"
                  aria-checked={draft().translateFrontmatter}
                  aria-label={t("settings.translation.translateFrontmatter")}
                  onClick={() => patchDraft({ translateFrontmatter: !draft().translateFrontmatter })}
                />
              </div>
              <div class="tp-switch-row">
                <div class="si">
                  <b>{t("settings.translation.addMetadata")}</b>
                  <span>{t("settings.translation.switch.metadata")}</span>
                </div>
                <button
                  type="button"
                  class="tp-switch"
                  role="switch"
                  aria-checked={draft().addTranslatedMetadata}
                  aria-label={t("settings.translation.addMetadata")}
                  onClick={() => patchDraft({ addTranslatedMetadata: !draft().addTranslatedMetadata })}
                />
              </div>
              <div class="tp-switch-row">
                <div class="si">
                  <b>{t("settings.translation.preserveStructure")}</b>
                  <span>{t("settings.translation.switch.preserve")}</span>
                </div>
                <button
                  type="button"
                  class="tp-switch"
                  role="switch"
                  aria-checked={draft().preserveStructure}
                  aria-label={t("settings.translation.preserveStructure")}
                  onClick={() => patchDraft({ preserveStructure: !draft().preserveStructure })}
                />
              </div>
              <div class="tp-switch-row">
                <div class="si">
                  <b>{t("settings.translation.openAfterSave")}</b>
                  <span>{t("settings.translation.switch.open")}</span>
                </div>
                <button
                  type="button"
                  class="tp-switch"
                  role="switch"
                  aria-checked={draft().openAfterSave}
                  aria-label={t("settings.translation.openAfterSave")}
                  onClick={() => patchDraft({ openAfterSave: !draft().openAfterSave })}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="tp-note">
        <svg class="ico ico-16">
          <use href="#i-shield" />
        </svg>
        <div>
          <b>{t("settings.translation.noteTitle")}</b> {t("settings.translation.note")}
        </div>
      </div>
      <div class="tp-ver">{t("settings.translation.version")}</div>
    </div>
  );
}
