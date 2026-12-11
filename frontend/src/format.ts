// Amounts, dates and labels. All values are bigint base units; nothing here
// goes through floating point.

export const DECIMALS = 6;

/**
 * Parse a decimal amount typed by a person ("1000", "12,5", "0.000001") into
 * base units with `decimals` digits. Returns null for anything else: no
 * exponents, signs, spaces inside the number or more decimals than allowed.
 */
export function parseAmount(text: string, decimals = DECIMALS): bigint | null {
  const t = text.trim().replace(",", ".");
  const m = /^(\d{1,15})(?:\.(\d*))?$/.exec(t);
  if (!m) return null;
  const frac = m[2] ?? "";
  if (frac.length > decimals) return null;
  return BigInt(m[1]!) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

/** Base units as a decimal string with thousands separators ("1.234,567891"). */
export function formatUnits(q: bigint, decimals = DECIMALS, minFraction = 0): string {
  const neg = q < 0n;
  const abs = neg ? -q : q;
  const base = 10n ** BigInt(decimals);
  const int = (abs / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  let frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  if (frac.length < minFraction) frac = frac.padEnd(minFraction, "0");
  return (neg ? "-" : "") + int + (frac ? "," + frac : "");
}

export type AssetInfo = { unit: string; policyId: string; assetName: string };

/** Readable asset name: "ADA", the UTF-8 name when printable, else hex. */
export function assetLabel(a: Pick<AssetInfo, "policyId" | "assetName">): string {
  if (a.policyId === "") return "ADA";
  const name = hexToPrintable(a.assetName);
  return name ?? `0x${a.assetName}`;
}

function hexToPrintable(hex: string): string | null {
  if (!/^([0-9a-f]{2})*$/i.test(hex) || hex.length === 0) return null;
  try {
    const bytes = new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
    const s = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return /^[\x20-\x7e]+$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

/** Amount with its asset ("12,5 tUSD"); ADA and tUSD use 6 decimals, other tokens 0. */
export function formatAsset(q: bigint, a: Pick<AssetInfo, "policyId" | "assetName">, opts: { tusdUnit?: string } = {}): string {
  const decimals = a.policyId === "" || a.policyId + a.assetName === opts.tusdUnit ? DECIMALS : 0;
  return `${formatUnits(q, decimals)} ${assetLabel(a)}`;
}

/** "abcd1234…ef90" for long hashes and addresses (full value in a title). */
export function shorten(s: string, head = 10, tail = 6): string {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

const DATE_FMT = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "medium" });
export function formatDate(ms: number): string {
  return DATE_FMT.format(new Date(ms));
}

/** "2 d 3 h", "4 min 5 s" (for durations and countdowns). */
export function formatDuration(ms: number): string {
  if (ms <= 0) return "0 s";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${sec} s`;
  return `${sec} s`;
}

/** Rate per second of a stream, in base units (for "x tUSD/s"). */
export function ratePerSecond(total: bigint, startTime: number, endTime: number): bigint {
  const secs = BigInt(Math.max(1, Math.floor((endTime - startTime) / 1000)));
  return total / secs;
}

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/** Parse <input type="datetime-local">; null when blank or invalid. */
export function fromLocalInput(v: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}
