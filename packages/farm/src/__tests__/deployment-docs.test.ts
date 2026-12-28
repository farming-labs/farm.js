// @vitest-environment node

import { readFile } from "node:fs/promises";
import { createProxy, createSkewRouter } from "@farming-labs/skew";
import { expect, it, vi } from "vitest";
import { prepareServerActionRequest, resolveServerActionsConfig } from "../server-action-security";

async function readSkewExample() {
  const page = await readFile(
    new URL("../../../../docs/src/app/docs/deployment/page.md", import.meta.url),
    "utf8",
  );
  const section = page.split("### Keep open pages on their release")[1].split(/^##+ /m, 1)[0];
  const example = section.match(/^const releases = [\s\S]*?^\}\);/m);
  expect(example).not.toBeNull();
  const route = new Function(
    "createProxy",
    "createSkewRouter",
    "serve",
    example![0].replace(/^serve\(/m, "return serve("),
  )(
    createProxy,
    createSkewRouter,
    ({ fetch }: { fetch: ReturnType<typeof createSkewRouter> }) => fetch,
  );
  return { section, route };
}

it("passes login redirects through the documented skew proxy", async ({ onTestFinished }) => {
  const { route } = await readSkewExample();
  const cookie = "session=abc; Path=/; HttpOnly";
  const headers = { Location: "/account", "Set-Cookie": cookie };
  const redirect = new Response(null, { status: 303, headers });
  const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(redirect);
  onTestFinished(() => upstream.mockRestore());

  const request = new Request("https://app.test/login", { method: "POST" });
  const response = await route(request);
  expect(upstream).toHaveBeenCalledWith(
    "http://127.0.0.1:3002/login",
    expect.objectContaining({
      method: "POST",
      redirect: "manual",
    }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/account");
  expect(response.headers.getSetCookie()).toEqual([cookie]);
});

it("validates HTTPS actions through the HTTP skew proxy", async ({ onTestFinished }) => {
  const { section, route } = await readSkewExample();
  const origins = section.match(/serverActions:\s*\{\s*allowedOrigins:\s*(\[[^\]]*\])/);
  const config = resolveServerActionsConfig(
    origins ? { allowedOrigins: JSON.parse(origins[1]) } : undefined,
  );
  const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    expect(request.url).toBe("http://127.0.0.1:3001/account");
    expect(request.headers.get("x-farm-deployment-id")).toBe("a1b2c3");
    const { body } = await prepareServerActionRequest(
      request,
      config,
      "javascript",
      request.headers.get("x-farm-action-id"),
    );
    return new Response(body);
  });
  onTestFinished(() => upstream.mockRestore());

  const publicOrigin = "https://app.example.com";
  const post = (origin: string) =>
    route(
      new Request(`${publicOrigin}/account`, {
        method: "POST",
        headers: {
          host: "app.example.com",
          origin,
          "sec-fetch-site": origin === publicOrigin ? "same-origin" : "same-site",
          "content-type": "text/plain; charset=utf-8",
          "x-farm-action-id": "save",
          "x-farm-deployment-id": "a1b2c3",
        },
        body: "[]",
      }),
    );

  const response = await post(publicOrigin);
  expect(await response.text()).toBe("[]");
  await expect(post("https://other.example.com")).rejects.toMatchObject({
    cause: { code: "INVALID_ORIGIN", status: 403 },
  });
});
