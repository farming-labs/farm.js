"use client";

import { useSyncExternalStore } from "react";
import {
  getThemeHydrationSnapshot,
  getTheme,
  setTheme,
  subscribeTheme,
  toggleTheme,
} from "./runtime";
import type { FarmThemePreference, FarmThemeSnapshot, FarmResolvedTheme } from "./types";

export { getTheme, setTheme, toggleTheme } from "./runtime";

export interface UseThemeResult extends FarmThemeSnapshot {
  setTheme(theme: FarmThemePreference): void;
  toggleTheme(): FarmResolvedTheme;
}

export function useTheme(): UseThemeResult {
  const snapshot = useSyncExternalStore(subscribeTheme, getTheme, getThemeHydrationSnapshot);
  return {
    ...snapshot,
    setTheme,
    toggleTheme,
  };
}
