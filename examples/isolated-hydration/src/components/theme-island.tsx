"use client";
import { useTheme } from "@farm.js/core/theme/client";

export const island = "load";

export function ThemeIsland() {
  const { theme, toggleTheme } = useTheme();
  return (
    <button type="button" data-testid="theme" onClick={() => toggleTheme()}>
      {`theme: ${theme}`}
    </button>
  );
}
