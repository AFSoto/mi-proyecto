// Tiny hash router: "#/app" is the dApp, anything else is the landing page
// (so in-page anchors such as "#how" keep working on the landing).

export type Route = "landing" | "app";

export const APP_HASH = "#/app";
export const LANDING_HASH = "#/";

export function routeFromHash(hash: string): Route {
  return hash === APP_HASH || hash.startsWith(APP_HASH + "/") || hash.startsWith(APP_HASH + "?") ? "app" : "landing";
}
