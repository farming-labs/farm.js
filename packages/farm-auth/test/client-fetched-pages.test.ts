import { afterEach, expect, it, vi } from "vitest";
import { createFarmAuthClient } from "../src/client.js";

afterEach(() => vi.unstubAllGlobals());

it("drops the pages the router fetched before the visitor signed in, up or out", async () => {
  const clearCache = vi.fn();
  vi.stubGlobal("__FARM_SPA_ROUTER__", { clearCache });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ user: null, session: null, success: true })),
  );
  const auth = createFarmAuthClient({ baseURL: "http://localhost:3000" });
  const credentials = { email: "ada@example.com", password: "correct-horse-battery-staple" };

  await auth.getSession();
  expect(clearCache).not.toHaveBeenCalled();
  await auth.signUp({ ...credentials, name: "Ada" });
  expect(clearCache).toHaveBeenCalledTimes(1);
  await auth.signIn(credentials);
  expect(clearCache).toHaveBeenCalledTimes(2);
  await auth.signOut();
  expect(clearCache).toHaveBeenCalledTimes(3);
});
