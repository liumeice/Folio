/* 20 家外接大模型厂商预设（v0.3 §5.1.8）。预设只用于播种默认地址/模型/协议，
 * 不作为能力事实来源；用户可手改地址与模型。 */
import type { ApiStyle, JsonMode } from "./types";

export interface VendorPreset {
  id: string;
  name: string;
  baseUrl: string;
  apiStyle: ApiStyle;
  jsonMode: JsonMode;
  supportsTemperature: boolean;
  hasModelsEndpoint: boolean;
  models: string[];
  needsKey: boolean;
  /** 厂商管理控制台（获取 API Key）地址；本机/自定义可省略。 */
  consoleUrl?: string;
  /** 仅 Anthropic / Gemini 出现协议切换 */
  protocolSwitch?: "anthropic" | "gemini";
  /** Azure：模型字段是部署名，必须手填 */
  deploymentName?: boolean;
  apiVersion?: string;
}

export const VENDORS: readonly VendorPreset[] = [
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "o4-mini"],
    needsKey: true,
    consoleUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["deepseek-chat", "deepseek-reasoner"],
    needsKey: true,
    consoleUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "qwen",
    name: "Qwen",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["qwen-plus", "qwen-turbo", "qwen-max", "qwen3-235b-a22b"],
    needsKey: true,
    consoleUrl: "https://bailian.console.aliyun.com/?apiKey=1",
  },
  {
    id: "kimi",
    name: "Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["moonshot-v1-8k", "moonshot-v1-32k", "kimi-k2-0711-preview"],
    needsKey: true,
    consoleUrl: "https://platform.kimi.com/console/api-keys",
  },
  {
    id: "zhipu",
    name: "Zhipu GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["glm-4-plus", "glm-4-air", "glm-4-flash"],
    needsKey: true,
    consoleUrl: "https://open.bigmodel.cn/usercenter/apikeys",
  },
  {
    id: "minimax",
    name: "MiniMax",
    baseUrl: "https://api.minimax.chat/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["MiniMax-Text-01", "abab6.5s-chat"],
    needsKey: true,
    consoleUrl: "https://platform.minimax.cn/console/keys",
  },
  {
    id: "volcengine",
    name: "Volcengine Ark",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["doubao-1-5-pro-32k-250115", "doubao-1-5-lite-32k-250115"],
    needsKey: true,
    consoleUrl: "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
  },
  {
    id: "qianfan",
    name: "Baidu Qianfan",
    baseUrl: "https://qianfan.baidubce.com/v2",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["ernie-4.5-8k-preview", "ernie-speed-128k"],
    needsKey: true,
    consoleUrl: "https://console.bce.baidu.com/qianfan/ais/console/applicationConsole/application",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["openai/gpt-4.1-mini", "anthropic/claude-sonnet-4", "google/gemini-2.5-flash"],
    needsKey: true,
    consoleUrl: "https://openrouter.ai/keys",
  },
  {
    id: "siliconflow",
    name: "SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["Qwen/Qwen3-8B", "deepseek-ai/DeepSeek-V3"],
    needsKey: true,
    consoleUrl: "https://cloud.siliconflow.cn/account/ak",
  },
  {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["llama-3.3-70b-versatile", "qwen/qwen3-32b"],
    needsKey: true,
    consoleUrl: "https://console.groq.com/keys",
  },
  {
    id: "mistral",
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["mistral-large-latest", "mistral-small-latest"],
    needsKey: true,
    consoleUrl: "https://console.mistral.ai/api-keys",
  },
  {
    id: "xai",
    name: "xAI",
    baseUrl: "https://api.x.ai/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["grok-3", "grok-3-mini"],
    needsKey: true,
    consoleUrl: "https://console.x.ai/",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["gemini-3-flash", "gemini-2.5-flash", "gemini-2.5-pro"],
    needsKey: true,
    consoleUrl: "https://aistudio.google.com/apikey",
    protocolSwitch: "gemini",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    baseUrl: "https://api.anthropic.com",
    apiStyle: "anthropic_messages",
    jsonMode: "json_schema_strict",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
    needsKey: true,
    consoleUrl: "https://console.anthropic.com/settings/keys",
    protocolSwitch: "anthropic",
  },
  {
    id: "azure",
    name: "Azure OpenAI",
    baseUrl: "https://your-resource.openai.azure.com",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: false,
    models: [],
    needsKey: true,
    consoleUrl: "https://portal.azure.com/",
    deploymentName: true,
    apiVersion: "2024-10-21",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: [],
    needsKey: false,
    consoleUrl: "https://lmstudio.ai/docs/developer/openai-compat",
  },
  {
    id: "ollama-compat",
    name: "Ollama (OpenAI compat)",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: ["qwen3:8b", "llama3.1:8b"],
    needsKey: false,
    consoleUrl: "https://docs.ollama.com/api/openai-compatibility",
  },
  {
    id: "vllm",
    name: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    apiStyle: "openai_chat",
    jsonMode: "json_object",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: [],
    needsKey: false,
    consoleUrl: "https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html",
  },
  {
    id: "custom",
    name: "Custom",
    baseUrl: "",
    apiStyle: "openai_chat",
    jsonMode: "prompt_only",
    supportsTemperature: true,
    hasModelsEndpoint: true,
    models: [],
    needsKey: true,
  },
];

export const VENDOR_LABEL_KEYS: Record<string, string> = {
  openai: "settings.translation.vendor.openai",
  deepseek: "settings.translation.vendor.deepseek",
  qwen: "settings.translation.vendor.qwen",
  kimi: "settings.translation.vendor.kimi",
  zhipu: "settings.translation.vendor.zhipu",
  minimax: "settings.translation.vendor.minimax",
  volcengine: "settings.translation.vendor.volcengine",
  qianfan: "settings.translation.vendor.qianfan",
  openrouter: "settings.translation.vendor.openrouter",
  siliconflow: "settings.translation.vendor.siliconflow",
  groq: "settings.translation.vendor.groq",
  mistral: "settings.translation.vendor.mistral",
  xai: "settings.translation.vendor.xai",
  gemini: "settings.translation.vendor.gemini",
  anthropic: "settings.translation.vendor.anthropic",
  azure: "settings.translation.vendor.azure",
  lmstudio: "settings.translation.vendor.lmstudio",
  "ollama-compat": "settings.translation.vendor.ollama-compat",
  vllm: "settings.translation.vendor.vllm",
  custom: "settings.translation.vendor.custom",
};

export const VENDOR_GROUPS = [
  ["domestic", ["deepseek", "qwen", "kimi", "zhipu", "minimax", "volcengine", "qianfan", "siliconflow"]],
  ["foreign", ["openai", "anthropic", "gemini", "openrouter", "groq", "mistral", "xai", "azure"]],
  ["self", ["lmstudio", "ollama-compat", "vllm"]],
  ["custom", ["custom"]],
] as const;

export function vendorById(id: string): VendorPreset | undefined {
  return VENDORS.find((v) => v.id === id);
}

export interface EnginePreset {
  id: string;
  name: string;
  /** 有 key 时 UI 走 i18n 文案（如 Google 免密钥）。 */
  labelKey?: string;
  endpoint: string;
  needsSecret: boolean;
  needsAppId: boolean;
  needsRegion: boolean;
  /** 厂商管理控制台（获取密钥）地址；免密钥/自定义可省略。 */
  consoleUrl?: string;
  custom?: boolean;
}

export const ENGINES: readonly EnginePreset[] = [
  {
    id: "deepl",
    name: "DeepL",
    endpoint: "https://api-free.deepl.com/v2",
    needsSecret: true,
    needsAppId: false,
    needsRegion: false,
    consoleUrl: "https://www.deepl.com/your-account/keys",
  },
  {
    id: "google",
    name: "Google Cloud Translation",
    endpoint: "https://translation.googleapis.com/language/translate/v2",
    needsSecret: true,
    needsAppId: false,
    needsRegion: false,
    consoleUrl: "https://console.cloud.google.com/apis/credentials",
  },
  {
    id: "google_free",
    name: "Google (keyless)",
    labelKey: "settings.translation.engine.googleFree",
    endpoint: "https://translate.googleapis.com/translate_a/single",
    needsSecret: false,
    needsAppId: false,
    needsRegion: false,
  },
  {
    id: "microsoft",
    name: "Microsoft Translator",
    endpoint: "https://api.cognitive.microsofttranslator.com",
    needsSecret: true,
    needsAppId: false,
    needsRegion: true,
    consoleUrl: "https://portal.azure.com/",
  },
  {
    id: "baidu",
    name: "Baidu Translate",
    endpoint: "https://fanyi-api.baidu.com/api/trans/vip/translate",
    needsSecret: true,
    needsAppId: true,
    needsRegion: false,
    consoleUrl: "https://fanyi-api.baidu.com/manage/developer",
  },
  {
    id: "youdao",
    name: "Youdao",
    endpoint: "https://openapi.youdao.com/api",
    needsSecret: true,
    needsAppId: true,
    needsRegion: false,
    consoleUrl: "https://ai.youdao.com/console/#/",
  },
  {
    id: "custom",
    name: "Custom HTTP",
    endpoint: "",
    needsSecret: false,
    needsAppId: false,
    needsRegion: false,
    custom: true,
  },
];

/** 引擎下拉的分组顺序：国产在前、国外在后、自定义收尾。 */
export const ENGINE_GROUPS = [
  ["domestic", ["baidu", "youdao"]],
  ["foreign", ["deepl", "google", "google_free", "microsoft"]],
  ["custom", ["custom"]],
] as const;

export function engineById(id: string): EnginePreset | undefined {
  return ENGINES.find((e) => e.id === id);
}
