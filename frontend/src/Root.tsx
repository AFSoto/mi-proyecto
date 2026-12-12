import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { motionAllowed } from "./motion";

import { routeFromHash, type Route } from "./route";
import { Landing } from "./ui/Landing";

// The dApp (MeshJS, WASM) loads only when the visitor launches it, so the
// landing page stays light.
const App = lazy(() => import("./App").then((m) => ({ default: m.App })));

const TITLES: Record<Route, string> = {
  landing: "Cauce · Money that flows by the second on Cardano",
  app: "Cauce · App (preprod)",
};

export function Root() {
  const [route, setRoute] = useState<Route>(() => routeFromHash(window.location.hash));
  const routeRef = useRef(route);

  useEffect(() => {
    const go = (next: Route) =>
      setRoute((prev) => {
        if (prev !== next) window.scrollTo({ top: 0, behavior: "instant" });
        return next;
      });
    const onHash = () => {
      const next = routeFromHash(window.location.hash);
      // Landing <-> app: a cross-fade with the View Transitions API where the
      // browser has it (and motion is allowed); otherwise the CSS enter fade.
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      if (next !== routeRef.current && motionAllowed() && typeof doc.startViewTransition === "function") {
        doc.startViewTransition(() => flushSync(() => go(next)));
      } else {
        go(next);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    routeRef.current = route;
    document.title = TITLES[route];
    // The landing is in English; the app's interface is in Spanish.
    document.documentElement.lang = route === "app" ? "es" : "en";
  }, [route]);

  if (route === "landing")
    return (
      <div className="route-view" key="landing">
        <Landing />
      </div>
    );
  return (
    <div className="route-view" key="app">
      <Suspense
        fallback={
          <div className="loading-screen" role="status">
            <span className="spinner" aria-hidden="true" /> Cargando la app…
          </div>
        }
      >
        <App />
      </Suspense>
    </div>
  );
}
