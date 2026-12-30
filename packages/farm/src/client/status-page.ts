import type { FarmStatusError, FarmStatusRoute } from "../server/status-page";

type StatusPageProps = Record<string, unknown> & {
  __farmStatus?: FarmStatusRoute;
  error?: FarmStatusError;
};

/**
 * The route of an error or not-found page, which its document names in the page props
 * (server/status-page.ts): no pattern matches it at its URL. Null for an app page.
 */
export function readFarmStatusRoute<Loader>(
  props: StatusPageProps | null | undefined,
  path: string,
  loaders: Record<string, Loader>,
) {
  const status = props?.__farmStatus;
  if (!status) return null;
  return {
    path,
    layouts: status.layouts,
    params: (props.params ?? {}) as Record<string, string>,
    route: {
      pattern: status.key,
      navigation: "html-fragment" as const,
      pageShouldHydrate: status.page,
      hasIsolatedClientBoundaries: status.islands,
      islandStrategy: status.strategy,
      load: loaders[status.key] ?? null,
    },
  };
}

/** The props an error or not-found page renders with in the browser. */
export function createFarmStatusPageProps(props: StatusPageProps): Record<string, unknown> {
  const { __farmStatus: status, error, ...pageProps } = props;
  if (!status) return props;
  if (!status.key.startsWith("error:") || !error) return pageProps;
  return {
    ...pageProps,
    error: reviveFarmStatusError(error),
    // The page failed on the server, so trying again asks the server for it.
    reset: () => window.location.reload(),
  };
}

function reviveFarmStatusError(value: FarmStatusError): unknown {
  if (value.thrown) return value.message;
  const error = new Error(value.message) as Error & { digest?: string };
  if (value.name) error.name = value.name;
  if (value.stack) error.stack = value.stack;
  if (value.digest) error.digest = value.digest;
  return error;
}
