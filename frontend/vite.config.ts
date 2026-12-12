import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Golden rule 1: the web reads the scripts ONLY from ../blueprint/plutus.json.
// Golden rule 2: when it is missing, the module exports `null` and the app
// shows how to build it instead of crashing.
const BLUEPRINT = resolve(__dirname, "..", "blueprint", "plutus.json");
const VIRTUAL_ID = "virtual:blueprint";

function blueprintPlugin(): Plugin {
  return {
    name: "streamflow-blueprint",
    resolveId(id) {
      return id === VIRTUAL_ID ? "\0" + VIRTUAL_ID : undefined;
    },
    load(id) {
      if (id !== "\0" + VIRTUAL_ID) return undefined;
      if (existsSync(BLUEPRINT)) this.addWatchFile(BLUEPRINT);
      const json = existsSync(BLUEPRINT) ? readFileSync(BLUEPRINT, "utf-8") : "null";
      return `export default ${JSON.stringify(JSON.parse(json))};`;
    },
  };
}

// Content-Security-Policy for the production build (in dev, Vite and the
// React plugin inject inline scripts, so it is added only to `vite build`).
// Only Blockfrost preprod is reachable; no inline scripts, no eval.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' https://cardano-preprod.blockfrost.io",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function cspPlugin(): Plugin {
  return {
    name: "streamflow-csp",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
    },
  };
}

// The off-chain library (file:../off-chain) is a symlink; its imports of
// MeshJS must resolve to the SAME copy as the web's (one module instance).
const SHARED = [
  "@meshsdk/core",
  "@meshsdk/core-cst",
  "@meshsdk/common",
  "@meshsdk/transaction",
  "@meshsdk/provider",
  "@meshsdk/wallet",
  "@contracts-library/meshjs",
  "@noble/hashes",
];

export default defineConfig({
  plugins: [
    react(),
    blueprintPlugin(),
    cspPlugin(),
    // MeshJS (cardano-sdk) still imports a few Node built-ins (crypto, buffer,
    // stream); browser polyfills, no Node APIs at runtime.
    nodePolyfills({ include: ["buffer", "crypto", "stream", "events", "util", "process", "string_decoder"], globals: { Buffer: true, process: true, global: true } }),
  ],
  resolve: { dedupe: SHARED },
  envPrefix: "VITE_",
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  server: { host: "127.0.0.1" },
  preview: { host: "127.0.0.1" },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
