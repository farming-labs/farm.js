import { describe, it } from "vitest";
import { buildAndBootIsolatedRscApp } from "./core-external.test-support.js";

describe("RSC core runtime bundling", () => {
  it.each([
    { name: "default", api: undefined, baseURL: "/api", mount: "/api" },
    {
      name: "custom",
      api: {
        basePath: async ({ mode }: { mode: string }) =>
          mode === "production" ? "/backend" : "/dev-backend",
      },
      baseURL: "/backend",
      mount: "/backend",
    },
    { name: "root", api: { basePath: "/" }, baseURL: "/", mount: "" },
    {
      name: "external",
      api: { baseURL: "https://api.example.test/v1" },
      baseURL: "https://api.example.test/v1",
      mount: "/api",
    },
  ])(
    "builds and boots an isolated RSC app with the $name API root",
    buildAndBootIsolatedRscApp,
    120_000,
  );
});
