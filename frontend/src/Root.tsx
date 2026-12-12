import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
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

/**
 * Last-resort guard: a render error in the app shows a message with a reload
 * button instead of a blank page. (A common cause is a browser translator or
 * extension rewriting text React manages; the app is marked translate="no".)
 */
class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("App render error", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="loading-screen" role="alert">
        <p>
          <span>La página tuvo un error al actualizarse. Si tienes activado el traductor del navegador o una extensión que modifica la página, desactívalos para este sitio.</span>
        </p>
        <button type="button" className="primary" onClick={() => window.location.reload()}>
          Recargar
        </button>
      </div>
    );
  }
}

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
    // translate="no": browser translators replace text nodes React still
    // manages, which crashes re-renders ("removeChild ... not a child").
    <div className="route-view" key="app" translate="no">
      <AppErrorBoundary>
      <Suspense
        fallback={
          <div className="loading-screen" role="status">
            <span className="spinner" aria-hidden="true" /> Cargando la app…
          </div>
        }
      >
        <App />
      </Suspense>
      </AppErrorBoundary>
    </div>
  );
}
