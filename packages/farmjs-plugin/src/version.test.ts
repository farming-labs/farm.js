import { expect, it } from "vitest";
import packageJson from "../package.json";
import { version } from "./index.js";

it("exports the version declared in the @farm.js/plugin manifest", () => {
  expect(version).toBe(packageJson.version);
});
