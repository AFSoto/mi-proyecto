/// <reference types="vite/client" />

declare module "virtual:blueprint" {
  import type { Blueprint } from "mi-proyecto-off-chain";
  const blueprint: Blueprint | null;
  export default blueprint;
}

interface ImportMetaEnv {
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_STREAM_SCRIPT_HASH?: string;
  readonly VITE_STREAM_REFERENCE_UTXO?: string;
  readonly VITE_TUSD_POLICY_ID?: string;
  readonly VITE_PLATFORM_FEE_ADDRESS?: string;
  readonly VITE_PLATFORM_FEE_BPS?: string;
  readonly VITE_PLATFORM_FEE_LOVELACE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
