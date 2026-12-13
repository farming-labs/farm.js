import {
  navigateViaRouter,
  usePathname,
  useSearchParams,
  type FarmRouterNavigateOptions,
} from "./client/router";
import { getActiveFarmSPARouter } from "./client/router-runtime";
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
      return getActiveFarmSPARouter()?.refresh() ?? Promise.resolve();
    },
    prefetch(href: string) {
      if (typeof window === "undefined") return Promise.resolve();
      return (
        getActiveFarmSPARouter()?.prefetch(applyFarmBasePath(href, basePath)) ?? Promise.resolve()
      );
    },
  };
}

export { usePathname, useSearchParams };
