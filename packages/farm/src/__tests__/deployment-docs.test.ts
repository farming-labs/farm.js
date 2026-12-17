// @vitest-environment node

import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { proxy } from "hono/proxy";
import { expect, it, vi } from "vitest";
import { prepareServerActionRequest, resolveServerActionsConfig } from "../server-action-security";

async function readSkewExample() {
  const page = await readFile(
    new URL("../../../../docs/src/app/docs/deployment/page.md", import.meta.url),
    "utf8",
  );
  const helper = page.match(/^const proxyTo = [\s\S]*?^};/m);
  expect(helper).not.toBeNull();
  const code = stripTypeScriptTypes(helper![0]);
  const proxyTo = new Function("proxy", `${code}\nreturn proxyTo;`)(proxy);
  const section = page.slice(helper!.index).split(/^##+ /m, 1)[0];
  return { section, proxyTo };
}

it("passes login redirects through the documented skew proxy", async ({ onTestFinished }) => {
  const { proxyTo } = await readSkewExample();
  const cookie = "session=abc; Path=/; HttpOnly";
  const headers = { Location: "/account", "Set-Cookie": cookie };
  const redirect = new Response(null, { status: 303, headers });
  const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(redirect);
  onTestFinished(() => upstream.mockRestore());

  const request = new Request("https://app.test/login", { method: "POST" });
  const response = await proxyTo("https://release.test")(request);
  expect(upstream).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://release.test/login",
      method: "POST",
      redirect: "manual",
    }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/account");
  expect(response.headers.getSetCookie()).toEqual([cookie]);
});

it("validates HTTPS actions through the HTTP skew proxy", async ({ onTestFinished }) => {
  const { section, proxyTo } = await readSkewExample();
  const origins = section.match(/serverActions:\s*\{\s*allowedOrigins:\s*(\[[^\]]*\])/);
  const config = resolveServerActionsConfig(
    origins ? { allowedOrigins: JSON.parse(origins[1]) } : undefined,
  );
  const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const request = new Request(input);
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

  const release = proxyTo("http://127.0.0.1:3001");
  const publicOrigin = "https://app.example.com";
  const post = (origin: string) =>
    release(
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
    code: "INVALID_ORIGIN",
    status: 403,
  });
});
