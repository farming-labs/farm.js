export interface ResolveCallbackSettingsInput {
  callbackUrl?: string;
  callbackPath?: string;
  defaultPath: string;
  label: string;
}

export function getOrigin(request: Request, configuredBaseUrl?: string): string {
  return configuredBaseUrl || new URL(request.url).origin;
}

export function getReturnTo(rawValue: unknown, fallback = "/"): string {
  // Must be a same-origin, root-relative path. A bare startsWith("/") check is
  // not enough: "//evil.com" (protocol-relative) and "/\evil.com" (browsers
  // and the URL parser treat "\" as "/") both begin with "/" yet resolve to a
  // foreign origin when passed to `new URL(returnTo, origin)`, giving an open
  // redirect after a legitimate login. A JSON body can also carry a number,
  // array, or object here, which falls back too.
  if (typeof rawValue !== "string" || !isSameOriginRootRelativePath(rawValue)) {
    return fallback;
  }

  return rawValue;
}

export function toAbsoluteUrl(
  pathOrUrl: string,
  request: Request,
  configuredBaseUrl?: string,
): URL {
  try {
    return new URL(pathOrUrl);
  } catch {
    return new URL(pathOrUrl, getOrigin(request, configuredBaseUrl));
  }
}

export function withSearchParams(url: URL, params: Record<string, string | null | undefined>): URL {
  for (const [key, value] of Object.entries(params)) {
    if (value == null || value === "") {
      continue;
    }

    url.searchParams.set(key, value);
  }

  return url;
}

export function resolveAppPath(path: string | undefined, label: string): string | undefined {
  if (!path) {
    return undefined;
  }

  if (!isSameOriginRootRelativePath(path)) {
    throw new Error(`${label} must be a same-origin root-relative path.`);
  }

  return path;
}

function isSameOriginRootRelativePath(value: string): boolean {
  if (!value.startsWith("/")) return false;
  // The URL parser removes ASCII tab, carriage return, and line feed before
  // parsing. Reject them before resolution so `/\n/evil.example` cannot turn
  // into the protocol-relative URL `//evil.example`.
  if (/[\t\n\r]/.test(value)) return false;

  const trustedOrigin = "https://farm.invalid";
  try {
    return new URL(value, trustedOrigin).origin === trustedOrigin;
  } catch {
    return false;
  }
}

export function resolveCallbackSettings(
  input: ResolveCallbackSettingsInput,
  configuredBaseUrl?: string,
): {
  callbackPath: string;
  getCallbackUrl: (request: Request, params?: Record<string, string | null | undefined>) => string;
} {
  if (input.callbackUrl) {
    let parsedUrl: URL;

    try {
      parsedUrl = new URL(input.callbackUrl);
    } catch {
      throw new Error(`${input.label} callbackUrl must be an absolute URL.`);
    }

    if (input.callbackPath && input.callbackPath !== parsedUrl.pathname) {
      throw new Error(
        `${input.label} callbackUrl pathname must match callbackPath when both are provided.`,
      );
    }

    return {
      callbackPath: input.callbackPath ?? parsedUrl.pathname,
      getCallbackUrl(_request: Request, params = {}) {
        return withSearchParams(new URL(parsedUrl.toString()), params).toString();
      },
    };
  }

  const callbackPath = input.callbackPath ?? input.defaultPath;
  return {
    callbackPath,
    getCallbackUrl(request: Request, params = {}) {
      return withSearchParams(
        new URL(callbackPath, getOrigin(request, configuredBaseUrl)),
        params,
      ).toString();
    },
  };
}
