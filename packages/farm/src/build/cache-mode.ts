type FarmBuildCacheMode = "off" | "default" | "all";

/**
 * `FARM_BUILD_CACHE`: unset reuses an unchanged build that prerendered no pages, `1` also reuses
 * one that did, and `0` always builds. A prerendered page can show what no file holds (a CMS, a
 * database, the date), so reusing it is the app's call.
 */
export function readFarmBuildCacheMode(): FarmBuildCacheMode {
  const value = process.env.FARM_BUILD_CACHE;
  if (value === undefined || value === "") return "default";
  if (value === "0") return "off";
  if (value === "1") return "all";
  throw new Error(
    `FARM_BUILD_CACHE must be "0" to always build or "1" to also reuse builds that prerender ` +
      `pages; got "${value}".`,
  );
}
