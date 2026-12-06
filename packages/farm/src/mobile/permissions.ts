// The names `mobile.permissions` accepts. Kept apart from config.ts so `@farm.js/core/mobile` can
// export them without loading the config code: mobile shells check their tables against it.
import type { FarmMobilePermission } from "./config";

/** Every key `mobile.permissions` accepts, in the order configs and docs list them. */
export const FARM_MOBILE_PERMISSIONS = [
  "microphone",
  "camera",
  "location",
  "photos",
  "savePhotos",
  "speechRecognition",
  "bluetooth",
  "contacts",
  "calendars",
  "reminders",
  "music",
  "motion",
  "notifications",
  "biometrics",
  "localNetwork",
  "tracking",
] as const satisfies readonly FarmMobilePermission[];
