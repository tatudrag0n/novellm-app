// AI呼び出し。旧UIと同じ方式（BYOK: OpenAI互換 / Anthropic Messages、
// OpenCode無料モデル: 127.0.0.1:4097 セッションAPI）をブリッジ経由で実行する。
// プロンプト構築はWeb版の純粋lib（prompts / assist-prompts）をそのまま使う。
import {
  CONSISTENCY_SYSTEM,
  DISTRIBUTE_SYSTEM,
  GENERATE_SYSTEM,
  PROOFREAD_SYSTEM,
  consistencyUser,
  distributeUser,
  generateUser,
  proofreadUser,
} from "@/lib/ai/prompts";
import { ASSIST_SYSTEM, assistUser } from "@/lib/ai/assist-prompts";
import { nativeHttp, ocCall, ocStatus } from "./bridge";
import {
  loadAiSettings,
  loadOcFreeModels,
  saveOcFreeModels,
  type AiSettings,
} from "./settings";

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

function normalizeBaseUrl(raw: string): string {
  let base = (raw ?? "").trim().replace(/\/+$/, "");
  base = base.replace(/\/(chat\/completions|responses|messages)$/, "");
  if (/api\.mistral\.ai/.test(base)) base = "https://api.mistral.ai/v1";
  return base;
}

function providerError(status: number, body: string, protocol: string): Error {
  const hint =
    status === 401 || status === 403
      ? "APIキーか利用許可を確認してください。"
      : status === 402
        ? "プラン・残高を確認してください（無料モードではAPI利用枠がない場合があります）。"
        : status === 404
          ? "モデル名かbase URLを確認してください。"
          : status === 429
            ? "レート制限です。少し待ってから再試行してください。"
            : status === 0
              ? "ネットワークに接続できませんでした。"
              : "";
  const detail = body ? body.slice(0, 300) : "";
  return new Error(
    `AI APIエラー (HTTP ${status}${protocol === "opencode_local" ? " / OpenCode" : ""})。${hint}${detail ? `\n${detail}` : ""}`,
  );
}

function authHeaders(settings: AiSettings): Record<string, string> {
  if (settings.protocol === "anthropic_messages") {
    return {
      "content-type": "application/json",
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
    };
  }
  return {
    "content-type": "application/json",
    authorization: `Bearer ${settings.apiKey}`,
  };
}

async function callByok(
  settings: AiSettings,
  messages: AiMessage[],
  maxTokens: number,
): Promise<string> {
  if (!settings.apiKey.trim()) {
    throw new Error("AI設定で自分のAPIキー（BYOK）を登録してください。");
  }
  const base = normalizeBaseUrl(settings.baseUrl);
  if (!base) throw new Error("AI設定でbase URLを入力してください。");
  const headers = authHeaders(settings);
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const rest = messages.filter((m) => m.role !== "system");

  if (settings.protocol === "anthropic_messages") {
    const payload = {
      model: settings.model,
      max_tokens: maxTokens,
      messages: rest.map((m) => ({ role: m.role, content: m.content })),
      ...(system ? { system } : {}),
    };
    const r = await nativeHttp("POST", `${base}/messages`, headers, JSON.stringify(payload));
    if (r.status < 200 || r.status >= 300) throw providerError(r.status, r.body, settings.protocol);
    const data = JSON.parse(r.body) as { content?: Array<{ type?: string; text?: string }> };
    const text = (data.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
    if (!text) throw new Error("AIから空の応答が返りました。");
    return text;
  }

  const buildPayload = (withTemperature: boolean) => ({
    model: settings.model,
    messages,
    max_tokens: maxTokens,
    ...(withTemperature ? { temperature: 0.7 } : {}),
  });
  let r = await nativeHttp(
    "POST",
    `${base}/chat/completions`,
    headers,
    JSON.stringify(buildPayload(true)),
  );
  if ((r.status === 400 || r.status === 422) && /temperature/i.test(r.body)) {
    r = await nativeHttp(
      "POST",
      `${base}/chat/completions`,
      headers,
      JSON.stringify(buildPayload(false)),
    );
  }
  if (r.status < 200 || r.status >= 300) throw providerError(r.status, r.body, settings.protocol);
  const data = JSON.parse(r.body) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content ?? "";
  if (!text) throw new Error("AIから空の応答が返りました。");
  return text;
}

const OC_BASE = "http://127.0.0.1:4097";

async function ensureOpenCode(): Promise<void> {
  const st = await ocStatus();
  if (!st.installed) {
    throw new Error("OpenCodeが未セットアップです。AI設定画面でセットアップしてください。");
  }
  if (!st.running) await ocCall("ocStart");
}

/** 無料モデル一覧（cost 0のみ）をOpenCodeから取得し、保存済み一覧を更新する。 */
export async function fetchOcFreeModels(): Promise<string[]> {
  await ensureOpenCode();
  const r = await nativeHttp("GET", `${OC_BASE}/config/providers`, {}, "");
  if (r.status < 200 || r.status >= 300) throw providerError(r.status, r.body, "opencode_local");
  const data = JSON.parse(r.body) as {
    providers?: Array<{
      id?: string;
      models?: Record<string, { cost?: { input?: number; output?: number } }>;
    }>;
  };
  const provider = (data.providers ?? []).find((p) => p.id === "opencode");
  const free = Object.entries(provider?.models ?? {})
    .filter(([, m]) => (m.cost?.input ?? 1) === 0 && (m.cost?.output ?? 1) === 0)
    .map(([id]) => id)
    .sort();
  if (free.length > 0) saveOcFreeModels(free);
  return free;
}

async function callOpenCode(settings: AiSettings, messages: AiMessage[]): Promise<string> {
  await ensureOpenCode();
  // 課金に滑らないよう、無料モデル一覧にあるモデルだけ呼ぶ
  let free = loadOcFreeModels();
  if (free.length === 0) {
    try {
      free = await fetchOcFreeModels();
    } catch {
      free = loadOcFreeModels();
    }
  }
  if (!free.includes(settings.model)) {
    throw new Error(
      `モデル「${settings.model}」は無料モデル一覧にありません。AI設定で無料モデルを選び直してください。`,
    );
  }
  const system =
    messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n") +
    "\n\nツールは使わず、テキストだけで答えてください。ファイル操作やコマンド実行はしないでください。";
  const transcript = messages
    .filter((m) => m.role !== "system")
    .map((m) => `${m.role === "user" ? "ユーザー" : "アシスタント"}: ${m.content}`)
    .join("\n\n");

  const created = await nativeHttp("POST", `${OC_BASE}/session`, { "content-type": "application/json" }, "{}");
  if (created.status < 200 || created.status >= 300) {
    throw providerError(created.status, created.body, "opencode_local");
  }
  const session = JSON.parse(created.body) as { id?: string };
  if (!session.id) throw new Error("OpenCodeセッションを作成できませんでした。");
  try {
    const r = await nativeHttp(
      "POST",
      `${OC_BASE}/session/${session.id}/message`,
      { "content-type": "application/json" },
      JSON.stringify({
        model: { providerID: "opencode", modelID: settings.model },
        system,
        parts: [{ type: "text", text: transcript }],
      }),
    );
    if (r.status < 200 || r.status >= 300) throw providerError(r.status, r.body, "opencode_local");
    const data = JSON.parse(r.body) as { parts?: Array<{ type?: string; text?: string }> };
    const text = (data.parts ?? []).filter((p) => p.type === "text").map((p) => p.text ?? "").join("");
    if (!text) throw new Error("AIから空の応答が返りました。");
    return text;
  } finally {
    void nativeHttp("DELETE", `${OC_BASE}/session/${session.id}`, {}, "").catch(() => undefined);
  }
}

/** 設定済みプロバイダでチャット補完を1回呼ぶ。 */
export async function callAi(messages: AiMessage[], maxTokens = 4096): Promise<string> {
  const settings = loadAiSettings();
  if (settings.protocol === "opencode_local") return callOpenCode(settings, messages);
  return callByok(settings, messages, maxTokens);
}

/** モデル一覧取得（接続テスト兼用。生成はしない）。 */
export async function fetchModels(settings: AiSettings = loadAiSettings()): Promise<string[]> {
  if (settings.protocol === "opencode_local") return fetchOcFreeModels();
  const base = normalizeBaseUrl(settings.baseUrl);
  if (!base) throw new Error("base URLを入力してください。");
  const path = settings.protocol === "anthropic_messages" ? "/models?limit=1000" : "/models";
  const r = await nativeHttp("GET", `${base}${path}`, authHeaders(settings), "");
  if (r.status < 200 || r.status >= 300) throw providerError(r.status, r.body, settings.protocol);
  const data = JSON.parse(r.body) as { data?: Array<{ id?: string }> };
  const ids = (data.data ?? [])
    .map((m) => (m.id ?? "").replace(/^models\//, ""))
    .filter(Boolean);
  return [...new Set(ids)].sort();
}

// ---- Web版プロンプトlibを使った用途別呼び出し ----

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start < 0) throw new Error("AI応答からJSONを取り出せませんでした。");
  const slice = candidate.slice(start);
  try {
    return JSON.parse(slice);
  } catch {
    // 末尾の余分な文章を落として再試行
    const end = Math.max(slice.lastIndexOf("}"), slice.lastIndexOf("]"));
    if (end > 0) return JSON.parse(slice.slice(0, end + 1));
    throw new Error("AI応答のJSONを解析できませんでした。");
  }
}

export interface Finding {
  id: string;
  mode: string;
  kind: string;
  quoteText: string;
  reason: string;
  suggestion: string | null;
  uncertainty: number;
  status: string;
  createdAt: string;
}

function normalizeFindings(raw: unknown, mode: string): Finding[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { findings?: unknown }).findings)
      ? ((raw as { findings: unknown[] }).findings)
      : [];
  return list
    .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object")
    .map((f, i) => ({
      id: `local-finding-${mode}-${i}`,
      mode,
      kind: String(f.kind ?? "その他"),
      quoteText: String(f.quote ?? f.quoteText ?? ""),
      reason: String(f.reason ?? f.issue ?? ""),
      suggestion: f.suggestion == null ? null : String(f.suggestion),
      uncertainty: typeof f.uncertainty === "number" ? f.uncertainty : 0,
      status: "open",
      createdAt: new Date().toISOString(),
    }))
    .filter((f) => f.reason !== "");
}

export async function aiProofread(plainText: string): Promise<Finding[]> {
  const text = await callAi(
    [
      { role: "system", content: PROOFREAD_SYSTEM },
      { role: "user", content: proofreadUser(plainText) },
    ],
    4096,
  );
  return normalizeFindings(extractJson(text), "proofread");
}

export async function aiConsistency(context: string, plainText: string): Promise<Finding[]> {
  const text = await callAi(
    [
      { role: "system", content: CONSISTENCY_SYSTEM },
      { role: "user", content: consistencyUser(context, plainText) },
    ],
    4096,
  );
  return normalizeFindings(extractJson(text), "consistency");
}

export async function aiAssist(text: string, instruction: string): Promise<{ text: string; changed: boolean }> {
  const out = await callAi(
    [
      { role: "system", content: ASSIST_SYSTEM },
      { role: "user", content: assistUser(text, instruction) },
    ],
    4096,
  );
  const trimmed = out.trim();
  return { text: trimmed, changed: trimmed !== text.trim() };
}

export async function aiGenerate(
  context: string,
  instruction: string,
  options: {
    mode?: "continue" | "scene";
    length?: "short" | "normal" | "long";
    characters?: string;
    world?: string;
  } = {},
): Promise<string> {
  return callAi(
    [
      { role: "system", content: GENERATE_SYSTEM },
      {
        role: "user",
        content: generateUser(context, instruction, {
          mode: options.mode,
          length: options.length,
          contextBlocks: { characters: options.characters, world: options.world },
        }),
      },
    ],
    8192,
  );
}

export async function aiDistributeChunk(
  existing: string,
  chunk: string,
): Promise<Record<string, unknown>> {
  const text = await callAi(
    [
      { role: "system", content: DISTRIBUTE_SYSTEM },
      { role: "user", content: distributeUser(existing, chunk) },
    ],
    8192,
  );
  const parsed = extractJson(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("振り分け結果の形式が不正です。");
  }
  return parsed as Record<string, unknown>;
}
