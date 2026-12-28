import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { installLocalApi, migrateLegacyData } from "./data/api";
import "./index.css";

installLocalApi();

const root = document.getElementById("root");
if (root) {
  // 旧データ移行を済ませてから描画する（旧キーは保持）
  void migrateLegacyData()
    .catch(() => undefined)
    .then(() => {
      createRoot(root).render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    });
}
