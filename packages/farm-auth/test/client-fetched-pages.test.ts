import { afterEach, expect, it, vi } from "vitest";
import { createFarmAuthClient } from "../src/client.js";

afterEach(() => vi.unstubAllGlobals());

it("drops the pages the router fetched before the visitor signed in, up or out", async () => {
  const clearCache = vi.fn();
  vi.stubGlobal("__FARM_SPA_ROUTER__", { clearCache });
  const fetch = vi.fn(async () => Response.json({ user: null, session: null, success: true }));
  vi.stubGlobal("fetch", fetch);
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

  // The server may have ended the session before the connection broke.
  const lost = new Error("connection lost");
  fetch.mockRejectedValue(lost);
  await expect(auth.signOut()).rejects.toBe(lost);
  expect(clearCache).toHaveBeenCalledTimes(4);
});
