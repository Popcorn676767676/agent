import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { EarlyAccessApp } from "./EarlyAccess";
import { Admin } from "./Admin";
import { EARLY_ACCESS_ENABLED } from "../shared/early-access";
import { Launch } from "./Launch";
import "@fontsource-variable/dm-sans";
import "@fontsource/space-mono/400.css";
import "./style.css";
import "./runloom.css";
const SetupPreview = import.meta.env.DEV
  ? React.lazy(() => import("./SetupPreview"))
  : null;
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {window.location.pathname.replace(/\/$/, "") === "/jgds.kg41" ? (
      <Admin />
    ) : SetupPreview && window.location.pathname === "/setup-preview" ? (
      <React.Suspense fallback={<p>Loading local preview…</p>}>
        <SetupPreview />
      </React.Suspense>
    ) : EARLY_ACCESS_ENABLED && window.location.pathname.replace(/\/$/, "") === "/recording" ? (
      <App ownerAccess />
    ) : EARLY_ACCESS_ENABLED ? (
      <EarlyAccessApp />
    ) : window.location.pathname === "/launch" ? (
      <Launch />
    ) : (
      <App />
    )}
  </React.StrictMode>,
);
