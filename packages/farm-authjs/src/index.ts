import type { FarmIntegrationLogger } from "@farm.js/core";
import { createAuthRouteIntegration, methodNotAllowed } from "@farm.js/integration-utils";

type AuthJsMethod = "GET" | "POST";

export interface AuthJsHandlerSet {
  GET?: (request: Request) => Promise<Response> | Response;
  POST?: (request: Request) => Promise<Response> | Response;
}

export interface AuthJsInstance {
  handlers: AuthJsHandlerSet;
}

export interface AuthJsIntegrationInput {
  instance: AuthJsInstance;
  log?: FarmIntegrationLogger;
}

const AUTHJS_METHODS = ["GET", "POST"] as const;

// next-auth v4's NextAuth() is typed `any` and returns a Next.js API handler with no `handlers`,
// so check the shape here instead of failing on every request.
function assertAuthJsInstance(instance: unknown): asserts instance is AuthJsInstance {
  const handlers = (instance as { handlers?: Record<string, unknown> } | null | undefined)
    ?.handlers;
  const present = AUTHJS_METHODS.filter((method) => handlers?.[method] != null);

  if (present.length > 0 && present.every((method) => typeof handlers?.[method] === "function")) {
    return;
  }

  throw new TypeError(
    "@farm.js/authjs: instance must have handlers.GET and handlers.POST functions that take a " +
      "Request and return a Response. With @auth/core, pass { handlers: { GET: handler, POST: " +
      "handler } } where handler = (request) => Auth(request, config) and config.basePath is " +
      '"/api/auth".' +
      (typeof instance === "function"
        ? " The instance is a function: next-auth v4's NextAuth() returns a Next.js API route " +
          "handler, which Farm.js cannot mount."
        : "") +
      " See https://farmjs.dev/docs/integrations/auth/authjs.",
  );
}

export function authjs(input: AuthJsIntegrationInput) {
  assertAuthJsInstance(input?.instance);

  return createAuthRouteIntegration({
    type: "authjs",
    instance: input.instance,
    log: input.log,
    path: "/api/auth/[...nextauth]",
    methods: ["GET", "POST"],
    async handler(request: Request) {
      const method = request.method.toUpperCase() as AuthJsMethod;
      const handler = input.instance.handlers[method];

      if (!handler) {
        return methodNotAllowed(["GET", "POST"]);
      }

      return await handler(request);
    },
  });
}
