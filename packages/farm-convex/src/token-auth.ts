import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const REFRESH_EVENT = "farm:convex-auth";

// Waits between attempts when nothing answers, two minutes in all.
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000, 30_000];
const REQUEST_TIMEOUT_MS = 30_000;
// Request Timeout, Too Early and Too Many Requests say nothing about the visitor.
const NO_ANSWER_STATUSES = new Set([408, 425, 429]);
// What differs between two tokens of the same visitor.
const PER_TOKEN_CLAIMS = new Set(["iat", "nbf", "exp", "jti"]);

/** Re-check the visitor's Convex token, for example right after signing in or out without a reload. */
export function refreshConvexAuth(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REFRESH_EVENT));
}

/** The visitor's token, `null` when nobody is signed in, or `undefined` without an answer. */
async function fetchToken(tokenPath: string): Promise<string | null | undefined> {
  try {
    const response = await fetch(tokenPath, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      // Safari has had it since version 16.
      signal: AbortSignal.timeout?.(REQUEST_TIMEOUT_MS),
    });
    if (response.status >= 500 || NO_ANSWER_STATUSES.has(response.status)) return undefined;
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    const token = typeof payload === "object" && payload ? Reflect.get(payload, "token") : null;
    return typeof token === "string" ? token : null;
  } catch {
    return undefined;
  }
}

/** Convex takes no token for a sign-out, so a lost connection or a failing server is asked again. */
async function fetchTokenWithRetries(tokenPath: string): Promise<string | null> {
  let token = await fetchToken(tokenPath);
  for (const delay of RETRY_DELAYS_MS) {
    if (token !== undefined) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    token = await fetchToken(tokenPath);
  }
  return token ?? null;
}

// Auth servers sign a new token for every request, so the tokens of one visitor differ in when they
// were issued. A token that is not a JWT stands for itself.
function readVisitor(token: string | null): string | null {
  if (token === null) return null;
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims: unknown = JSON.parse(atob(payload));
    if (typeof claims !== "object" || claims === null) return token;
    return JSON.stringify(
      Object.entries(claims)
        .filter(([name]) => !PER_TOKEN_CLAIMS.has(name))
        .sort(([left], [right]) => (left < right ? -1 : 1)),
    );
  } catch {
    return token;
  }
}

interface TokenAuthState {
  isLoading: boolean;
  /** The token Convex started with. It asks for newer ones itself. */
  token: string | null;
}

type UseTokenAuth = () => {
  isLoading: boolean;
  isAuthenticated: boolean;
  fetchAccessToken: (args: { forceRefreshToken: boolean }) => Promise<string | null>;
};

const hooksByPath = new Map<string, UseTokenAuth>();

function createTokenAuth(tokenPath: string): UseTokenAuth {
  return function useTokenAuth() {
    const [state, setState] = useState<TokenAuthState>({ isLoading: true, token: null });
    const latest = useRef<string | null>(null);

    const check = useCallback(async () => {
      const token = await fetchToken(tokenPath);
      if (token === undefined) {
        // Right after a laptop wakes up, for example. The visitor stays who they were.
        setState((current) => (current.isLoading ? { isLoading: false, token: null } : current));
        return;
      }
      const isSameVisitor = readVisitor(latest.current) === readVisitor(token);
      latest.current = token;
      setState((current) =>
        current.isLoading || !isSameVisitor ? { isLoading: false, token } : current,
      );
    }, []);

    useEffect(() => {
      void check();
      const recheck = () => void check();
      window.addEventListener(REFRESH_EVENT, recheck);
      window.addEventListener("focus", recheck);
      return () => {
        window.removeEventListener(REFRESH_EVENT, recheck);
        window.removeEventListener("focus", recheck);
      };
    }, [check]);

    // A new identity makes Convex start over: it drops its auth and every query result, and
    // <Authenticated> unmounts. So it changes with the visitor, not with every token.
    const fetchAccessToken = useCallback(
      async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
        if (!forceRefreshToken && latest.current) return latest.current;
        const known = latest.current;
        const token = await fetchTokenWithRetries(tokenPath);
        // A check can have found out who the visitor is while this request was waiting.
        if (latest.current !== known) return latest.current;
        latest.current = token;
        // Convex gives up on the visitor now, so a later check that finds them has to start it again.
        if (token === null) setState({ isLoading: false, token });
        return token;
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [state.token],
    );

    return useMemo(
      () => ({
        isLoading: state.isLoading,
        isAuthenticated: state.token !== null,
        fetchAccessToken,
      }),
      [state.isLoading, state.token, fetchAccessToken],
    );
  };
}

/** One stable hook per token path, as ConvexProviderWithAuth expects. */
export function readTokenAuth(tokenPath: string): UseTokenAuth {
  let hook = hooksByPath.get(tokenPath);
  if (!hook) {
    hook = createTokenAuth(tokenPath);
    hooksByPath.set(tokenPath, hook);
  }
  return hook;
}
