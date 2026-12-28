// 第2段階検証: file:// ヘッドレスChromium、ブリッジはモック。
// 人物追加・世界観編集・保存保持・AIチャット送受信・バックアップ往復・改題モーダル。
import { chromium } from "playwright-core";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const www = path.resolve(here, "../../app/src/main/assets/www");
const exe = process.env.CHROME_EXE;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const results = [];
const check = (name, ok, extra = "") => {
  results.push([name, ok, extra]);
  console.log(ok ? "PASS" : "FAIL", name, extra);
};

// モックブリッジ: OpenAI互換chat/completions相当 + saveFile捕捉
const MOCK = `
window.__mock = { httpCalls: [], saved: null };
window.NovellmNative = {
  http(id, method, url, headersJson, body) {
    window.__mock.httpCalls.push({ method, url, body });
    let status = 200, text = "{}";
    if (url.includes("/chat/completions")) {
      text = JSON.stringify({ choices: [{ message: { content: "モック応答です。澪の設定を確認しました。" } }] });
    } else if (url.endsWith("/models") || url.includes("/models?")) {
      text = JSON.stringify({ data: [{ id: "mistral-small-latest" }] });
    }
    setTimeout(() => window.__httpCb && window.__httpCb(id, status, text), 10);
  },
  ocStatus(id) { setTimeout(() => window.__ocCb(id, true, JSON.stringify({ installed: true, running: true })), 5); },
  ocSetup(id) { setTimeout(() => window.__ocCb(id, true, "ok"), 5); },
  ocStart(id) { setTimeout(() => window.__ocCb(id, true, "ok"), 5); },
  ocStop() {},
  shareText() {},
  saveFile(fileName, text) {
    window.__mock.saved = { fileName, text };
    setTimeout(() => window.__novellmSaved && window.__novellmSaved(true), 5);
  },
};
`;

const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
await ctx.addInitScript(MOCK);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

// 旧UIデータ + AI設定を仕込む（旧UI共有キー）
await page.goto(`file://${www}/index.html`);
await page.evaluate(() => {
  localStorage.setItem("novellm.works", JSON.stringify([{
    id: "stage2-work-1", title: "第2段階テスト作品", memo: "",
    episodes: [{ id: "stage2-ep-1", title: "第一話", body: "星野澪は港町に立っていた。", updatedAt: Date.now() }],
    updatedAt: Date.now(),
  }]));
  localStorage.setItem("novellm.settings", JSON.stringify({
    presetId: "mistral", baseUrl: "https://api.mistral.ai/v1",
    apiKey: "mock-key", model: "mistral-small-latest", protocol: "openai_chat",
  }));
});
await page.goto(`file://${www}/editor/index.html#/works`);
await page.waitForTimeout(1500);
check("作品一覧表示", await page.getByText("第2段階テスト作品").count() > 0);
await page.screenshot({ path: "/tmp/novellm-stage2-works-pc.png" });

// 人物追加
await page.goto(`file://${www}/editor/index.html#/works/stage2-work-1/characters`);
await page.waitForTimeout(1200);
await page.getByRole("button", { name: "+ 人物を追加" }).click();
await page.getByPlaceholder("例: 星野 澪").fill("星野澪");
await page.getByPlaceholder("ほしの みお").fill("ほしのみお");
await page.getByPlaceholder("主人公 / 相棒 など").fill("主人公");
await page.getByRole("button", { name: "保存", exact: true }).click();
await page.waitForTimeout(1000);
check("人物追加", await page.getByText("星野澪").count() > 0);
await page.screenshot({ path: "/tmp/novellm-stage2-characters-pc.png" });

// 世界観編集（用語追加→説明編集→自動保存）
await page.goto(`file://${www}/editor/index.html#/works/stage2-work-1/world`);
await page.waitForTimeout(1200);
await page.getByRole("button", { name: "+ 追加" }).click();
await page.waitForTimeout(400);
const termForm = page.locator("section", { hasText: "用語を追加" }).last();
const termInputs = termForm.locator("input");
await termInputs.nth(0).fill("凍結");
await termInputs.nth(1).fill("とうけつ");
await termForm.locator("textarea").first().fill("氷の魔法");
await page.getByRole("button", { name: "保存", exact: true }).click();
await page.waitForTimeout(1000);
check("世界観用語追加", await page.getByText("凍結").count() > 0);
await page.screenshot({ path: "/tmp/novellm-stage2-world-pc.png" });

// 表現・ルビ・設定集・対話画面が開く
for (const [tab, label] of [["expressions", "表現"], ["ruby", "ルビ"], ["settings", "設定"], ["dialogue", "対話"]]) {
  await page.goto(`file://${www}/editor/index.html#/works/stage2-work-1/${tab}`);
  await page.waitForTimeout(1000);
  const body = await page.locator("body").innerText();
  check(`${label}画面表示`, body.length > 50 && !body.includes("未対応です"));
}
await page.screenshot({ path: "/tmp/novellm-stage2-dialogue-pc.png" });

// AIチャット（モック応答）
await page.goto(`file://${www}/editor/index.html#/works/stage2-work-1/chat`);
await page.waitForTimeout(1500);
const chatInput = page.locator("textarea").last();
await chatInput.fill("澪の性格について相談したい");
await chatInput.press("Enter");
await page.waitForTimeout(2500);
check("AIチャットモック応答表示", await page.getByText("モック応答です").count() > 0);
const httpCalls = await page.evaluate(() => window.__mock.httpCalls);
check("ブリッジhttp経由でchat/completions", httpCalls.some((c) => c.url.includes("/chat/completions")), JSON.stringify(httpCalls.map((c) => c.url)));
await page.screenshot({ path: "/tmp/novellm-stage2-chat-pc.png" });

// 改題モーダル（本文タブ）
await page.goto(`file://${www}/editor/index.html#/works/stage2-work-1`);
await page.waitForTimeout(1500);
const renameClicked = await page.evaluate(() => {
  const btn = document.querySelector("button[title='タイトル変更']");
  if (!btn) return false;
  btn.click();
  return true;
});
check("改題ボタン発見", renameClicked);
await page.waitForTimeout(600);
const dialog = page.locator("[role='dialog']");
check("改題モーダル表示", await dialog.count() > 0);
if (await dialog.count()) {
  await dialog.locator("input").fill("改題した第一話");
  await dialog.getByRole("button", { name: "変更する" }).click();
  await page.waitForTimeout(1000);
  check("改題反映", await page.getByText("改題した第一話").count() > 0);
}
await page.screenshot({ path: "/tmp/novellm-stage2-editor-pc.png" });

// 保存保持（再読み込み）
await page.reload();
await page.waitForTimeout(1500);
check("改題が再読み込み後も保持", await page.getByText("改題した第一話").count() > 0);
await page.goto(`file://${www}/editor/index.html#/works/stage2-work-1/characters`);
await page.waitForTimeout(1200);
check("人物が再読み込み後も保持", await page.getByText("星野澪").count() > 0);

// バックアップ書き出し（ブリッジsaveFile捕捉）
await page.goto(`file://${www}/editor/index.html#/works`);
await page.waitForTimeout(1200);
await page.getByText("バックアップ書き出し").click();
await page.waitForTimeout(1000);
const saved = await page.evaluate(() => window.__mock.saved);
check("バックアップ書き出し（saveFile）", Boolean(saved && saved.fileName.endsWith(".json")), saved?.fileName ?? "none");
let backupOk = false;
if (saved) {
  const parsed = JSON.parse(saved.text);
  backupOk = parsed.version === 1 && parsed.works?.[0]?.characters?.[0]?.name === "星野澪"
    && parsed.works?.[0]?.worldTerms?.[0]?.term === "凍結";
  writeFileSync("/tmp/novellm-stage2-backup.json", saved.text);
}
check("バックアップ内容（人物・用語含む）", backupOk);

// バックアップ復元（ファイル選択→新規として取り込み）
await page.goto(`file://${www}/editor/index.html#/works/setup`);
await page.waitForTimeout(1200);
const fileInput = page.locator("input[type='file']").first();
await fileInput.setInputFiles("/tmp/novellm-stage2-backup.json");
await page.waitForTimeout(1000);
await page.screenshot({ path: "/tmp/novellm-stage2-restore-pc.png" });
await page.locator("input[type='checkbox']").first().check();
await page.getByRole("button", { name: "復元する", exact: true }).click();
await page.waitForTimeout(600);
await page.getByRole("button", { name: "新規として復元する" }).click();
await page.waitForTimeout(1500);
const restoreBody = await page.locator("body").innerText();
check("バックアップ復元完了表示", /復元|取り込|完了|1\s*件/.test(restoreBody));
await page.goto(`file://${www}/editor/index.html#/works`);
await page.waitForTimeout(1200);
const workTitles = await page.getByText("第2段階テスト作品").count();
check("復元で作品が増えた（往復）", workTitles >= 2, `count=${workTitles}`);
await page.screenshot({ path: "/tmp/novellm-stage2-works-after-restore-pc.png" });

// AI設定画面（平文明記）
await page.goto(`file://${www}/editor/index.html#/settings`);
await page.waitForTimeout(1000);
const settingsBody = await page.locator("body").innerText();
check("AI設定に平文保存明記", settingsBody.includes("平文"));
check("AI設定が旧UIキーを読む", (await page.locator("#ai-key").inputValue().catch(() => "")) === "mock-key");
await page.screenshot({ path: "/tmp/novellm-stage2-aisettings-pc.png" });

// モバイル幅
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
await mctx.addInitScript(MOCK);
const mpage = await mctx.newPage();
mpage.on("pageerror", (e) => errors.push(`mobile: ${e}`));
await mpage.goto(`file://${www}/editor/index.html#/works`);
await mpage.waitForTimeout(1500);
check("モバイル幅で一覧表示", await mpage.getByText("作品一覧").count() > 0);
await mpage.screenshot({ path: "/tmp/novellm-stage2-works-mobile.png" });
await mpage.goto(`file://${www}/editor/index.html#/works/stage2-work-1/chat`);
await mpage.waitForTimeout(1500);
await mpage.screenshot({ path: "/tmp/novellm-stage2-chat-mobile.png" });

console.log("page errors:", errors.slice(0, 10));
check("ページエラー0", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
