// バックアップ書き出し/復元。形式はWeb版 version 1（lib/works/backup.ts）と互換。
// 復元ではIDを採番し直し、unitの親子関係とsortKeyを維持する。
// mode "overwrite": バックアップ内の作品IDが既存作品と一致すれば中身を置き換える。
import { dbAll, dbDelete, dbDeleteWhere, dbGet, dbPut } from "./db";
import { countChars, docToPlainText, type PMNode } from "@/lib/docText";
import type { UnitRow, WorkRow } from "@/lib/works/types";
import type { CharacterRow } from "@/lib/characters/types";
import type { TimelinePointRow, WorldTermRow } from "@/lib/world/types";
import type { ExpressionRow } from "@/lib/expressions/types";
import type { SettingDocumentRow } from "@/lib/settings/types";
import type { RubyPreset } from "@/lib/ruby/types";

interface UnitRecord extends UnitRow { workId: string }
interface DocRecord { id: string; docJson: string; plainText: string; charCount: number; updatedAt: string }
interface RevisionRecord { id: string; unitId: string; reason: string; charCount: number; createdAt: string; docJson: string; plainText: string }

const now = () => new Date().toISOString();
const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
function strArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v) as unknown;
      if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === "string");
    } catch { /* 文字列そのままは空扱い */ }
  }
  return [];
}

export function backupFileName(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `novellm-backup-all-${stamp}.json`;
}

export async function exportBackup(): Promise<unknown> {
  const works = (await dbAll<WorkRow>("works")).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const bundles = [];
  for (const work of works) {
    const units = (await dbAll<UnitRecord>("units"))
      .filter((u) => u.workId === work.id)
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    const docs: unknown[] = [];
    const revisions: unknown[] = [];
    for (const unit of units) {
      const doc = await dbGet<DocRecord>("docs", unit.id);
      if (doc) {
        docs.push({ unitId: unit.id, docJson: doc.docJson, plainText: doc.plainText, charCount: doc.charCount, updatedAt: doc.updatedAt });
      }
      const revs = (await dbAll<RevisionRecord>("revisions")).filter((r) => r.unitId === unit.id);
      for (const rev of revs) {
        revisions.push({ unitId: unit.id, docJson: rev.docJson, plainText: rev.plainText, charCount: rev.charCount, reason: rev.reason, createdAt: rev.createdAt });
      }
    }
    const characters = (await dbAll<CharacterRow>("characters")).filter((c) => c.workId === work.id);
    const worldTerms = (await dbAll<WorldTermRow>("terms")).filter((t) => t.workId === work.id);
    const timelinePoints = (await dbAll<TimelinePointRow>("timeline")).filter((t) => t.workId === work.id);
    const expressions = (await dbAll<ExpressionRow>("expressions")).filter((e) => e.workId === work.id);
    const settingDocuments = (await dbAll<SettingDocumentRow>("settingsDocs")).filter((d) => d.workId === work.id);
    const rubyPresets = (await dbAll<RubyPreset>("rubyPresets")).filter((p) => p.workId === work.id);
    bundles.push({
      work: { id: work.id, title: work.title, author: work.author, createdAt: work.createdAt, updatedAt: work.updatedAt },
      units: units.map((u) => ({
        id: u.id, parentId: u.parentId, kind: u.kind, title: u.title, sortKey: u.sortKey,
        visibility: "private", publishedAt: null, updatedAt: u.updatedAt,
      })),
      docs,
      revisions,
      characters: characters.map((c) => ({
        name: c.name, kana: c.kana, aliases: JSON.stringify(c.aliases ?? []), color: c.color,
        role: c.role, age: c.age, appearance: c.appearance, personality: c.personality,
        background: c.background, notes: c.notes, isActive: c.isActive ? 1 : 0,
      })),
      worldTerms: worldTerms.map((t) => ({
        term: t.term, reading: t.reading, category: t.category, description: t.description, notes: t.notes,
      })),
      timelinePoints: timelinePoints.map((t) => ({
        title: t.title, dateLabel: t.dateLabel, description: t.description, sortKey: t.sortKey,
      })),
      expressions: expressions.map((e) => ({
        text: e.text, type: e.type, intensity: e.intensity,
        emotionTags: JSON.stringify(e.emotionTags ?? []), sceneTags: JSON.stringify(e.sceneTags ?? []),
        usageConditions: e.usageConditions, avoidConditions: e.avoidConditions,
        targetCharIds: JSON.stringify(e.targetCharIds ?? []), sourceMemo: e.sourceMemo,
        isFixed: e.isFixed ? 1 : 0,
      })),
      settingDocuments: settingDocuments.map((d) => ({
        title: d.title, body: d.body, sourceName: d.sourceName, distributedAt: d.distributedAt,
      })),
      ...(rubyPresets.length ? { rubyPresets } : {}),
    });
  }
  return { version: 1, exportedAt: now(), works: bundles };
}

async function clearWorkChildren(workId: string): Promise<void> {
  const units = (await dbAll<UnitRecord>("units")).filter((u) => u.workId === workId);
  for (const unit of units) {
    await dbDelete("docs", unit.id);
    await dbDeleteWhere<RevisionRecord>("revisions", (r) => r.unitId === unit.id);
    await dbDelete("units", unit.id);
  }
  await dbDeleteWhere<CharacterRow>("characters", (c) => c.workId === workId);
  await dbDeleteWhere<WorldTermRow>("terms", (t) => t.workId === workId);
  await dbDeleteWhere<TimelinePointRow>("timeline", (t) => t.workId === workId);
  await dbDeleteWhere<ExpressionRow>("expressions", (e) => e.workId === workId);
  await dbDeleteWhere<SettingDocumentRow>("settingsDocs", (d) => d.workId === workId);
  await dbDeleteWhere<RubyPreset>("rubyPresets", (p) => p.workId === workId);
  await dbDelete("layouts", workId);
  await dbDelete("chatHistory", workId);
  await dbDeleteWhere<{ id: string; workId: string }>("dialogueSessions", (s) => s.workId === workId);
}

export async function importBackup(
  backup: unknown,
  mode: "new" | "overwrite",
): Promise<{ imported: number; failed: string[] }> {
  const root = backup as { version?: unknown; works?: unknown };
  if (!root || typeof root !== "object" || root.version !== 1 || !Array.isArray(root.works)) {
    throw new Error("バックアップ形式が不正です（version 1 のファイルを選んでください）");
  }
  let imported = 0;
  const failed: string[] = [];
  for (const rawBundle of root.works as Array<Record<string, any>>) {
    const bundleWork = (rawBundle?.work ?? {}) as Record<string, any>;
    const title = str(bundleWork.title).trim() || "無題";
    try {
      let workId: string;
      const existingId = str(bundleWork.id);
      const existing = mode === "overwrite" && existingId
        ? await dbGet<WorkRow>("works", existingId)
        : undefined;
      if (existing) {
        workId = existing.id;
        await clearWorkChildren(workId);
        existing.title = title;
        existing.author = str(bundleWork.author);
        existing.updatedAt = now();
        await dbPut("works", existing);
      } else {
        workId = uid();
        const work: WorkRow = {
          id: workId, title, author: str(bundleWork.author), description: "",
          visibility: "private", publicSlug: null, publishedAt: null, showProvenance: false,
          genre: "", lengthType: "long", tags: [], status: "serializing",
          createdAt: str(bundleWork.createdAt, now()), updatedAt: str(bundleWork.updatedAt, now()),
        };
        await dbPut("works", work);
      }

      const unitIdMap = new Map<string, string>();
      const rawUnits = arr<Record<string, any>>(rawBundle.units);
      for (const raw of rawUnits) unitIdMap.set(str(raw.id), uid());
      for (const raw of rawUnits) {
        const id = unitIdMap.get(str(raw.id))!;
        const parentRaw = typeof raw.parentId === "string" ? raw.parentId : null;
        const unit: UnitRecord = {
          id, workId,
          parentId: parentRaw && unitIdMap.has(parentRaw) ? unitIdMap.get(parentRaw)! : null,
          kind: (["chapter", "episode", "note"].includes(raw.kind) ? raw.kind : "episode") as UnitRow["kind"],
          title: str(raw.title),
          sortKey: str(raw.sortKey, "00000001"),
          charCount: 0, docExists: false, visibility: "private",
          publishedAt: null, publishAt: null, updatedAt: str(raw.updatedAt, now()),
        };
        await dbPut("units", unit);
      }
      for (const raw of arr<Record<string, any>>(rawBundle.docs)) {
        const unitId = unitIdMap.get(str(raw.unitId));
        if (!unitId || typeof raw.docJson !== "string") continue;
        let plainText = str(raw.plainText);
        if (!plainText) {
          try { plainText = docToPlainText(JSON.parse(raw.docJson) as PMNode); } catch { plainText = ""; }
        }
        const charCount = typeof raw.charCount === "number" ? raw.charCount : countChars(plainText);
        await dbPut("docs", { id: unitId, docJson: raw.docJson, plainText, charCount, updatedAt: str(raw.updatedAt, now()) } satisfies DocRecord);
        const unit = await dbGet<UnitRecord>("units", unitId);
        if (unit) { unit.charCount = charCount; unit.docExists = true; await dbPut("units", unit); }
      }
      for (const raw of arr<Record<string, any>>(rawBundle.revisions)) {
        const unitId = unitIdMap.get(str(raw.unitId));
        if (!unitId || typeof raw.docJson !== "string") continue;
        await dbPut("revisions", {
          id: uid(), unitId, reason: str(raw.reason, "manual"),
          charCount: typeof raw.charCount === "number" ? raw.charCount : 0,
          createdAt: str(raw.createdAt, now()), docJson: raw.docJson, plainText: str(raw.plainText),
        } satisfies RevisionRecord);
      }
      for (const raw of arr<Record<string, any>>(rawBundle.characters)) {
        if (!str(raw.name)) continue;
        await dbPut("characters", {
          id: uid(), workId, name: str(raw.name), kana: str(raw.kana),
          aliases: strArray(raw.aliases), color: typeof raw.color === "string" ? raw.color : null,
          role: str(raw.role), age: str(raw.age), appearance: str(raw.appearance),
          personality: str(raw.personality), background: str(raw.background), notes: str(raw.notes),
          isActive: raw.isActive !== 0 && raw.isActive !== false, createdAt: now(), updatedAt: now(),
        } satisfies CharacterRow);
      }
      for (const raw of arr<Record<string, any>>(rawBundle.worldTerms)) {
        if (!str(raw.term)) continue;
        await dbPut("terms", {
          id: uid(), workId, term: str(raw.term), reading: str(raw.reading),
          category: str(raw.category), description: str(raw.description), notes: str(raw.notes),
          createdAt: now(), updatedAt: now(),
        } satisfies WorldTermRow);
      }
      for (const raw of arr<Record<string, any>>(rawBundle.timelinePoints)) {
        if (!str(raw.title)) continue;
        await dbPut("timeline", {
          id: uid(), workId, title: str(raw.title), dateLabel: str(raw.dateLabel),
          description: str(raw.description), sortKey: str(raw.sortKey, "00000001"),
          createdAt: now(), updatedAt: now(),
        } satisfies TimelinePointRow);
      }
      for (const raw of arr<Record<string, any>>(rawBundle.expressions)) {
        if (!str(raw.text)) continue;
        await dbPut("expressions", {
          id: uid(), workId, text: str(raw.text),
          type: (["metaphor", "emotion", "scene", "action", "other"].includes(raw.type) ? raw.type : "other") as ExpressionRow["type"],
          intensity: typeof raw.intensity === "number" ? raw.intensity : 3,
          emotionTags: strArray(raw.emotionTags), sceneTags: strArray(raw.sceneTags),
          usageConditions: str(raw.usageConditions), avoidConditions: str(raw.avoidConditions),
          targetCharIds: [], sourceMemo: str(raw.sourceMemo),
          isFixed: raw.isFixed === 1 || raw.isFixed === true,
          createdAt: now(), updatedAt: now(), usageCount: 0,
        } satisfies ExpressionRow);
      }
      for (const raw of arr<Record<string, any>>(rawBundle.settingDocuments)) {
        await dbPut("settingsDocs", {
          id: uid(), workId, title: str(raw.title), body: str(raw.body),
          sourceName: str(raw.sourceName),
          distributedAt: typeof raw.distributedAt === "string" ? raw.distributedAt : null,
          createdAt: now(), updatedAt: now(),
        } satisfies SettingDocumentRow);
      }
      for (const raw of arr<Record<string, any>>(rawBundle.rubyPresets)) {
        if (!str(raw.name) || !raw.rules) continue;
        await dbPut("rubyPresets", {
          id: uid(), workId, name: str(raw.name),
          rubyStyle: raw.rubyStyle ?? "kanji", emphStyle: raw.emphStyle ?? "dot", rules: raw.rules,
        } as RubyPreset);
      }
      imported++;
    } catch (e) {
      failed.push(`${title}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { imported, failed };
}
