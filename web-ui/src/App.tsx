import { useCallback, useEffect, useState, type ReactNode } from "react";
import { WorksManager } from "@/components/works/WorksManager";
import { WorkEditor } from "@/components/works/WorkEditor";
import { WorkChat } from "@/components/chat/WorkChat";
import { CharactersManager } from "@/components/characters/CharactersManager";
import { WorldManager } from "@/components/world/WorldManager";
import { ExpressionsManager } from "@/components/expressions/ExpressionsManager";
import { RubyPresetManager } from "@/components/ruby/RubyPresetManager";
import { SettingsLibraryManager } from "@/components/settings/SettingsLibraryManager";
import { DialogueSimulator } from "@/components/works/DialogueSimulator";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { WorkTabsNav, type WorkTabLink } from "@/components/layout/WorkTabsNav";
import { AppDialogHost } from "@/components/ui/AppDialog";
import { SetupRestore } from "../../../novellm-web/src/app/works/setup/SetupRestore";
import type { WorkRow } from "@/lib/works/types";
import {
  loadCharactersPage,
  loadChatPage,
  loadDialoguePage,
  loadExpressionsPage,
  loadRubyPage,
  loadSettingsDocsPage,
  loadWorkPage,
  loadWorkShell,
  loadWorksList,
  loadWorldPage,
} from "./data/api";
import { backupFileName, exportBackup } from "./data/backup";
import { saveTextFile } from "./data/bridge";
import { AiSettingsScreen } from "./AiSettings";

type WorkTab = "body" | "chat" | "characters" | "world" | "expressions" | "ruby" | "settings" | "dialogue";

type Route =
  | { name: "works" }
  | { name: "setup" }
  | { name: "ai-settings" }
  | { name: "work"; workId: string; tab: WorkTab }
  | { name: "placeholder"; label: string };

const TABS: WorkTabLink[] = [
  { key: "body", label: "本文", path: "" },
  { key: "chat", label: "AIチャット", path: "/chat" },
  { key: "characters", label: "人物", path: "/characters" },
  { key: "world", label: "世界観", path: "/world" },
  { key: "expressions", label: "表現", path: "/expressions" },
  { key: "ruby", label: "ルビ", path: "/ruby" },
  { key: "settings", label: "設定集", path: "/settings" },
  { key: "dialogue", label: "対話", path: "/dialogue" },
];

function parseRoute(): Route {
  const hash = (window.location.hash.replace(/^#/, "") || "/works").split("?")[0];
  if (hash === "/works" || hash === "/") return { name: "works" };
  if (hash === "/works/setup") return { name: "setup" };
  if (hash === "/settings") return { name: "ai-settings" };
  const m = hash.match(/^\/works\/([^/]+)(?:\/(chat|characters|world|expressions|ruby|settings|dialogue))?$/);
  if (m) {
    return {
      name: "work",
      workId: decodeURIComponent(m[1]),
      tab: (m[2] as WorkTab | undefined) ?? "body",
    };
  }
  return { name: "placeholder", label: hash };
}

function Header() {
  return (
    <header className="flex items-center gap-3 border-b border-neutral-800 px-4 py-2.5">
      <a href="#/works" className="text-sm font-bold tracking-wide">Novellm</a>
      <span className="text-[10px] text-neutral-500">アプリ版（Web版エディタ）</span>
      <div className="ml-auto flex items-center gap-2">
        <a href="#/settings" className="whitespace-nowrap px-2 py-1 text-xs text-neutral-400 hover:text-neutral-100">
          AI設定
        </a>
        <a href="../index.html" className="whitespace-nowrap px-2 py-1 text-xs text-neutral-400 hover:text-neutral-100">
          旧UI
        </a>
        <ThemeToggle />
      </div>
    </header>
  );
}

function useAsync<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onRefresh = () => setTick((t) => t + 1);
    window.addEventListener("novellm:refresh", onRefresh);
    return () => window.removeEventListener("novellm:refresh", onRefresh);
  }, []);
  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    load()
      .then((d) => { if (alive) setData(d); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error };
}

function PageShell({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      {children}
    </main>
  );
}

function WorkScreen({ workId, tab }: { workId: string; tab: WorkTab }) {
  const shell = useAsync(() => loadWorkShell(workId), [workId]);
  const work: WorkRow | null = shell.data;

  return (
    <>
      <div className="px-4 sm:px-6">
        <WorkTabsNav workId={workId} tabs={TABS} />
      </div>
      {shell.error && <PageShell><p className="text-sm text-red-400">{shell.error}</p></PageShell>}
      {!shell.error && work === null && (
        <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>
      )}
      {work !== null && tab === "body" && <BodyTab workId={workId} />}
      {work !== null && tab === "chat" && <ChatTab workId={workId} />}
      {work !== null && tab === "characters" && <CharactersTab workId={workId} />}
      {work !== null && tab === "world" && <WorldTab workId={workId} />}
      {work !== null && tab === "expressions" && <ExpressionsTab workId={workId} />}
      {work !== null && tab === "ruby" && <RubyTab workId={workId} />}
      {work !== null && tab === "settings" && <SettingsTab workId={workId} />}
      {work !== null && tab === "dialogue" && <DialogueTab workId={workId} />}
    </>
  );
}

function BodyTab({ workId }: { workId: string }) {
  const { data: page, error } = useAsync(() => loadWorkPage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (page === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <WorkEditor
      key={page.work.id}
      work={page.work}
      initialUnits={page.units}
      initialDoc={page.initialDoc}
      initialUnitId={page.initialUnitId}
      plan="nova"
      initialDistributeDocId={null}
    />
  );
}

function ChatTab({ workId }: { workId: string }) {
  const { data, error } = useAsync(() => loadChatPage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (data === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <PageShell>
      <WorkChat
        key={workId}
        work={data.work}
        units={data.units}
        characters={data.characters}
        terms={data.terms}
        timeline={data.timeline}
        documents={data.documents}
        initialMessages={data.initialMessages}
      />
    </PageShell>
  );
}

function CharactersTab({ workId }: { workId: string }) {
  const { data, error } = useAsync(() => loadCharactersPage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (data === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <PageShell>
      <CharactersManager
        key={workId}
        workId={workId}
        initialCharacters={data.characters}
        initialImages={[]}
        imageEnabled={false}
      />
    </PageShell>
  );
}

function WorldTab({ workId }: { workId: string }) {
  const { data, error } = useAsync(() => loadWorldPage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (data === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <PageShell>
      <WorldManager key={workId} workId={workId} initialTerms={data.terms} initialTimeline={data.timeline} />
    </PageShell>
  );
}

function ExpressionsTab({ workId }: { workId: string }) {
  const { data, error } = useAsync(() => loadExpressionsPage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (data === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <PageShell>
      <ExpressionsManager key={workId} workId={workId} units={data.units} initialExpressions={data.expressions} />
    </PageShell>
  );
}

function RubyTab({ workId }: { workId: string }) {
  const { data, error } = useAsync(() => loadRubyPage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (data === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <PageShell>
      <RubyPresetManager key={workId} workId={workId} initialPresets={data.presets} />
    </PageShell>
  );
}

function SettingsTab({ workId }: { workId: string }) {
  const { data, error } = useAsync(() => loadSettingsDocsPage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (data === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <PageShell>
      <SettingsLibraryManager key={workId} workId={workId} initialDocuments={data.documents} />
    </PageShell>
  );
}

function DialogueTab({ workId }: { workId: string }) {
  const { data, error } = useAsync(() => loadDialoguePage(workId), [workId]);
  if (error) return <PageShell><p className="text-sm text-red-400">{error}</p></PageShell>;
  if (data === null) return <PageShell><p className="text-xs text-neutral-500">読み込み中…</p></PageShell>;
  return (
    <PageShell>
      <DialogueSimulator key={workId} workId={workId} characters={data.characters} initialSessions={data.sessions} />
    </PageShell>
  );
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute());

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // バックアップ書き出しリンク（/api/works/backup）を横取りして
  // ブリッジsaveFile（無ければダウンロード）へ回す
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      if (href !== "/api/works/backup") return;
      event.preventDefault();
      void (async () => {
        const backup = await exportBackup();
        await saveTextFile(backupFileName(), JSON.stringify(backup, null, 2));
      })();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  const worksLoad = useCallback(() => loadWorksList(), []);
  const worksState = useAsync(worksLoad, [route.name === "works"]);

  return (
    <div className="flex min-h-full flex-1 flex-col bg-neutral-950 text-neutral-100">
      <Header />
      {route.name === "works" && (
        <main className="mx-auto w-full max-w-3xl flex-1 overflow-y-auto px-6 py-8">
          {worksState.data === null ? (
            <p className="text-xs text-neutral-500">読み込み中…</p>
          ) : (
            <WorksManager
              key={worksState.data.map((w) => w.id + w.updatedAt).join(",")}
              initialWorks={worksState.data}
            />
          )}
        </main>
      )}
      {route.name === "setup" && (
        <PageShell>
          <SetupRestore />
        </PageShell>
      )}
      {route.name === "ai-settings" && <AiSettingsScreen />}
      {route.name === "work" && <WorkScreen workId={route.workId} tab={route.tab} />}
      {route.name === "placeholder" && (
        <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-8">
          <p className="text-sm">この画面はアプリ版では未対応です。</p>
          <p className="mt-2 text-xs text-neutral-500">{route.label}</p>
          <a className="mt-4 inline-block text-xs underline" href="#/works">作品一覧へ戻る</a>
        </main>
      )}
      <AppDialogHost />
    </div>
  );
}
