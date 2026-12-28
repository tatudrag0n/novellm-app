import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(here, "../../novellm-web/src");
const nm = (p: string) => path.resolve(here, "node_modules", p);

// Web版コンポーネントを相対参照で取り込む（コピーしない）。
// react / @tiptap は web-ui 側の単一コピーへ寄せて二重ロードを防ぐ。
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@\/(.*)$/, replacement: `${webSrc}/$1` },
      { find: /^next\/link$/, replacement: path.resolve(here, "src/shims/next-link.tsx") },
      { find: /^next\/navigation$/, replacement: path.resolve(here, "src/shims/next-navigation.ts") },
      { find: /^react$/, replacement: nm("react") },
      { find: /^react\/jsx-runtime$/, replacement: nm("react/jsx-runtime.js") },
      { find: /^react\/jsx-dev-runtime$/, replacement: nm("react/jsx-dev-runtime.js") },
      { find: /^react-dom$/, replacement: nm("react-dom") },
      { find: /^react-dom\/client$/, replacement: nm("react-dom/client.js") },
      { find: /^@tiptap\/(.*)$/, replacement: `${nm("@tiptap")}/$1` },
    ],
  },
  build: {
    outDir: path.resolve(here, "../app/src/main/assets/www/editor"),
    emptyOutDir: true,
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 4096,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  server: { fs: { allow: [path.resolve(here, "../..")] } },
});
