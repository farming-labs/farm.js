import {
  navigateViaRouter,
  usePathname,
  useSearchParams,
  type FarmRouterNavigateOptions,
} from "./client/router";
import { getActiveFarmSPARouter, loadFarmSPARouter } from "./client/router-runtime";
import { applyFarmBasePath, getFarmBasePath } from "./base-path";

export {
  getFarmRedirectError,
  isFarmNotFoundError,
  isFarmRedirectError,
  notFound,
  permanentRedirect,
  redirect,
} from "./navigation-errors";
export type { FarmRedirectSignal, FarmRedirectStatus } from "./navigation-errors";

export function useRouter() {
  const basePath = getFarmBasePath();
  return {
    push(href: string, navigateOptions?: FarmRouterNavigateOptions) {
      navigateViaRouter(href, basePath, false, navigateOptions);
    },
    replace(href: string, navigateOptions?: FarmRouterNavigateOptions) {
      navigateViaRouter(href, basePath, true, navigateOptions);
    },
    back() {
      if (typeof window !== "undefined") {
        window.history.back();
      }
    },
    forward() {
      if (typeof window !== "undefined") {
        window.history.forward();
      }
    },
    refresh() {
      if (typeof window === "undefined") return Promise.resolve();
      const router = getActiveFarmSPARouter();
      return router ? router.refresh() : loadFarmSPARouter().then((loaded) => loaded.refresh());
    },
    prefetch(href: string) {
      if (typeof window === "undefined") return Promise.resolve();
      const target = applyFarmBasePath(href, basePath);
      const router = getActiveFarmSPARouter();
      return router
        ? router.prefetch(target)
        : loadFarmSPARouter().then((loaded) => loaded.prefetch(target));
    },
  };
}

export { usePathname, useSearchParams };
