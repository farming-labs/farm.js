import { createClerkClient, type ClerkClient } from "@clerk/backend";
import type { FarmIntegrationHandlerContext, FarmIntegrationLogger } from "@farm.js/core";
import { defineIntegration, forwardIntegrationSetCookies } from "@farm.js/core/integrations";
import {
  createDocumentNavigationMatchers,
  integrationConfig,
  normalizeMatchers,
} from "@farm.js/integration-utils";

export interface ClerkIntegrationInput {
  /** Existing Clerk backend client. When provided, Farm does not construct its own client. */
  instance?: ClerkIntegrationInstance;
  publishableKey?: string;
  secretKey?: string;
  signInUrl?: string;
  signUpUrl?: string;
  protectedRoutes?: string | string[];
  authorizedParties?: string[];
  providerProps?: Record<string, unknown>;
  log?: FarmIntegrationLogger;
}

export type ClerkIntegrationInstance = ClerkClient;

interface ResolvedClerkConfig {
  publishableKey: string;
  secretKey?: string;
}

function resolveClerkKeys(input: ClerkIntegrationInput): ResolvedClerkConfig {
  const publishableKey =
    input.publishableKey ??
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ??
    process.env.CLERK_PUBLISHABLE_KEY ??
    "";
  const secretKey = input.secretKey ?? process.env.CLERK_SECRET_KEY ?? "";

  if (!publishableKey || (!input.instance && !secretKey)) {
    throw new Error(
      "Clerk integration requires a publishable key and either a Clerk instance or CLERK_SECRET_KEY.",
    );
  }

  return {
    publishableKey,
    secretKey: secretKey || undefined,
  };
}

/**
 * The path and query string a signed-out visitor returns to after signing in.
 * Clerk's own `__clerk_*` parameters (handshake token, dev browser JWT, ...)
 * belong to this request only: replaying them after sign-in would rerun a
 * stale handshake.
 */
function signInReturnPath(url: URL): string {
  const clerkParams = [...url.searchParams.keys()].filter((name) => name.startsWith("__clerk_"));
  if (clerkParams.length === 0) {
    return `${url.pathname}${url.search}`;
  }
  const returnUrl = new URL(url);
  for (const name of clerkParams) {
    returnUrl.searchParams.delete(name);
  }
  return `${returnUrl.pathname}${returnUrl.search}`;
}

export function clerk(input: ClerkIntegrationInput = {}) {
  const { publishableKey, secretKey } = resolveClerkKeys(input);
  const protectedMatchers = normalizeMatchers(input.protectedRoutes);
  const signInUrl = input.signInUrl ?? "/sign-in";
  const signUpUrl = input.signUpUrl ?? "/sign-up";

  let cachedClient: ClerkClient | null = null;
  const getClient = () => {
    if (input.instance) {
      return input.instance;
    }
    if (cachedClient) {
      return cachedClient;
    }

    cachedClient = createClerkClient({
      publishableKey,
      secretKey: secretKey!,
    });
    return cachedClient;
  };

  return defineIntegration({
    category: "auth",
    type: "clerk",
    instance: {
      publishableKey,
      secretKey: "[redacted]",
      protectedRoutes: protectedMatchers,
    },
    config: integrationConfig<ResolvedClerkConfig>({
      label: "Clerk integration",
      env: {
        publishableKey: ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_PUBLISHABLE_KEY"],
        secretKey: "CLERK_SECRET_KEY",
      },
      input: {
        publishableKey,
        secretKey,
      },
      required: input.instance ? ["publishableKey"] : ["publishableKey", "secretKey"],
    }),
    log: input.log,
    providers: [
      {
        name: "clerk-provider",
        type: "clerk",
        props: {
          publishableKey,
          ...input.providerProps,
        },
      },
    ],
    documentNavigations: [
      {
        matcher: createDocumentNavigationMatchers(signInUrl, signUpUrl),
      },
    ],
    middleware:
      protectedMatchers.length > 0
        ? [
            {
              matcher: protectedMatchers,
              async handler(request: Request, context: FarmIntegrationHandlerContext) {
                const clerkClient = getClient();
                const requestUrl = new URL(request.url);
                const requestState = await clerkClient.authenticateRequest(request, {
                  authorizedParties: input.authorizedParties?.length
                    ? input.authorizedParties
                    : [requestUrl.origin],
                });

                const headers = new Headers(requestState.headers);
                const location = headers.get("location");
                const hasHandshakeParam = requestUrl.searchParams.has("__clerk_handshake");

                if (hasHandshakeParam && !requestState.isAuthenticated) {
                  const redirectUrl = new URL(signInUrl, request.url);
                  redirectUrl.searchParams.set("redirect_url", signInReturnPath(requestUrl));
                  headers.set("location", redirectUrl.toString());

                  return new Response(null, {
                    status: 307,
                    headers,
                  });
                }

                const shouldForwardClerkResponse =
                  requestState.status === "handshake" || (!!location && headers.has("set-cookie"));

                if (shouldForwardClerkResponse) {
                  return new Response(null, {
                    status: 307,
                    headers,
                  });
                }

                if (!requestState.isAuthenticated) {
                  const redirectUrl = new URL(signInUrl, request.url);
                  redirectUrl.searchParams.set("redirect_url", signInReturnPath(requestUrl));
                  return Response.redirect(redirectUrl, 307);
                }

                // A signed-in state can still carry cookies: when the session
                // token has expired and a refresh cookie is present, Clerk
                // refreshes the session through its Backend API and returns the
                // new session cookies. The request continues to the page, so
                // hand them to the runtime; dropping them makes every document
                // request refresh again.
                forwardIntegrationSetCookies(context, headers.getSetCookie());
              },
            },
          ]
        : [],
  });
}
