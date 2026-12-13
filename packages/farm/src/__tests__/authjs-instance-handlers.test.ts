// @vitest-environment node

import { describe, expect, it } from "vitest";
import { authjs, type AuthJsInstance } from "../../../farm-authjs/src/index";
import { dispatchIntegrationRequest } from "../integrations";

const ORIGIN = "https://app.example.com";

// next-auth v4 (the `latest` tag) returns a Next.js API route handler from NextAuth(options):
// a function with no `handlers` object. Its types declare the result as `any`.
function nextAuthV4Instance() {
  return async function nextAuthApiHandler(_req: unknown, _res: unknown) {};
}

function dispatch(instance: AuthJsInstance, request: Request) {
  return dispatchIntegrationRequest(
    { integration: authjs({ instance }), config: {}, isDev: false, isProd: true },
    request,
  );
}

describe("authjs instance", () => {
  it("rejects next-auth v4's NextAuth() result when the integration is created", () => {
    const instance: AuthJsInstance = nextAuthV4Instance() as any;

    expect(() => authjs({ instance })).toThrow(TypeError);
    expect(() => authjs({ instance })).toThrow(
      /handlers\.GET[\s\S]*@auth\/core[\s\S]*next-auth v4/,
    );
  });

  it.each([
    ["no instance", undefined],
    ["no handlers", {}],
    ["an empty handlers object", { handlers: {} }],
    [
      "a handler that is not a function",
      { handlers: { GET: "GET", POST: async () => new Response() } },
    ],
  ])("rejects an instance with %s", (_label, instance) => {
    expect(() => authjs({ instance: instance as any })).toThrow(/@farm\.js\/authjs/);
  });

  it("delegates GET and POST to the instance handlers", async () => {
    const seen: string[] = [];
    const handler = (request: Request) => {
      seen.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ ok: true });
    };
    const instance = { handlers: { GET: handler, POST: handler } };

    const get = await dispatch(instance, new Request(`${ORIGIN}/api/auth/session`));
    const post = await dispatch(
      instance,
      new Request(`${ORIGIN}/api/auth/signout`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: "csrfToken=token",
      }),
    );

    expect(get?.status).toBe(200);
    expect(post?.status).toBe(200);
    expect(seen).toEqual(["GET /api/auth/session", "POST /api/auth/signout"]);
  });

  it("answers 405 for a method the instance does not handle", async () => {
    const instance = { handlers: { GET: () => Response.json(null) } };

    const response = await dispatch(
      instance,
      new Request(`${ORIGIN}/api/auth/signout`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: "csrfToken=token",
      }),
    );

    expect(response?.status).toBe(405);
    expect(response?.headers.get("allow")).toBe("GET, POST");
  });
});
