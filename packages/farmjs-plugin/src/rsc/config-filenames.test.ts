import { FARM_CONFIG_FILENAMES as CORE_FARM_CONFIG_FILENAMES } from "@farm.js/core/server";
import { describe, expect, it } from "vitest";
import { FARM_CONFIG_FILENAMES } from "./config-filenames.js";

describe("RSC plugin config file names", () => {
  it("matches the names and order @farm.js/core loads", () => {
    expect(FARM_CONFIG_FILENAMES).toEqual(CORE_FARM_CONFIG_FILENAMES);
  });
});
