// Library entry point (framework-agnostic: safe for a browser frontend).
//
//   import { StreamflowContract, sealName, viewAt } from "mi-proyecto-off-chain";
//
// Node-only helpers (reading .env, building a wallet from a mnemonic) live
// behind the "mi-proyecto-off-chain/node" subpath.
export * from "./blueprint.js";
export * from "./datum.js";
export * from "./fee.js";
export * from "./math.js";
export * from "./seal.js";
export * from "./streamflow.js";
export * from "./tusd.js";
