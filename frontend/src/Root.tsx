import { lazy, Suspense, useEffect, useState } from "react";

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

  useEffect(() => {
    const onHash = () => {
      const next = routeFromHash(window.location.hash);
      setRoute((prev) => {
        if (prev !== next) window.scrollTo(0, 0);
        return next;
      });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.title = TITLES[route];
    // The landing is in English; the app's interface is in Spanish.
    document.documentElement.lang = route === "app" ? "es" : "en";
  }, [route]);

  if (route === "landing") return <Landing />;
  return (
    <Suspense
      fallback={
        <div className="loading-screen" role="status">
          <span className="spinner" aria-hidden="true" /> Cargando la app…
        </div>
      }
    >
      <App />
    </Suspense>
  );
}
