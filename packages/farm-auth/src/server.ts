import { getFarmAuthRequest, getFarmAuthRuntime } from "./runtime.js";
import type { FarmAuthLookupOptions, FarmAuthSession, FarmAuthUser } from "./types.js";

async function readSession(options: FarmAuthLookupOptions = {}): Promise<FarmAuthSession | null> {
  const request = getFarmAuthRequest(options.request);
  const runtime = await getFarmAuthRuntime();
  // Read without refreshing. A refresh extends the session in the database and sends a new
  // cookie, and these helpers have no response to put that cookie on. A refresh here would use up
  // the one the auth route (`useAuth`, `getSession`) makes, so the browser's cookie would expire
  // on schedule however active the user is.
  const session = (await runtime.api.getSession({
    headers: request.headers,
    query: { disableRefresh: true },
  })) as FarmAuthSession | null;

  if (!session && options.required) {
    throw Response.json(
      {
        error: "Authentication required",
        code: "FARM_AUTH_REQUIRED",
      },
      { status: 401 },
    );
  }

  return session;
}

/**
 * Farm Auth server helpers. Use `required: true` when anonymous access should
 * immediately return a 401 response.
 */
function session(options: FarmAuthLookupOptions & { required: true }): Promise<FarmAuthSession>;
function session(options?: FarmAuthLookupOptions): Promise<FarmAuthSession | null>;
function session(options?: FarmAuthLookupOptions): Promise<FarmAuthSession | null> {
  return readSession(options);
}

function user(options: FarmAuthLookupOptions & { required: true }): Promise<FarmAuthUser>;
function user(options?: FarmAuthLookupOptions): Promise<FarmAuthUser | null>;
async function user(options?: FarmAuthLookupOptions): Promise<FarmAuthUser | null> {
  return (await readSession(options))?.user ?? null;
}

export const auth = { session, user };

export type {
  FarmAuthLookupOptions,
  FarmAuthSession,
  FarmAuthSessionData,
  FarmAuthUser,
} from "./types.js";
