import { lazy, useState, type ComponentType } from "react";
import type { PageLoader } from "./pages";

/** A route's page: rendered directly once its code is in hand (the usual case,
 *  since every page's code is fetched in the background), through Suspense
 *  only before then. Chosen once per mount, so a page never remounts. */
export function page<M, P extends object>(load: PageLoader<M>, pick: (module: M) => ComponentType<P>) {
  const Lazy = lazy(() => load().then(module => ({ default: pick(module) })));
  return function Page(props: P) {
    const [Component] = useState<ComponentType<P>>(() => load.module ? pick(load.module) : Lazy);
    return <Component {...props} />;
  };
}
