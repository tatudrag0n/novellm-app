import { chromium } from "playwright-core";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const www = path.resolve(here, "../../app/src/main/assets/www");
const exe = process.env.CHROME_EXE;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const results = [];
const check = (name, ok, extra = "") => { results.push([name, ok, extra]); console.log(ok ? "PASS" : "FAIL", name, extra); };

const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

// 旧UIに旧形式データを仕込む
await page.goto(`file://${www}/index.html`);
await page.evaluate(() => {
  localStorage.setItem("novellm.works", JSON.stringify([{
    id: "legacy-work-1", title: "移行テスト作品", memo: "設定メモ本文",
    episodes: [{ id: "legacy-ep-1", title: "第一話", body: "移行された本文です。\n二行目です。", updatedAt: Date.now() }],
    updatedAt: Date.now(),
  }]));
});
await page.getByRole("button", { name: "新エディタ" }).click();
await page.waitForTimeout(1500);
check("新エディタ起動・移行作品が一覧に出る", await page.getByText("移行テスト作品").count() > 0);
await page.screenshot({ path: "/tmp/novellm-webui-works-pc.png" });

// 移行作品を開いて本文確認
await page.getByText("移行テスト作品").first().click();
await page.waitForTimeout(1500);
check("移行本文がエディタに表示", (await page.locator(".tiptap, .ProseMirror").first().innerText().catch(() => "")).includes("移行された本文です"));
await page.screenshot({ path: "/tmp/novellm-webui-editor-pc.png" });

// 編集して自動保存→再読み込み保持
const editor = page.locator(".ProseMirror").first();
await editor.click();
await page.keyboard.press("End");
await page.keyboard.type("追記した一文。");
await page.waitForTimeout(3500);
await page.reload();
await page.waitForTimeout(1500);
check("編集が再読み込み後も保持", (await page.locator(".ProseMirror").first().innerText()).includes("追記した一文"));

// テーマ切替
const themeBtn = page.locator("header button").last();
await themeBtn.click();
await page.waitForTimeout(500);
await page.screenshot({ path: "/tmp/novellm-webui-theme-pc.png" });
const yozora = page.getByText("夜空", { exact: false }).first();
if (await yozora.count()) { await yozora.click(); await page.waitForTimeout(500); }
const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
check("テーマ切替（夜空）", theme === "yozora", `data-theme=${theme}`);
await page.reload();
await page.waitForTimeout(1200);
check("テーマが再読み込み後も保持", (await page.evaluate(() => document.documentElement.getAttribute("data-theme"))) === "yozora");
await page.screenshot({ path: "/tmp/novellm-webui-editor-dark-pc.png" });

// 新規作品作成→話追加→編集
await page.goto(`file://${www}/editor/index.html#/works`);
await page.waitForTimeout(1200);
await page.getByPlaceholder("例: 星喰みの少女").fill("新規作成テスト");
await page.getByRole("button", { name: "作成", exact: true }).click();
await page.waitForTimeout(1000);
check("新規作品作成", await page.getByText("新規作成テスト").count() > 0);
await page.getByText("新規作成テスト").first().click();
await page.waitForTimeout(1500);
await page.screenshot({ path: "/tmp/novellm-webui-newwork-pc.png" });

// モバイル幅
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const mpage = await mctx.newPage();
await mpage.goto(`file://${www}/editor/index.html#/works`);
await mpage.waitForTimeout(1500);
await mpage.screenshot({ path: "/tmp/novellm-webui-works-mobile.png" });
check("モバイル幅で一覧表示", await mpage.getByText("作品一覧").count() > 0);

console.log("page errors:", errors.slice(0, 10));
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
