import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
// In cascade order: later files override earlier ones.
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/chat.css";
import "./styles/panel.css";
import "./styles/settings.css";
import "./styles/board.css";
import "./styles/gaming-bench.css";
import "./styles/features.css";
import "./styles/identity.css";
import "./styles/member-badge.css";
import "./styles/reviewer.css";
import "./styles/markdown.css";
import "./styles/image-viewer.css";
import "./styles/media-viewer.css";
import "./styles/skills.css";
import "./styles/skill-tester.css";
import "./styles/browser.css";
import "./styles/studio.css";
import "./styles/cloud-monitor.css";
import "./styles/responsive.css";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
