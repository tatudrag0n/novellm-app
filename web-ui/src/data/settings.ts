// AI設定。旧UIと同じ localStorage キー "novellm.settings" を共有する。
// 形式: { presetId, baseUrl, apiKey, model, protocol }
// BYOKキーは localStorage に平文で保存される（旧UIと同じ。設定画面に明記する）。

export type AiProtocol = "openai_chat" | "anthropic_messages" | "opencode_local";

export interface AiSettings {
  presetId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: AiProtocol;
}

export interface AiPreset {
  id: string;
  label: string;
  baseUrl: string;
  protocol: AiProtocol;
  models: string[];
  description: string;
}

// 旧UI（www/index.html）の PRESETS と同一内容
export const AI_PRESETS: AiPreset[] = [
  { id: "opencode-free", label: "OpenCode無料モデル（キー不要）", baseUrl: "http://127.0.0.1:4097", protocol: "opencode_local", models: ["big-pickle"], description: "端末内でOpenCode本体を動かして無料モデルを使う。キー・アカウント不要。無料モデルは期間限定で、一部は送信データがモデル改善に使われる場合がある" },
  { id: "opencode-go", label: "OpenCode Go", baseUrl: "https://opencode.ai/zen/go/v1", protocol: "openai_chat", models: ["deepseek-v4.1-flash", "kimi-k3", "glm-5.3", "mimo-v2.5-pro"], description: "OpenCode GoサブスクリプションのAPIキーで利用" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", protocol: "openai_chat", models: ["gpt-4o-mini"], description: "OpenAI直接契約" },
  { id: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com/v1", protocol: "anthropic_messages", models: ["claude-haiku-5-5", "claude-sonnet-5-5"], description: "Anthropic直接契約。Messages APIを使用" },
  { id: "google-gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", protocol: "openai_chat", models: ["gemini-3.8-flash"], description: "Google AI StudioのAPIキーで利用" },
  { id: "mistral", label: "Mistral", baseUrl: "https://api.mistral.ai/v1", protocol: "openai_chat", models: ["mistral-large-latest", "mistral-medium-latest", "mistral-small-latest"], description: "Mistral直接契約。無料モードはAPI利用枠がない場合がある" },
  { id: "xai", label: "xAI (Grok)", baseUrl: "https://api.x.ai/v1", protocol: "openai_chat", models: ["grok-4.7", "grok-4"], description: "xAI直接契約" },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", protocol: "openai_chat", models: ["deepseek-v4-flash", "deepseek-v4-pro"], description: "DeepSeek直接契約" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", protocol: "openai_chat", models: [], description: "多数のモデルを1キーで経由。モデルは「組織名/モデル名」形式" },
  { id: "lmstudio", label: "LM Studio（ローカル）", baseUrl: "http://127.0.0.1:1234/v1", protocol: "openai_chat", models: [], description: "PC内のLM Studioサーバ。スマホからはPCのLAN IPに書き換える" },
  { id: "ollama", label: "Ollama（ローカル）", baseUrl: "http://127.0.0.1:11434/v1", protocol: "openai_chat", models: [], description: "PC内のOllamaサーバ。スマホからはPCのLAN IPに書き換える" },
  { id: "custom", label: "カスタム", baseUrl: "", protocol: "openai_chat", models: [], description: "OpenAI互換のbase URLを手入力（Inferaft等）" },
];

export const SETTINGS_KEY = "novellm.settings";
export const OC_FREE_MODELS_KEY = "novellm.ocFreeModels";

const DEFAULT_SETTINGS: AiSettings = {
  presetId: "mistral",
  baseUrl: "https://api.mistral.ai/v1",
  apiKey: "",
  model: "mistral-small-latest",
  protocol: "openai_chat",
};

export function loadAiSettings(): AiSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AiSettings>) };
  } catch {
    /* 壊れていたら既定値 */
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveAiSettings(settings: AiSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function presetOf(settings: AiSettings): AiPreset {
  return AI_PRESETS.find((p) => p.id === settings.presetId) ?? AI_PRESETS[AI_PRESETS.length - 1];
}

/** AIが使える状態か（OpenCode無料、またはキー登録済み） */
export function aiConfigured(settings: AiSettings = loadAiSettings()): boolean {
  return settings.protocol === "opencode_local" || settings.apiKey.trim() !== "";
}

export function providerLabel(settings: AiSettings = loadAiSettings()): string {
  return presetOf(settings).label;
}

export function loadOcFreeModels(): string[] {
  try {
    const raw = localStorage.getItem(OC_FREE_MODELS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((m): m is string => typeof m === "string") : [];
  } catch {
    return [];
  }
}

export function saveOcFreeModels(models: string[]): void {
  localStorage.setItem(OC_FREE_MODELS_KEY, JSON.stringify(models));
}
