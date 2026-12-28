// ビルド成果物を単一HTMLへインライン化する。
// Android/iOS の file:// では ES modules の外部読み込みが CORS で弾かれる場合があるため、
// JS/CSS を index.html 内へ埋め込み、外部ファイル参照を無くす。
import { readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "../../app/src/main/assets/www/editor");
const htmlPath = path.join(outDir, "index.html");
let html = readFileSync(htmlPath, "utf8");

html = html.replace(/<script[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g, (_m, src) => {
  const file = path.join(outDir, src.replace(/^\.\//, ""));
  const code = readFileSync(file, "utf8").replace(/<\/script/g, "<\\/script");
  return `<script type="module">\n${code}\n</script>`;
});
html = html.replace(/<link[^>]*\bhref="([^"]+\.css)"[^>]*>/g, (_m, href) => {
  const file = path.join(outDir, href.replace(/^\.\//, ""));
  const css = readFileSync(file, "utf8").replace(/<\/style/g, "<\\/style");
  return `<style>\n${css}\n</style>`;
});
writeFileSync(htmlPath, html);
// インライン済み資産を掃除し、単一ファイルだけ残す
for (const name of readdirSync(outDir)) {
  if (name !== "index.html") rmSync(path.join(outDir, name), { recursive: true, force: true });
}
console.log(`inlined: ${htmlPath} (${html.length} bytes)`);
// Electron / iOS シェルは www のコピーを束ねるため、そちらへも同期する
import { mkdirSync, copyFileSync } from "node:fs";
for (const dest of ["../../desktop/www/editor", "../../ios/Novellm/editor"]) {
  const dir = path.resolve(here, dest);
  mkdirSync(dir, { recursive: true });
  copyFileSync(htmlPath, path.join(dir, "index.html"));
  console.log(`synced: ${path.join(dir, "index.html")}`);
}
