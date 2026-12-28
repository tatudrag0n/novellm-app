// AI設定画面。旧UIと同じ localStorage キー "novellm.settings" を共有する。
import { useEffect, useState } from "react";
import { fetchModels, fetchOcFreeModels } from "./data/ai";
import { hasBridge, ocCall, ocStatus, onOcProgress } from "./data/bridge";
import {
  AI_PRESETS,
  loadAiSettings,
  loadOcFreeModels,
  saveAiSettings,
  type AiSettings,
} from "./data/settings";

const inputClass =
  "w-full border border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-sm text-neutral-100 outline-none focus:border-emerald-600";
const labelClass = "mb-1 block text-xs text-neutral-400";

export function AiSettingsScreen() {
  const [settings, setSettings] = useState<AiSettings>(() => loadAiSettings());
  const [models, setModels] = useState<string[]>(() => loadOcFreeModels());
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [oc, setOc] = useState<{ installed: boolean; running: boolean } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const isOc = settings.protocol === "opencode_local";
  const bridge = hasBridge();

  useEffect(() => {
    if (!bridge) return;
    ocStatus().then(setOc).catch(() => setOc(null));
  }, [bridge]);

  const update = (patch: Partial<AiSettings>) =>
    setSettings((s) => ({ ...s, ...patch }));

  const selectPreset = (presetId: string) => {
    const preset = AI_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSettings((s) => ({
      ...s,
      presetId,
      baseUrl: preset.baseUrl,
      protocol: preset.protocol,
      model: preset.models[0] ?? s.model,
    }));
    setModels(preset.protocol === "opencode_local" ? loadOcFreeModels() : preset.models);
  };

  const save = () => {
    saveAiSettings(settings);
    setNotice("保存しました。旧UIと共通の設定です。");
    setError(null);
  };

  const testConnection = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      saveAiSettings(settings);
      const list = isOc ? await fetchOcFreeModels() : await fetchModels(settings);
      setModels(list);
      setNotice(
        list.length === 0
          ? "接続できましたが、モデル一覧が空でした。"
          : `接続できました。モデル ${list.length} 件${list.includes(settings.model) ? "（選択中モデルあり）" : "（選択中モデルは一覧にありません）"}。`,
      );
      if (isOc && bridge) ocStatus().then(setOc).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "接続確認に失敗しました");
    } finally {
      setBusy(false);
    }
  };

  const setupOc = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const off = onOcProgress((percent, message) => setProgress(`${percent}% ${message}`));
    try {
      await ocCall("ocSetup");
      setProgress(null);
      setNotice("OpenCodeのセットアップが完了しました。");
      ocStatus().then(setOc).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "セットアップに失敗しました");
    } finally {
      off();
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-6 py-8">
      <h1 className="text-base font-semibold">AI設定（BYOK）</h1>
      <p className="mt-2 text-xs leading-relaxed text-neutral-400">
        自分のAPIキーを登録します。キーはこの端末の localStorage に平文で保存され、
        選んだプロバイダーへ直接送られます。旧UIと共通の設定です。
        {!bridge && " 現在はブリッジが無い環境のため、AI接続は直接fetchで試みます（CORSで失敗する場合があります）。"}
      </p>

      <div className="mt-6 space-y-4">
        <div>
          <label className={labelClass} htmlFor="ai-preset">プロバイダー</label>
          <select
            id="ai-preset"
            className={inputClass}
            value={settings.presetId}
            onChange={(e) => selectPreset(e.target.value)}
          >
            {AI_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-neutral-500">
            {AI_PRESETS.find((p) => p.id === settings.presetId)?.description}
          </p>
        </div>

        {isOc ? (
          <div className="border border-neutral-800 bg-neutral-900/50 p-4 text-xs leading-relaxed text-neutral-300">
            <p>
              キーもアカウントも不要です。初回だけOpenCode本体と実行環境（合計約80MB）を
              ダウンロードします。Wi-Fi推奨。無料モデルは期間限定で、一部は送信データが
              モデル改善に使われる場合があります。
            </p>
            <p className="mt-2 text-neutral-400">
              状態: {!bridge ? "アプリ版でのみ使えます" : oc === null ? "確認中…" : oc.installed ? (oc.running ? "起動中" : "セットアップ済み（未起動）") : "未セットアップ"}
            </p>
            {progress && <p className="mt-1 text-emerald-300">{progress}</p>}
            {bridge && oc && !oc.installed && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void setupOc()}
                className="mt-3 bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                OpenCodeをセットアップ
              </button>
            )}
          </div>
        ) : (
          <>
            <div>
              <label className={labelClass} htmlFor="ai-base">base URL</label>
              <input
                id="ai-base"
                className={inputClass}
                value={settings.baseUrl}
                onChange={(e) => update({ baseUrl: e.target.value })}
                placeholder="https://api.example.com/v1"
              />
            </div>
            <div>
              <label className={labelClass} htmlFor="ai-key">APIキー（端末内 localStorage に平文保存）</label>
              <input
                id="ai-key"
                type="password"
                className={inputClass}
                value={settings.apiKey}
                onChange={(e) => update({ apiKey: e.target.value })}
                placeholder="sk-..."
                autoComplete="off"
              />
            </div>
          </>
        )}

        <div>
          <label className={labelClass} htmlFor="ai-model">モデル</label>
          <input
            id="ai-model"
            className={inputClass}
            value={settings.model}
            onChange={(e) => update({ model: e.target.value })}
            list="ai-model-list"
          />
          <datalist id="ai-model-list">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          {isOc && models.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {models.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => update({ model: m })}
                  className={`border px-2 py-1 text-[11px] ${settings.model === m ? "border-emerald-600 text-emerald-300" : "border-neutral-700 text-neutral-400"}`}
                >
                  {m}
                </button>
              ))}
            </div>
          )}
        </div>

        {notice && <p className="text-xs text-emerald-300">{notice}</p>}
        {error && <p className="whitespace-pre-wrap text-xs text-red-400">{error}</p>}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={save}
            className="bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            保存
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void testConnection()}
            className="border border-neutral-700 px-4 py-2 text-xs text-neutral-200 hover:border-emerald-600 disabled:opacity-50"
          >
            {busy ? "確認中…" : "接続テスト（モデル一覧）"}
          </button>
        </div>
      </div>
    </main>
  );
}
