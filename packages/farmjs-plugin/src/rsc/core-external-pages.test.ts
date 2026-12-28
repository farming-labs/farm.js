import { describe, it } from "vitest";
import { buildAndBootIsolatedRscApp } from "./core-external.test-support.js";

describe("RSC core runtime bundling", () => {
  it.each([
    { name: "cache-variants", api: undefined, baseURL: "/api", mount: "/api" },
    { name: "nested-layouts", api: undefined, baseURL: "/api", mount: "/api" },
    { name: "i18n", api: undefined, baseURL: "/api", mount: "/api" },
    { name: "metadata-routes", api: undefined, baseURL: "/api", mount: "/api" },
  ])(
    "builds and boots an isolated RSC app with the $name API root",
    buildAndBootIsolatedRscApp,
    120_000,
  );
});
