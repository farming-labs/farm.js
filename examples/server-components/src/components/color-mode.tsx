"use client";
import { useTheme } from "@farm.js/core/theme/client";

export function ColorModeButton() {
  const { theme, toggleTheme } = useTheme();
  return (
    <button type="button" onClick={() => toggleTheme()}>
      {`Browser: ${theme}`}
    </button>
  );
}
