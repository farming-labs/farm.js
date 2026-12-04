// The names `desktop.permissions` accepts. Kept apart from config.ts so `@farm.js/core/desktop`
// can export them without loading the config code: shell adapters check their tables against it.
import type { FarmDesktopPermissionsConfig } from "./config";

/** Every key `desktop.permissions` accepts, in the order configs and docs list them. */
export const FARM_DESKTOP_PERMISSIONS = [
  "microphone",
  "camera",
  "location",
  "speechRecognition",
  "bluetooth",
  "contacts",
  "calendars",
  "reminders",
  "photos",
  "music",
  "motion",
  "documents",
  "downloads",
  "desktop",
] as const satisfies readonly (keyof FarmDesktopPermissionsConfig)[];
