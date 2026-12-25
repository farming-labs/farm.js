// Typed here rather than with the plugin manager's own type: `@farm.js/react` builds its types from
// the island runtime's source, which would then take in the manager.
type ClientRuntime = { reportError(error: unknown, phase: "hydration"): Promise<void> };

/**
 * @internal Tells the client plugins' `error` hook, and farm dev's error overlay, that an island
 * failed. Its server HTML is put back, which handles the error as React sees it, so the browser
 * reports none for them to hear of.
 */
export function reportFarmIslandError(error: unknown): void {
  const runtime = (window as Window & { __FARM_CLIENT_RUNTIME__?: ClientRuntime })
    .__FARM_CLIENT_RUNTIME__;
  void runtime?.reportError(error, "hydration");
}
