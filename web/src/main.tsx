// web/src/main.tsx
import React from "react";
import ReactDOM from "react-dom/client";
// Self-hosted fonts (Fontsource) — bundled locally so the UI makes ZERO external
// calls. Weights match what styles.css uses: Space Grotesk 500/600/700 (display),
// DM Sans 400/500/600/700 (body), JetBrains Mono 400/500/600/700 (telemetry).
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/jetbrains-mono/700.css";
import { App } from "./App";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
