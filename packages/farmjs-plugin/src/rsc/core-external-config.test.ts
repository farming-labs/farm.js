import { describe, it } from "vitest";
import { buildAndBootIsolatedRscApp } from "./core-external.test-support.js";

describe("RSC core runtime bundling", () => {
  it.each([
    { name: "config-middleware", api: undefined, baseURL: "/api", mount: "/api" },
    { name: "base-path", api: undefined, baseURL: "/api", mount: "/api" },
    { name: "trailing-slash", api: undefined, baseURL: "/api", mount: "/api" },
    { name: "config-routes", api: undefined, baseURL: "/api", mount: "/api" },
  ])(
    "builds and boots an isolated RSC app with the $name API root",
    buildAndBootIsolatedRscApp,
    120_000,
  );
});
