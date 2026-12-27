import React from "react";
import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./StudioShell";
import "./styles.css";
import "./community.css";
import LayerHud from "./LayerHud";
import { LocaleBridge } from "./i18n/LocaleBridge";

const hud = new URLSearchParams(window.location.search).has("hud") ||
  (isTauri() && getCurrentWindow().label === "hud");
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LocaleBridge>{hud ? <LayerHud /> : <App />}</LocaleBridge>
  </React.StrictMode>,
);
