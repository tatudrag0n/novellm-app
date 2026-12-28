// fetch 差し替え層: /api/... への相対リクエストを IndexedDB で処理する。
// コンポーネントは Web版のまま無変更。未対応エンドポイントは 501 で返す。
// AI実行（/api/ai/*）はブリッジ経由でBYOK/OpenCodeへ接続する（data/ai.ts）。
import { dbAll, dbDelete, dbDeleteWhere, dbGet, dbPut } from "./db";
import type { DocState, RevisionRow, UnitRow, WorkRow } from "@/lib/works/types";
import type { CharacterRow } from "@/lib/characters/types";
import type { TimelinePointRow, WorldTermRow } from "@/lib/world/types";
import type { ExpressionRow } from "@/lib/expressions/types";
import type { SettingDocumentRow } from "@/lib/settings/types";
import type { DialogueLine, DialogueSession } from "@/lib/dialogue/store";
import { countChars, docToPlainText, type PMNode } from "@/lib/docText";
import { annotateSegments } from "@/lib/ruby/annotate";
import {
  DEFAULT_PRESET_TEMPLATES,
  type RubyPreset,
  type RubyRuleEntry,
} from "@/lib/ruby/types";
import { aiAssist, aiConsistency, aiDistributeChunk, aiGenerate, aiProofread, callAi, fetchModels, type AiMessage } from "./ai";
import { aiConfigured, loadAiSettings, providerLabel, saveAiSettings } from "./settings";
import { exportBackup, importBackup } from "./backup";

interface UnitRecord extends UnitRow { workId: string }
interface DocRecord extends DocState { id: string }
interface RevisionRecord extends RevisionRow { unitId: string; docJson: string; plainText: string }
interface LayoutRecord { id: string; layout: unknown }
interface ChatHistoryRecord { id: string; messages: unknown[]; updatedAt: string }
interface ExpressionUsageRecord { id: string; expressionId: string; workId: string; unitId: string | null; note: string; createdAt: string }

const now = () => new Date().toISOString();
const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const strArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
const err = (message: string, status = 400) => json({ error: message }, status);

function plainFromDocJson(docJson: string): string {
  try {
    return docToPlainText(JSON.parse(docJson) as PMNode);
  } catch {
    return "";
  }
}

function sortUnits(units: UnitRecord[]): UnitRecord[] {
  return [...units].sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}
const stripUnit = ({ workId: _w, ...u }: UnitRecord): UnitRow => u;

async function listWorks(): Promise<WorkRow[]> {
  const works = await dbAll<WorkRow>("works");
  return works.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
async function listUnits(workId: string): Promise<UnitRecord[]> {
  return sortUnits((await dbAll<UnitRecord>("units")).filter((u) => u.workId === workId));
}
const byWork = async <T extends { workId: string }>(store: Parameters<typeof dbAll>[0], workId: string): Promise<T[]> =>
  (await dbAll<T>(store)).filter((r) => r.workId === workId);

async function saveDoc(unitId: string, docJson: string, reason: string): Promise<DocState> {
  const prev = await dbGet<DocRecord>("docs", unitId);
  if (prev && prev.docJson !== docJson) {
    const rev: RevisionRecord = {
      id: uid(),
      unitId,
      reason: (["auto", "manual", "restore", "ai_adopt"].includes(reason) ? reason : "auto") as RevisionRow["reason"],
      charCount: prev.charCount,
      createdAt: now(),
      docJson: prev.docJson,
      plainText: prev.plainText,
    };
    await dbPut("revisions", rev);
    const revs = (await dbAll<RevisionRecord>("revisions"))
      .filter((r) => r.unitId === unitId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const old of revs.slice(50)) await dbDelete("revisions", old.id);
  }
  const plainText = plainFromDocJson(docJson);
  const doc: DocRecord = { id: unitId, docJson, plainText, charCount: countChars(plainText), updatedAt: now() };
  await dbPut("docs", doc);
  const unit = await dbGet<UnitRecord>("units", unitId);
  if (unit) {
    unit.charCount = doc.charCount;
    unit.docExists = true;
    unit.updatedAt = doc.updatedAt;
    await dbPut("units", unit);
    const work = await dbGet<WorkRow>("works", unit.workId);
    if (work) { work.updatedAt = doc.updatedAt; await dbPut("works", work); }
  }
  const { id: _id, ...state } = doc;
  return state;
}

async function deleteWorkCascade(workId: string): Promise<void> {
  const units = await listUnits(workId);
  for (const u of units) {
    await dbDelete("docs", u.id);
    await dbDeleteWhere<RevisionRecord>("revisions", (r) => r.unitId === u.id);
    await dbDelete("units", u.id);
  }
  await dbDeleteWhere<CharacterRow>("characters", (c) => c.workId === workId);
  await dbDeleteWhere<WorldTermRow>("terms", (t) => t.workId === workId);
  await dbDeleteWhere<TimelinePointRow>("timeline", (t) => t.workId === workId);
  await dbDeleteWhere<ExpressionRow>("expressions", (e) => e.workId === workId);
  await dbDeleteWhere<ExpressionUsageRecord>("expressionUsage", (e) => e.workId === workId);
  await dbDeleteWhere<SettingDocumentRow>("settingsDocs", (d) => d.workId === workId);
  await dbDeleteWhere<RubyPreset>("rubyPresets", (p) => p.workId === workId);
  await dbDeleteWhere<DialogueSession>("dialogueSessions", (s) => s.workId === workId);
  await dbDelete("chatHistory", workId);
  await dbDelete("layouts", workId);
  await dbDelete("works", workId);
}

// ---- ルビプリセット ----
async function ensureRubyPresets(): Promise<RubyPreset[]> {
  const existing = await dbAll<RubyPreset>("rubyPresets");
  if (existing.length === 0) {
    const seeded = DEFAULT_PRESET_TEMPLATES.map((t) => ({
      id: `preset-${t.key}`,
      workId: null,
      name: t.name,
      rubyStyle: t.rubyStyle,
      emphStyle: t.emphStyle,
      rules: t.rules,
    })) as RubyPreset[];
    for (const preset of seeded) await dbPut("rubyPresets", preset);
    return seeded;
  }
  return existing;
}
async function listRubyPresets(workId: string | null): Promise<RubyPreset[]> {
  const all = await ensureRubyPresets();
  return all.filter((p) => p.workId === null || (workId !== null && p.workId === workId));
}
async function rubyExtraTerms(workId: string | null): Promise<RubyRuleEntry[]> {
  if (!workId) return [];
  const terms: RubyRuleEntry[] = [];
  for (const c of await byWork<CharacterRow>("characters", workId)) {
    if (c.name && c.kana) terms.push({ surface: c.name, ruby: c.kana });
  }
  for (const t of await byWork<WorldTermRow>("terms", workId)) {
    if (t.term && t.reading) terms.push({ surface: t.term, ruby: t.reading });
  }
  return terms;
}

// ---- 人物・世界観・表現・設定資料の生成 ----
function buildCharacter(workId: string, body: any, base?: CharacterRow): CharacterRow {
  return {
    id: base?.id ?? uid(),
    workId,
    name: str(body?.name, base?.name ?? ""),
    kana: str(body?.kana, base?.kana ?? ""),
    aliases: body?.aliases !== undefined ? strArray(body.aliases) : base?.aliases ?? [],
    color: body?.color !== undefined ? (typeof body.color === "string" ? body.color : null) : base?.color ?? null,
    role: str(body?.role, base?.role ?? ""),
    age: str(body?.age, base?.age ?? ""),
    appearance: str(body?.appearance, base?.appearance ?? ""),
    personality: str(body?.personality, base?.personality ?? ""),
    background: str(body?.background, base?.background ?? ""),
    notes: str(body?.notes, base?.notes ?? ""),
    isActive: typeof body?.isActive === "boolean" ? body.isActive : base?.isActive ?? true,
    createdAt: base?.createdAt ?? now(),
    updatedAt: now(),
  };
}
function buildTerm(workId: string, body: any, base?: WorldTermRow): WorldTermRow {
  return {
    id: base?.id ?? uid(), workId,
    term: str(body?.term, base?.term ?? ""),
    reading: str(body?.reading, base?.reading ?? ""),
    category: str(body?.category, base?.category ?? ""),
    description: str(body?.description, base?.description ?? ""),
    notes: str(body?.notes, base?.notes ?? ""),
    createdAt: base?.createdAt ?? now(), updatedAt: now(),
  };
}
async function buildTimeline(workId: string, body: any, base?: TimelinePointRow): Promise<TimelinePointRow> {
  let sortKey = base?.sortKey ?? str(body?.sortKey);
  if (!sortKey) {
    const existing = await byWork<TimelinePointRow>("timeline", workId);
    const max = existing.reduce((m, t) => Math.max(m, Number.parseInt(t.sortKey, 10) || 0), 0);
    sortKey = String(max + 1).padStart(8, "0");
  }
  return {
    id: base?.id ?? uid(), workId,
    title: str(body?.title, base?.title ?? ""),
    dateLabel: str(body?.dateLabel, base?.dateLabel ?? ""),
    description: str(body?.description, base?.description ?? ""),
    sortKey,
    createdAt: base?.createdAt ?? now(), updatedAt: now(),
  };
}
function buildExpression(workId: string, body: any, base?: ExpressionRow): ExpressionRow {
  const type = ["metaphor", "emotion", "scene", "action", "other"].includes(body?.type)
    ? body.type
    : base?.type ?? "other";
  return {
    id: base?.id ?? uid(), workId,
    text: str(body?.text, base?.text ?? ""),
    type,
    intensity: typeof body?.intensity === "number" ? body.intensity : base?.intensity ?? 3,
    emotionTags: body?.emotionTags !== undefined ? strArray(body.emotionTags) : base?.emotionTags ?? [],
    sceneTags: body?.sceneTags !== undefined ? strArray(body.sceneTags) : base?.sceneTags ?? [],
    usageConditions: str(body?.usageConditions, base?.usageConditions ?? ""),
    avoidConditions: str(body?.avoidConditions, base?.avoidConditions ?? ""),
    targetCharIds: body?.targetCharIds !== undefined ? strArray(body.targetCharIds) : base?.targetCharIds ?? [],
    sourceMemo: str(body?.sourceMemo, base?.sourceMemo ?? ""),
    isFixed: typeof body?.isFixed === "boolean" ? body.isFixed : base?.isFixed ?? false,
    createdAt: base?.createdAt ?? now(), updatedAt: now(),
    usageCount: base?.usageCount ?? 0,
  };
}
function buildSettingDoc(workId: string, body: any, base?: SettingDocumentRow): SettingDocumentRow {
  return {
    id: base?.id ?? uid(), workId,
    title: str(body?.title, base?.title ?? ""),
    body: str(body?.body, base?.body ?? ""),
    sourceName: str(body?.sourceName, base?.sourceName ?? ""),
    distributedAt: body?.distributedAt !== undefined
      ? (typeof body.distributedAt === "string" ? body.distributedAt : null)
      : base?.distributedAt ?? null,
    createdAt: base?.createdAt ?? now(), updatedAt: now(),
  };
}

// ---- AI文脈 ----
async function workContextText(workId: string): Promise<string> {
  const work = await dbGet<WorkRow>("works", workId);
  const characters = await byWork<CharacterRow>("characters", workId);
  const terms = await byWork<WorldTermRow>("terms", workId);
  const timeline = await byWork<TimelinePointRow>("timeline", workId);
  const documents = await byWork<SettingDocumentRow>("settingsDocs", workId);
  const units = await listUnits(workId);
  const lines: string[] = [];
  if (work) lines.push(`作品: ${work.title}${work.author ? `（${work.author}）` : ""}`);
  if (work?.description) lines.push(`あらすじ: ${work.description}`);
  if (characters.length) {
    lines.push("## 人物");
    for (const c of characters) {
      const parts = [c.name, c.kana && `読み: ${c.kana}`, c.role, c.age, c.appearance, c.personality, c.background, c.notes]
        .filter(Boolean).join(" / ");
      lines.push(`- ${parts}${c.aliases.length ? `（別名: ${c.aliases.join("、")}）` : ""}`);
    }
  }
  if (terms.length) {
    lines.push("## 世界観・用語");
    for (const t of terms) lines.push(`- ${t.term}${t.reading ? `（${t.reading}）` : ""}: ${t.description}`);
  }
  if (timeline.length) {
    lines.push("## 年表");
    for (const t of [...timeline].sort((a, b) => a.sortKey.localeCompare(b.sortKey))) {
      lines.push(`- ${t.dateLabel} ${t.title}: ${t.description}`);
    }
  }
  if (documents.length) {
    lines.push("## 設定資料");
    for (const d of documents) lines.push(`### ${d.title}\n${d.body.slice(0, 2000)}`);
  }
  if (units.length) {
    lines.push("## 話一覧");
    for (const u of units) lines.push(`- ${u.title || "(無題)"}（${u.charCount}字）`);
  }
  return lines.join("\n");
}

const CHAT_SYSTEM = `あなたは日本語小説の執筆を支援する編集者です。作品の設定を踏まえて相談に答えてください。

設定の登録・更新・削除を依頼された場合は、回答の末尾に次の形式のコードフェンスを付けてください。依頼されていない変更は行わないでください。
\`\`\`novellm
{"actions":[{"type":"character.create","name":"名前","kana":"読み","role":"役割","age":"","appearance":"","personality":"","background":"","aliases":[],"notes":""}]}
\`\`\`
使える type: character.create / character.update / character.delete / term.create / term.update / term.delete / timeline.create / timeline.update / timeline.delete / setting.create / setting.update / setting.delete / expression.create / expression.update / expression.delete
update・delete では対象を name（人物）/ term（用語）/ title（年表・設定資料）/ text（表現）で指定してください。最大20件までです。`;

interface ChatActionResult { type: string; label: string; ok: boolean; detail?: string }

function extractChatActions(text: string): { text: string; actions: any[] } {
  const match = text.match(/```(?:novellm|json)\s*([\s\S]*?)```/);
  if (!match) return { text, actions: [] };
  try {
    const parsed = JSON.parse(match[1]) as { actions?: unknown };
    if (!Array.isArray(parsed.actions)) return { text, actions: [] };
    return {
      text: text.replace(match[0], "").trim(),
      actions: parsed.actions.slice(0, 20),
    };
  } catch {
    return { text, actions: [] };
  }
}

async function applyChatActions(workId: string, actions: any[]): Promise<ChatActionResult[]> {
  const results: ChatActionResult[] = [];
  for (const action of actions) {
    const type = str(action?.type);
    try {
      if (type === "character.create") {
        const c = buildCharacter(workId, action);
        if (!c.name) throw new Error("名前がありません");
        await dbPut("characters", c);
        results.push({ type, label: `人物「${c.name}」を追加`, ok: true });
      } else if (type === "character.update" || type === "character.delete") {
        const list = await byWork<CharacterRow>("characters", workId);
        const target = list.find((c) => c.name === action?.name);
        if (!target) throw new Error(`人物「${str(action?.name)}」が見つかりません`);
        if (type === "character.delete") {
          await dbDelete("characters", target.id);
          results.push({ type, label: `人物「${target.name}」を削除`, ok: true });
        } else {
          await dbPut("characters", buildCharacter(workId, action, target));
          results.push({ type, label: `人物「${target.name}」を更新`, ok: true });
        }
      } else if (type === "term.create") {
        const t = buildTerm(workId, action);
        if (!t.term) throw new Error("用語がありません");
        await dbPut("terms", t);
        results.push({ type, label: `用語「${t.term}」を追加`, ok: true });
      } else if (type === "term.update" || type === "term.delete") {
        const list = await byWork<WorldTermRow>("terms", workId);
        const target = list.find((t) => t.term === action?.term);
        if (!target) throw new Error(`用語「${str(action?.term)}」が見つかりません`);
        if (type === "term.delete") {
          await dbDelete("terms", target.id);
          results.push({ type, label: `用語「${target.term}」を削除`, ok: true });
        } else {
          await dbPut("terms", buildTerm(workId, action, target));
          results.push({ type, label: `用語「${target.term}」を更新`, ok: true });
        }
      } else if (type === "timeline.create") {
        const t = await buildTimeline(workId, action);
        if (!t.title) throw new Error("タイトルがありません");
        await dbPut("timeline", t);
        results.push({ type, label: `年表「${t.title}」を追加`, ok: true });
      } else if (type === "timeline.update" || type === "timeline.delete") {
        const list = await byWork<TimelinePointRow>("timeline", workId);
        const target = list.find((t) => t.title === action?.title);
        if (!target) throw new Error(`年表「${str(action?.title)}」が見つかりません`);
        if (type === "timeline.delete") {
          await dbDelete("timeline", target.id);
          results.push({ type, label: `年表「${target.title}」を削除`, ok: true });
        } else {
          await dbPut("timeline", await buildTimeline(workId, action, target));
          results.push({ type, label: `年表「${target.title}」を更新`, ok: true });
        }
      } else if (type === "setting.create") {
        const d = buildSettingDoc(workId, action);
        await dbPut("settingsDocs", d);
        results.push({ type, label: `設定資料「${d.title}」を追加`, ok: true });
      } else if (type === "setting.update" || type === "setting.delete") {
        const list = await byWork<SettingDocumentRow>("settingsDocs", workId);
        const target = list.find((d) => d.title === action?.title);
        if (!target) throw new Error(`設定資料「${str(action?.title)}」が見つかりません`);
        if (type === "setting.delete") {
          await dbDelete("settingsDocs", target.id);
          results.push({ type, label: `設定資料「${target.title}」を削除`, ok: true });
        } else {
          await dbPut("settingsDocs", buildSettingDoc(workId, action, target));
          results.push({ type, label: `設定資料「${target.title}」を更新`, ok: true });
        }
      } else if (type === "expression.create") {
        const e = buildExpression(workId, action);
        if (!e.text) throw new Error("表現がありません");
        await dbPut("expressions", e);
        results.push({ type, label: `表現「${e.text}」を追加`, ok: true });
      } else if (type === "expression.update" || type === "expression.delete") {
        const list = await byWork<ExpressionRow>("expressions", workId);
        const target = list.find((e) => e.text === action?.text);
        if (!target) throw new Error(`表現「${str(action?.text)}」が見つかりません`);
        if (type === "expression.delete") {
          await dbDelete("expressions", target.id);
          results.push({ type, label: `表現「${target.text}」を削除`, ok: true });
        } else {
          await dbPut("expressions", buildExpression(workId, action, target));
          results.push({ type, label: `表現「${target.text}」を更新`, ok: true });
        }
      } else {
        results.push({ type: type || "unknown", label: `未対応の操作: ${type || "(不明)"}`, ok: false, detail: "アプリ版では未対応です" });
      }
    } catch (e) {
      results.push({ type: type || "unknown", label: `操作に失敗: ${type}`, ok: false, detail: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

async function route(method: string, path: string, query: URLSearchParams, body: any): Promise<Response> {
  const seg = path.split("/").filter(Boolean).map(decodeURIComponent);

  // ---- バックアップ ----
  if (seg[1] === "works" && seg[2] === "backup" && seg.length === 3) {
    if (method === "GET") return json(await exportBackup());
    if (method === "POST") {
      const mode = body?.mode === "overwrite" ? "overwrite" : "new";
      const backup = body?.backup ?? body;
      try {
        return json(await importBackup(backup, mode));
      } catch (e) {
        return err(e instanceof Error ? e.message : "復元に失敗しました");
      }
    }
  }

  // ---- AI設定 / BYOK ----
  if (seg[1] === "ai" && seg[2] === "settings") {
    if (method === "GET" || method === "PUT" || method === "POST") {
      return json({
        mode: "byok",
        usage: { textTokens: 0, imageCount: 0 },
        limits: { textTokensPerMonth: 0, imageCountPerMonth: 0 },
      });
    }
  }
  if (seg[1] === "byok" && seg[2] === "providers") {
    if (method === "GET") {
      const settings = loadAiSettings();
      const providers = aiConfigured(settings)
        ? [{
            id: "app-byok",
            provider: settings.presetId,
            label: providerLabel(settings),
            baseUrl: settings.baseUrl,
            model: settings.model,
            protocol: settings.protocol === "anthropic_messages" ? "anthropic_messages" : "openai_chat",
            kind: "text",
            keyMask: settings.protocol === "opencode_local" ? "キー不要" : "端末内に保存済み",
            updatedAt: now(),
          }]
        : [];
      return json({ providers });
    }
    if (method === "POST") {
      // Web版ProviderSettings互換: 単一設定として novellm.settings へ保存する
      const current = loadAiSettings();
      saveAiSettings({
        presetId: str(body?.provider, current.presetId),
        baseUrl: str(body?.baseUrl, current.baseUrl),
        apiKey: typeof body?.apiKey === "string" && body.apiKey ? body.apiKey : current.apiKey,
        model: str(body?.model, current.model),
        protocol: body?.protocol === "anthropic_messages" ? "anthropic_messages" : "openai_chat",
      });
      return json({ ok: true });
    }
    if (method === "DELETE" && seg[3]) {
      const current = loadAiSettings();
      saveAiSettings({ ...current, apiKey: "" });
      return json({ ok: true });
    }
  }
  if (seg[1] === "byok" && (seg[2] === "test" || seg[2] === "models") && method === "POST") {
    try {
      const models = await fetchModels();
      return json({ ok: true, models });
    } catch (e) {
      return err(e instanceof Error ? e.message : "接続確認に失敗しました", 502);
    }
  }

  // ---- AI実行 ----
  if (seg[1] === "ai" && method === "POST") {
    try {
      if (seg[2] === "image") return err("画像生成はアプリ版では未対応です", 501);
      if (seg[2] === "chat") {
        const workId = str(body?.workId);
        const context = workId ? await workContextText(workId) : "";
        const history: AiMessage[] = Array.isArray(body?.history)
          ? body.history
              .filter((h: any) => h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string")
              .slice(-20)
              .map((h: any) => ({ role: h.role, content: h.content }))
          : [];
        const raw = await callAi([
          { role: "system", content: `${CHAT_SYSTEM}\n\n# 作品の設定\n${context || "(設定はまだありません)"}` },
          ...history,
          { role: "user", content: str(body?.message) },
        ]);
        const { text, actions } = extractChatActions(raw);
        const results = workId && actions.length ? await applyChatActions(workId, actions) : [];
        return json({ text: text || raw, actions: results });
      }
      if (seg[2] === "assist") {
        return json(await aiAssist(str(body?.text), str(body?.instruction, "文章を整えて")));
      }
      if (seg[2] === "generate") {
        const unit = body?.unitId ? await dbGet<UnitRecord>("units", str(body.unitId)) : undefined;
        const doc = unit ? await dbGet<DocRecord>("docs", unit.id) : undefined;
        const context = (doc?.plainText ?? "").slice(-4000);
        let characters = "";
        let world = "";
        if (unit && body?.useContext !== false) {
          characters = (await byWork<CharacterRow>("characters", unit.workId))
            .map((c) => `- ${c.name}${c.kana ? `（${c.kana}）` : ""}${c.role ? `: ${c.role}` : ""}`).join("\n");
          world = (await byWork<WorldTermRow>("terms", unit.workId))
            .map((t) => `- ${t.term}${t.reading ? `（${t.reading}）` : ""}: ${t.description}`).join("\n");
        }
        const text = await aiGenerate(context, str(body?.instruction, "直前の本文から自然につながる続きを書いて"), {
          mode: body?.mode === "scene" ? "scene" : "continue",
          length: ["short", "normal", "long"].includes(body?.length) ? body.length : "normal",
          characters, world,
        });
        return json({ text });
      }
      if (seg[2] === "proofread" || seg[2] === "consistency") {
        const unit = body?.unitId ? await dbGet<UnitRecord>("units", str(body.unitId)) : undefined;
        if (!unit) return err("話が見つかりません", 404);
        const doc = await dbGet<DocRecord>("docs", unit.id);
        const plain = doc?.plainText ?? "";
        if (!plain) return json({ findings: [] });
        if (seg[2] === "proofread") return json({ findings: await aiProofread(plain) });
        const profiles = (await byWork<CharacterRow>("characters", unit.workId))
          .map((c) => `- ${c.name}${c.kana ? `（${c.kana}）` : ""} / ${[c.role, c.age, c.appearance, c.personality, c.background].filter(Boolean).join(" / ")}`)
          .join("\n");
        return json({ findings: await aiConsistency(profiles || "(人物設定なし)", plain) });
      }
      if (seg[2] === "distribute" && seg.length === 3) {
        const workId = str(body?.workId);
        const document = body?.documentId
          ? await dbGet<SettingDocumentRow>("settingsDocs", str(body.documentId))
          : undefined;
        if (!document) return err("設定資料が見つかりません", 404);
        const offset = typeof body?.offset === "number" ? Math.max(0, body.offset) : 0;
        const chunkSize = typeof body?.chunkSize === "number" && body.chunkSize > 0 ? body.chunkSize : 3000;
        const chunk = document.body.slice(offset, offset + chunkSize);
        const existing = workId ? await workContextText(workId) : "";
        const plan = chunk.trim()
          ? await aiDistributeChunk(existing, chunk)
          : { characters: [], worldTerms: [], timeline: [], expressions: [] };
        const normalized = {
          characters: Array.isArray(plan.characters) ? plan.characters : [],
          worldTerms: Array.isArray(plan.worldTerms) ? plan.worldTerms : [],
          timeline: Array.isArray(plan.timeline) ? plan.timeline : [],
          expressions: Array.isArray(plan.expressions) ? plan.expressions : [],
        };
        const nextOffset = offset + chunkSize;
        return json({
          plan: normalized,
          hasMore: nextOffset < document.body.length,
          nextOffset,
        });
      }
      if (seg[2] === "distribute" && seg[3] === "apply") {
        const workId = str(body?.workId);
        const plan = body?.plan ?? {};
        const counts = { characters: 0, worldTerms: 0, timeline: 0, expressions: 0, skipped: 0 };
        const existingChars = await byWork<CharacterRow>("characters", workId);
        for (const raw of Array.isArray(plan.characters) ? plan.characters : []) {
          if (!str(raw?.name) || existingChars.some((c) => c.name === raw.name)) { counts.skipped++; continue; }
          await dbPut("characters", buildCharacter(workId, raw));
          counts.characters++;
        }
        const existingTerms = await byWork<WorldTermRow>("terms", workId);
        for (const raw of Array.isArray(plan.worldTerms) ? plan.worldTerms : []) {
          if (!str(raw?.term) || existingTerms.some((t) => t.term === raw.term)) { counts.skipped++; continue; }
          await dbPut("terms", buildTerm(workId, raw));
          counts.worldTerms++;
        }
        const existingTimeline = await byWork<TimelinePointRow>("timeline", workId);
        for (const raw of Array.isArray(plan.timeline) ? plan.timeline : []) {
          if (!str(raw?.title) || existingTimeline.some((t) => t.title === raw.title)) { counts.skipped++; continue; }
          await dbPut("timeline", await buildTimeline(workId, raw));
          counts.timeline++;
        }
        const existingExpr = await byWork<ExpressionRow>("expressions", workId);
        for (const raw of Array.isArray(plan.expressions) ? plan.expressions : []) {
          if (!str(raw?.text) || existingExpr.some((e) => e.text === raw.text)) { counts.skipped++; continue; }
          await dbPut("expressions", buildExpression(workId, raw));
          counts.expressions++;
        }
        if (body?.documentId) {
          const document = await dbGet<SettingDocumentRow>("settingsDocs", str(body.documentId));
          if (document) {
            document.distributedAt = now();
            document.updatedAt = now();
            await dbPut("settingsDocs", document);
          }
        }
        return json({ counts });
      }
    } catch (e) {
      return err(e instanceof Error ? e.message : "AI呼び出しに失敗しました", 502);
    }
  }

  // ---- 作品 ----
  if (seg[1] === "works" && seg.length === 2) {
    if (method === "GET") return json({ works: await listWorks() });
    if (method === "POST") {
      const work: WorkRow = {
        id: uid(), title: String(body?.title ?? "無題の作品"), author: String(body?.author ?? ""),
        description: "", visibility: "private", publicSlug: null, publishedAt: null,
        showProvenance: false, genre: "", lengthType: "long", tags: [], status: "serializing",
        createdAt: now(), updatedAt: now(),
      };
      await dbPut("works", work);
      return json({ work }, 201);
    }
  }
  if (seg[1] === "works" && seg.length >= 3) {
    const workId = seg[2];
    const work = await dbGet<WorkRow>("works", workId);
    if (seg.length === 3 && method === "DELETE") {
      if (!work) return err("作品が見つかりません", 404);
      await deleteWorkCascade(workId);
      return json({ ok: true });
    }
    if (!work) return err("作品が見つかりません", 404);
    const sub = seg[3];

    if (sub === "units" && seg.length === 4) {
      if (method === "GET") return json({ units: (await listUnits(workId)).map(stripUnit) });
      if (method === "POST") {
        const siblings = await listUnits(workId);
        const unit: UnitRecord = {
          id: uid(), workId, parentId: body?.parentId ?? null,
          kind: body?.kind ?? "episode", title: String(body?.title ?? ""),
          sortKey: String(siblings.length + 1).padStart(8, "0"),
          charCount: 0, docExists: false, visibility: "private",
          publishedAt: null, publishAt: null, updatedAt: now(),
        };
        await dbPut("units", unit);
        return json({ unit: stripUnit(unit) }, 201);
      }
    }
    if (sub === "layout") {
      if (method === "GET") {
        const rec = await dbGet<LayoutRecord>("layouts", workId);
        return json({ layout: rec?.layout ?? null });
      }
      if (method === "PUT") {
        await dbPut("layouts", { id: workId, layout: body?.layout ?? null });
        return json({ ok: true });
      }
    }
    if (sub === "characters" && seg.length === 4) {
      if (method === "GET") {
        const characters = (await byWork<CharacterRow>("characters", workId))
          .sort((a, b) => a.name.localeCompare(b.name, "ja"));
        return json({ characters });
      }
      if (method === "POST") {
        const character = buildCharacter(workId, body);
        if (!character.name) return err("名前が必要です");
        await dbPut("characters", character);
        return json({ character }, 201);
      }
    }
    if (sub === "world" && seg[4] === "terms" && seg.length === 5) {
      if (method === "GET") {
        const terms = (await byWork<WorldTermRow>("terms", workId))
          .sort((a, b) => a.term.localeCompare(b.term, "ja"));
        return json({ terms });
      }
      if (method === "POST") {
        const term = buildTerm(workId, body);
        if (!term.term) return err("用語が必要です");
        await dbPut("terms", term);
        return json({ term }, 201);
      }
    }
    if (sub === "world" && seg[4] === "timeline" && seg.length === 5) {
      if (method === "GET") {
        const timeline = (await byWork<TimelinePointRow>("timeline", workId))
          .sort((a, b) => a.sortKey.localeCompare(b.sortKey));
        return json({ timeline });
      }
      if (method === "POST") {
        const point = await buildTimeline(workId, body);
        if (!point.title) return err("タイトルが必要です");
        await dbPut("timeline", point);
        return json({ point }, 201);
      }
    }
    if (sub === "expressions" && seg.length === 4) {
      if (method === "GET") {
        const expressions = await byWork<ExpressionRow>("expressions", workId);
        return json({ expressions });
      }
      if (method === "POST") {
        const expression = buildExpression(workId, body);
        if (!expression.text) return err("表現が必要です");
        await dbPut("expressions", expression);
        return json({ expression }, 201);
      }
    }
    if (sub === "settings-docs" && seg.length === 4) {
      if (method === "GET") {
        const documents = (await byWork<SettingDocumentRow>("settingsDocs", workId))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return json({ documents });
      }
      if (method === "POST") {
        const document = buildSettingDoc(workId, body);
        await dbPut("settingsDocs", document);
        return json({ document }, 201);
      }
    }
    if (sub === "chat-history" && seg.length === 4) {
      if (method === "GET") {
        const rec = await dbGet<ChatHistoryRecord>("chatHistory", workId);
        return json({ messages: rec?.messages ?? [] });
      }
      if (method === "PUT") {
        const messages = Array.isArray(body?.messages) ? body.messages.slice(-100) : [];
        await dbPut("chatHistory", { id: workId, messages, updatedAt: now() } satisfies ChatHistoryRecord);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        await dbDelete("chatHistory", workId);
        return json({ ok: true });
      }
    }
    if (sub === "dialogue") {
      return routeDialogue(method, seg, workId, body);
    }
    if (sub === "ai-backups") {
      return err("自動バックアップ復元はアプリ版では未対応です", 501);
    }
    if (sub === "provenance" && method === "GET") return err("アプリ版では未対応です", 501);
    if (sub === "publishing" && method === "PUT") {
      Object.assign(work, {
        description: body?.description ?? work.description,
        genre: body?.genre ?? work.genre,
        lengthType: body?.lengthType ?? work.lengthType,
        tags: Array.isArray(body?.tags) ? body.tags : work.tags,
        status: body?.status ?? work.status,
        visibility: "private",
        updatedAt: now(),
      });
      await dbPut("works", work);
      return json({ work });
    }
  }

  // ---- 個別エンティティ ----
  if (seg[1] === "characters" && seg.length === 3) {
    const target = await dbGet<CharacterRow>("characters", seg[2]);
    if (!target) return err("人物が見つかりません", 404);
    if (method === "PATCH") {
      const character = buildCharacter(target.workId, body, target);
      await dbPut("characters", character);
      return json({ character });
    }
    if (method === "DELETE") {
      await dbDelete("characters", target.id);
      return json({ ok: true });
    }
  }
  if (seg[1] === "world" && seg[2] === "terms" && seg.length === 4) {
    const target = await dbGet<WorldTermRow>("terms", seg[3]);
    if (!target) return err("用語が見つかりません", 404);
    if (method === "PATCH") {
      const term = buildTerm(target.workId, body, target);
      await dbPut("terms", term);
      return json({ term });
    }
    if (method === "DELETE") {
      await dbDelete("terms", target.id);
      return json({ ok: true });
    }
  }
  if (seg[1] === "world" && seg[2] === "timeline" && seg.length === 4) {
    const target = await dbGet<TimelinePointRow>("timeline", seg[3]);
    if (!target) return err("年表項目が見つかりません", 404);
    if (method === "PATCH") {
      const point = await buildTimeline(target.workId, body, target);
      await dbPut("timeline", point);
      return json({ point });
    }
    if (method === "DELETE") {
      await dbDelete("timeline", target.id);
      return json({ ok: true });
    }
  }
  if (seg[1] === "expressions" && seg.length >= 3) {
    const target = await dbGet<ExpressionRow>("expressions", seg[2]);
    if (!target) return err("表現が見つかりません", 404);
    if (seg.length === 3 && method === "PATCH") {
      const expression = buildExpression(target.workId, body, target);
      await dbPut("expressions", expression);
      return json({ expression });
    }
    if (seg.length === 3 && method === "DELETE") {
      await dbDelete("expressions", target.id);
      return json({ ok: true });
    }
    if (seg[3] === "usage" && method === "POST") {
      target.usageCount = (target.usageCount ?? 0) + 1;
      target.updatedAt = now();
      await dbPut("expressions", target);
      await dbPut("expressionUsage", {
        id: uid(), expressionId: target.id, workId: target.workId,
        unitId: typeof body?.unitId === "string" ? body.unitId : null,
        note: str(body?.note), createdAt: now(),
      } satisfies ExpressionUsageRecord);
      return json({ ok: true, expression: target });
    }
  }
  if (seg[1] === "settings-docs" && seg.length === 3) {
    const target = await dbGet<SettingDocumentRow>("settingsDocs", seg[2]);
    if (!target) return err("設定資料が見つかりません", 404);
    if (method === "PATCH") {
      const document = buildSettingDoc(target.workId, body, target);
      await dbPut("settingsDocs", document);
      return json({ document });
    }
    if (method === "DELETE") {
      await dbDelete("settingsDocs", target.id);
      return json({ ok: true });
    }
  }
  if (seg[1] === "images") {
    return err("画像はアプリ版では未対応です", 501);
  }

  // ---- 話 ----
  if (seg[1] === "units" && seg.length >= 3) {
    const unitId = seg[2];
    const unit = await dbGet<UnitRecord>("units", unitId);
    if (seg.length === 3) {
      if (!unit) return err("話が見つかりません", 404);
      if (method === "PATCH") {
        if (typeof body?.title === "string") unit.title = body.title;
        if (body?.visibility === "private" || body?.visibility === "public") unit.visibility = body.visibility;
        if ("publishAt" in (body ?? {})) unit.publishAt = body.publishAt ?? null;
        unit.updatedAt = now();
        await dbPut("units", unit);
        return json({ unit: stripUnit(unit) });
      }
      if (method === "DELETE") {
        await dbDelete("docs", unitId);
        await dbDeleteWhere<RevisionRecord>("revisions", (r) => r.unitId === unitId);
        await dbDelete("units", unitId);
        return json({ ok: true });
      }
    }
    if (seg[3] === "doc") {
      if (method === "GET") {
        const doc = await dbGet<DocRecord>("docs", unitId);
        if (!doc) return json({ doc: null });
        const { id: _id, ...state } = doc;
        return json({ doc: state });
      }
      if (method === "PUT") {
        if (typeof body?.docJson !== "string") return err("docJson が必要です");
        return json({ doc: await saveDoc(unitId, body.docJson, String(body?.reason ?? "auto")) });
      }
    }
    if (seg[3] === "revisions" && seg.length === 4 && method === "GET") {
      const revs = (await dbAll<RevisionRecord>("revisions"))
        .filter((r) => r.unitId === unitId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ unitId: _u, docJson: _d, plainText: _p, ...row }) => row);
      return json({ revisions: revs });
    }
    if (seg[3] === "revisions" && seg[5] === "restore" && method === "POST") {
      const rev = await dbGet<RevisionRecord>("revisions", seg[4]);
      if (!rev || rev.unitId !== unitId) return err("履歴が見つかりません", 404);
      return json({ doc: await saveDoc(unitId, rev.docJson, "restore") });
    }
  }

  // ---- ルビ辞書 ----
  if (seg[1] === "ruby-presets") {
    if (seg.length === 2 && method === "GET") {
      const workId = query.get("workId");
      return json({ presets: await listRubyPresets(workId) });
    }
    if (seg.length === 2 && method === "POST") {
      await ensureRubyPresets();
      const preset: RubyPreset = {
        id: uid(),
        workId: typeof body?.workId === "string" ? body.workId : null,
        name: str(body?.name, "新しいプリセット"),
        rubyStyle: body?.rubyStyle ?? "kanji",
        emphStyle: body?.emphStyle ?? "dot",
        rules: body?.rules ?? { dictionary: [], emphWords: [], maxRubyLength: 12 },
      };
      await dbPut("rubyPresets", preset);
      return json({ preset }, 201);
    }
    if (seg[2] === "apply" && method === "POST") {
      const workId = typeof body?.workId === "string" ? body.workId : null;
      const presets = await listRubyPresets(workId);
      const preset = presets.find((p) => p.id === body?.presetId) ?? presets[0];
      if (!preset) return err("プリセットが見つかりません", 404);
      if (preset.workId !== null && workId !== null && preset.workId !== workId) {
        return err("このプリセットは別の作品専用です", 400);
      }
      const extra: RubyRuleEntry[] = [
        ...(await rubyExtraTerms(workId)),
        ...(Array.isArray(body?.extraTerms) ? body.extraTerms : []),
      ];
      const segments = Array.isArray(body?.segments)
        ? annotateSegments(body.segments, preset, extra)
        : annotateSegments([{ text: str(body?.text) }], preset, extra);
      return json({
        segments,
        preset: { id: preset.id, name: preset.name },
        extraTermCount: extra.length,
      });
    }
    if (seg.length === 3) {
      const target = await dbGet<RubyPreset>("rubyPresets", seg[2]);
      if (!target) return err("プリセットが見つかりません", 404);
      if (method === "PATCH") {
        const preset: RubyPreset = {
          ...target,
          name: str(body?.name, target.name),
          workId: body?.workId !== undefined ? (typeof body.workId === "string" ? body.workId : null) : target.workId,
          rubyStyle: body?.rubyStyle ?? target.rubyStyle,
          emphStyle: body?.emphStyle ?? target.emphStyle,
          rules: body?.rules ?? target.rules,
        };
        await dbPut("rubyPresets", preset);
        return json({ preset });
      }
      if (method === "DELETE") {
        await dbDelete("rubyPresets", target.id);
        return json({ ok: true });
      }
    }
  }

  return err("アプリ版では未対応の機能です", 501);
}

// ---- 対話シミュレーター ----
async function routeDialogue(method: string, seg: string[], workId: string, body: any): Promise<Response> {
  // POST /api/works/:id/dialogue
  if (seg.length === 4 && method === "POST") {
    const characterIds = strArray(body?.characterIds).slice(0, 6);
    const all = await byWork<CharacterRow>("characters", workId);
    const characters = characterIds
      .map((id) => all.find((c) => c.id === id))
      .filter((c): c is CharacterRow => Boolean(c));
    if (characters.length < 2) return err("人物を2人以上選んでください");
    const turns = Math.min(30, Math.max(2, typeof body?.turns === "number" ? body.turns : 10));
    const situation = str(body?.situation);
    const direction = str(body?.direction);
    const existing = typeof body?.sessionId === "string"
      ? await dbGet<DialogueSession>("dialogueSessions", body.sessionId)
      : undefined;

    const profiles = characters
      .map((c) => `- ${c.name}${c.kana ? `（${c.kana}）` : ""}: ${[c.role, c.age, c.appearance, c.personality, c.background].filter(Boolean).join(" / ")}`)
      .join("\n");
    const previous = existing?.lines.slice(-60)
      .map((l) => (l.speakerId ? `${l.name}：${l.text}` : l.text)).join("\n");
    const system = `あなたは日本語小説の会話シミュレーターです。指定された人物同士の会話を生成してください。
- 出力は「名前：セリフ」を1行に1発言。地の文は（括弧）で囲んだ行だけにしてください。
- 人物設定を根拠にし、設定にない事実を発明しないでください。
- ${turns}発言前後で書いてください。`;
    const user = `# 人物\n${profiles}\n\n# 状況\n${situation || "(指定なし)"}${direction ? `\n\n# 展開の指示\n${direction}` : ""}${previous ? `\n\n# これまでの会話（続きを書く）\n${previous}` : ""}`;
    let raw: string;
    try {
      raw = await callAi([
        { role: "system", content: system },
        { role: "user", content: user },
      ], 8192);
    } catch (e) {
      return err(e instanceof Error ? e.message : "対話生成に失敗しました", 502);
    }
    const addedLines: DialogueLine[] = [];
    for (const line of raw.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const m = line.match(/^(.{1,30})[：:]\s*(.+)$/);
      const speaker = m ? characters.find((c) => c.name === m[1].trim()) : undefined;
      if (m && speaker) {
        addedLines.push({ speakerId: speaker.id, name: speaker.name, text: m[2].trim() });
      } else {
        addedLines.push({ speakerId: null, name: "", text: line });
      }
    }
    const session: DialogueSession = existing && existing.workId === workId
      ? {
          ...existing,
          characterIds,
          situation: situation || existing.situation,
          lines: [...existing.lines, ...addedLines].slice(-600),
          updatedAt: now(),
        }
      : {
          id: uid(), workId,
          title: situation.slice(0, 40) || characters.map((c) => c.name).join("×"),
          characterIds, situation,
          lines: addedLines.slice(-600),
          createdAt: now(), updatedAt: now(),
        };
    await dbPut("dialogueSessions", session);
    const settings = loadAiSettings();
    return json({ session, addedLines, provider: providerLabel(settings), model: settings.model });
  }
  // POST /api/works/:id/dialogue/:sessionId/document
  if (seg.length === 6 && seg[5] === "document" && method === "POST") {
    const session = await dbGet<DialogueSession>("dialogueSessions", seg[4]);
    if (!session || session.workId !== workId) return err("セッションが見つかりません", 404);
    const text = session.lines
      .map((l) => (l.speakerId ? `${l.name}：${l.text}` : l.text)).join("\n");
    const document = buildSettingDoc(workId, {
      title: `対話: ${session.title}`,
      body: text,
      sourceName: "対話シミュレーター",
    });
    await dbPut("settingsDocs", document);
    return json({ document }, 201);
  }
  // DELETE /api/works/:id/dialogue/:sessionId
  if (seg.length === 5 && method === "DELETE") {
    const session = await dbGet<DialogueSession>("dialogueSessions", seg[4]);
    if (!session || session.workId !== workId) return err("セッションが見つかりません", 404);
    await dbDelete("dialogueSessions", session.id);
    return json({ ok: true });
  }
  return err("アプリ版では未対応の機能です", 501);
}

let installed = false;
export function installLocalApi(): void {
  if (installed) return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let parsed: URL;
    try {
      parsed = new URL(url, window.location.href);
    } catch {
      return original(input as any, init);
    }
    if (!parsed.pathname.startsWith("/api/")) return original(input as any, init);
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    let body: any = null;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = null; }
    }
    try {
      return await route(method, parsed.pathname, parsed.searchParams, body);
    } catch (e) {
      return err(e instanceof Error ? e.message : "ローカル保存でエラーが発生しました", 500);
    }
  };
}

// ---- 旧アプリUIデータ移行（一方向・旧キー保持） ----
interface LegacyEpisode { id?: string; title?: string; body?: string; updatedAt?: number }
interface LegacyWork { id?: string; title?: string; memo?: string; episodes?: LegacyEpisode[]; updatedAt?: number }

export function bodyToDocJson(body: string): string {
  const lines = (body ?? "").split("\n");
  const content = lines.map((line) =>
    line === ""
      ? { type: "paragraph" }
      : { type: "paragraph", content: [{ type: "text", text: line }] },
  );
  return JSON.stringify({ type: "doc", content: content.length ? content : [{ type: "paragraph" }] });
}

export async function migrateLegacyData(): Promise<{ works: number; units: number }> {
  const flag = await dbGet<{ id: string }>("meta", "legacy-migrated");
  if (flag) return { works: 0, units: 0 };
  let legacy: LegacyWork[] = [];
  try {
    const raw = localStorage.getItem("novellm.works");
    if (raw) legacy = JSON.parse(raw) as LegacyWork[];
  } catch { legacy = []; }
  let works = 0, units = 0;
  if (Array.isArray(legacy)) {
    for (const lw of legacy) {
      const workId = typeof lw.id === "string" && lw.id ? lw.id : uid();
      if (await dbGet("works", workId)) continue;
      const ts = lw.updatedAt ? new Date(lw.updatedAt).toISOString() : now();
      const work: WorkRow = {
        id: workId, title: lw.title || "無題の作品", author: "", description: lw.memo ?? "",
        visibility: "private", publicSlug: null, publishedAt: null, showProvenance: false,
        genre: "", lengthType: "long", tags: [], status: "serializing", createdAt: ts, updatedAt: ts,
      };
      await dbPut("works", work);
      works++;
      const episodes = Array.isArray(lw.episodes) ? lw.episodes : [];
      for (let i = 0; i < episodes.length; i++) {
        const ep = episodes[i];
        const unitId = typeof ep.id === "string" && ep.id ? ep.id : uid();
        if (await dbGet("units", unitId)) continue;
        const body = ep.body ?? "";
        const unit: UnitRecord = {
          id: unitId, workId, parentId: null, kind: "episode",
          title: ep.title || `第${i + 1}話`, sortKey: String(i + 1).padStart(8, "0"),
          charCount: countChars(body), docExists: body !== "", visibility: "private",
          publishedAt: null, publishAt: null,
          updatedAt: ep.updatedAt ? new Date(ep.updatedAt).toISOString() : ts,
        };
        await dbPut("units", unit);
        await dbPut("docs", {
          id: unitId, docJson: bodyToDocJson(body), plainText: body,
          charCount: countChars(body), updatedAt: unit.updatedAt,
        } satisfies DocRecord);
        units++;
      }
    }
  }
  await dbPut("meta", { id: "legacy-migrated", at: now(), works, units } as any);
  return { works, units };
}

// ---- 画面用初期データ ----
export async function loadWorksList(): Promise<WorkRow[]> { return listWorks(); }

export async function loadWorkPage(workId: string) {
  const work = await dbGet<WorkRow>("works", workId);
  if (!work) return null;
  const units = (await listUnits(workId)).map(stripUnit);
  const first = units[0] ?? null;
  let initialDoc: DocState | null = null;
  if (first) {
    const doc = await dbGet<DocRecord>("docs", first.id);
    if (doc) { const { id: _id, ...state } = doc; initialDoc = state; }
  }
  return { work, units, initialDoc, initialUnitId: first?.id ?? null };
}

export async function loadWorkShell(workId: string): Promise<WorkRow | null> {
  return (await dbGet<WorkRow>("works", workId)) ?? null;
}

export async function loadChatPage(workId: string) {
  const work = await dbGet<WorkRow>("works", workId);
  if (!work) return null;
  const [units, characters, terms, timeline, documents, history] = await Promise.all([
    listUnits(workId),
    byWork<CharacterRow>("characters", workId),
    byWork<WorldTermRow>("terms", workId),
    byWork<TimelinePointRow>("timeline", workId),
    byWork<SettingDocumentRow>("settingsDocs", workId),
    dbGet<ChatHistoryRecord>("chatHistory", workId),
  ]);
  return {
    work,
    units: units.map(stripUnit),
    characters: characters.sort((a, b) => a.name.localeCompare(b.name, "ja")),
    terms: terms.sort((a, b) => a.term.localeCompare(b.term, "ja")),
    timeline: timeline.sort((a, b) => a.sortKey.localeCompare(b.sortKey)),
    documents: documents.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    initialMessages: (history?.messages ?? []) as any[],
  };
}

export async function loadCharactersPage(workId: string) {
  const characters = (await byWork<CharacterRow>("characters", workId))
    .sort((a, b) => a.name.localeCompare(b.name, "ja"));
  return { characters };
}

export async function loadWorldPage(workId: string) {
  const [terms, timeline] = await Promise.all([
    byWork<WorldTermRow>("terms", workId),
    byWork<TimelinePointRow>("timeline", workId),
  ]);
  return {
    terms: terms.sort((a, b) => a.term.localeCompare(b.term, "ja")),
    timeline: timeline.sort((a, b) => a.sortKey.localeCompare(b.sortKey)),
  };
}

export async function loadExpressionsPage(workId: string) {
  const [units, expressions] = await Promise.all([
    listUnits(workId),
    byWork<ExpressionRow>("expressions", workId),
  ]);
  return { units: units.map(stripUnit), expressions };
}

export async function loadRubyPage(workId: string) {
  return { presets: await listRubyPresets(workId) };
}

export async function loadSettingsDocsPage(workId: string) {
  const documents = (await byWork<SettingDocumentRow>("settingsDocs", workId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { documents };
}

export async function loadDialoguePage(workId: string) {
  const [characters, sessions] = await Promise.all([
    byWork<CharacterRow>("characters", workId),
    byWork<DialogueSession>("dialogueSessions", workId),
  ]);
  return {
    characters: characters.sort((a, b) => a.name.localeCompare(b.name, "ja")),
    sessions: sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  };
}
