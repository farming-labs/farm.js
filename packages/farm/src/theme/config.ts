import type { FarmThemeConfig, ResolvedFarmThemeConfig } from "./types";

export const DEFAULT_FARM_THEME_STORAGE_KEY = "farm-theme";

const STORAGE_KEY_PATTERN = /^[A-Za-z0-9._-]+$/;

export function resolveFarmThemeConfig(
  config: FarmThemeConfig | ResolvedFarmThemeConfig | false | undefined,
  basePath = "/",
): ResolvedFarmThemeConfig {
  if (isResolvedFarmThemeConfig(config)) {
    return config;
  }

  // `{ enabled: false }` turns the theme off; `{ enabled: true }` is the user config it looks
  // like, not a resolved one (it has no storage key or cookie path, and every page failed).
  if (!config || (config as { enabled?: unknown }).enabled === false) {
    return {
      enabled: false,
      default: "system",
      storageKey: DEFAULT_FARM_THEME_STORAGE_KEY,
      cookiePath: normalizeCookiePath(basePath),
    };
  }

  const storageKey = config.storageKey?.trim() || DEFAULT_FARM_THEME_STORAGE_KEY;
  if (!STORAGE_KEY_PATTERN.test(storageKey)) {
    throw new Error(
      "theme.storageKey may only contain letters, numbers, dots, underscores, and hyphens.",
    );
  }

  const defaultTheme = config.default ?? "system";
  if (defaultTheme !== "light" && defaultTheme !== "dark" && defaultTheme !== "system") {
    throw new Error('theme.default must be "light", "dark", or "system".');
  }

  return {
    enabled: true,
    default: defaultTheme,
    storageKey,
    cookiePath: normalizeCookiePath(basePath),
  };
}

function isResolvedFarmThemeConfig(
  config: FarmThemeConfig | ResolvedFarmThemeConfig | false | undefined,
): config is ResolvedFarmThemeConfig {
  return (
    !!config &&
    typeof (config as ResolvedFarmThemeConfig).enabled === "boolean" &&
    typeof (config as ResolvedFarmThemeConfig).storageKey === "string" &&
    typeof (config as ResolvedFarmThemeConfig).cookiePath === "string" &&
    typeof config.default === "string"
  );
}

function normalizeCookiePath(basePath: string): string {
  const normalized = `/${basePath}`.replace(/\/{2,}/g, "/");
  if (normalized === "/") return normalized;
  return normalized.replace(/\/$/, "");
}
