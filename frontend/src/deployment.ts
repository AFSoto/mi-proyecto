// Public data of the preprod deployment (README, "Preprod deployment").
// Kept free of MeshJS imports so the landing page loads without the heavy
// transaction code; src/config.ts re-exports it for the app.

export const PREPROD_DEPLOYMENT = {
  network: "preprod",
  networkId: 0,
  streamScriptHash: "f49032b01493a32fa318f22b7c4f917b56cb00adcdde576a62bea8e1",
  streamScriptAddress: "addr_test1wr6fqv4szjf6xtarrrezklz0j9a4djcq4hxau4m2v2l23cgnlxyyg",
  streamReferenceUtxo: "1a6211bc4b2be756e70596a3179cafae094779567d05682fe401b4e0cece380f#0",
  tusdPolicyId: "f37c8f3c491617dd17a44e33298b469c9f12b8d26c90a1a7a60ed175",
  platformFeeAddress:
    "addr_test1qq634cmxzmfnd9q8zll727ewyf8xr6sw5fzk9eapynjsrhx66czn673hvelsjs2yle6vmkem3gusawvlvlwc7qzlcpps0j943q",
  /**
   * HISTORICAL: the flat fee the preprod demo of the README paid (2 ada).
   * The web no longer charges it; see PLATFORM_FEE_DEFAULTS.
   */
  demoPlatformFeeLovelace: "2000000",
} as const;

/**
 * The fee model the web uses today (same defaults as the off-chain library:
 * DEFAULT_FEE_BPS / DEFAULT_FIXED_FEE_LOVELACE; a test checks they match).
 * Kept here, free of MeshJS, so the landing page can quote it.
 *   percent = floor(total * bps / 10_000) per asset, plus `fixedLovelace`,
 *   topped up to the ledger's min-ADA of the fee output (~1 ada).
 */
export const PLATFORM_FEE_DEFAULTS = {
  /** 25 basis points = 0.25 % of the locked amount. */
  bps: 25,
  /** Fixed part, lovelace. */
  fixedLovelace: "0",
} as const;

export const EXPLORER = "https://preprod.cardanoscan.io";
export const EXPLORER_TX = `${EXPLORER}/transaction/`;
export const EXPLORER_ADDRESS = `${EXPLORER}/address/`;
export const EXPLORER_TOKEN_POLICY = `${EXPLORER}/tokenPolicy/`;

export const REPO_URL = "https://github.com/AFSoto/mi-proyecto";

/** The end-to-end demo run on preprod (README, "Test transactions (preprod)"). */
export const DEMO_TXS: ReadonlyArray<{ step: string; what: string; txHash: string }> = [
  {
    step: "Deploy reference script",
    what: "Publishes the stream validator once, so every later transaction references it instead of carrying it.",
    txHash: "1a6211bc4b2be756e70596a3179cafae094779567d05682fe401b4e0cece380f",
  },
  {
    step: "Mint tUSD",
    what: "10,000 tUSD test tokens to the company wallet.",
    txHash: "99da89345b2a508f8bba3a4adf226420f9108b4b87eed84ee98f54056bf44821",
  },
  {
    step: "Fund worker",
    what: "20 ada to the worker for network fees.",
    txHash: "e0e31233e2d0241a6119a1b43d0858b696143e9ae8a99f4d77c66c5bc406bf1e",
  },
  {
    step: "Create stream",
    what: "Locks 1,000 tUSD for the worker over 60 minutes, mints the seal and pays the platform fee (a flat 2 ada at the time of this demo; historical, the fee is now 0.25%).",
    txHash: "7ef4fffb068579eeb5010082b04fd7db0cf66d51e41c6a4bfa0b7536fd0bbb7a",
  },
  {
    step: "Partial claim",
    what: "The worker withdraws 88.888888 tUSD; the rest keeps streaming with its seal.",
    txHash: "3c3350f09001f650b8c7ee7981c21f7abf5970453bf9e36bc13340ae897a7fcb",
  },
  {
    step: "Cancel early",
    what: "Worker receives the 140.277778 tUSD earned so far, the company recovers 770.833334 tUSD, the seal is burned.",
    txHash: "737f53ca08201630f97fe59e7e5206c401ca2d3be68966c80b346fd64eeaef3a",
  },
];
