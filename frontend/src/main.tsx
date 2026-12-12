import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { initMotion } from "./motion";
import { Root } from "./Root";
import "./styles.css";

// Before the first paint, so reveal-on-scroll elements never flash.
initMotion();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
