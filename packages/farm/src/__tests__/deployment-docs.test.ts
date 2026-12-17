// @vitest-environment node

import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { proxy } from "hono/proxy";
import { expect, it, vi } from "vitest";

it("passes login redirects through the documented skew proxy", async ({ onTestFinished }) => {
  const page = await readFile(
    new URL("../../../../docs/src/app/docs/deployment/page.md", import.meta.url),
    "utf8",
  );
  const helper = page.match(/^const proxyTo = [\s\S]*?^};/m);
  expect(helper).not.toBeNull();
  const code = stripTypeScriptTypes(helper![0]);
  const proxyTo = new Function("proxy", `${code}\nreturn proxyTo;`)(proxy);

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
