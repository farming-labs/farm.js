import { expectTypeOf } from "vitest";
import {
  defineConfig,
  type FarmBluetoothPermissionOptions,
  type FarmCalendarsPermissionOptions,
  type FarmContactsPermissionOptions,
  type FarmDesktopPermission,
  type FarmDesktopPermissionsConfig,
  type FarmLocalNetworkPermissionOptions,
  type FarmLocationPermissionOptions,
  type FarmMobilePermission,
  type FarmMobilePermissionsConfig,
  type FarmPermissionOptions,
  type FarmPhotosPermissionOptions,
} from "../index";
import type * as ConfigEntry from "../config";
import { FARM_DESKTOP_PERMISSIONS, type ResolvedFarmDesktopPermissions } from "../desktop";
import type * as DesktopEntry from "../desktop";
import { FARM_MOBILE_PERMISSIONS, type ResolvedFarmMobilePermissions } from "../mobile";
import type * as MobileEntry from "../mobile";

// Compiled by the package type-check; nothing here runs.

// The name lists and the name unions cover each other.
expectTypeOf<(typeof FARM_MOBILE_PERMISSIONS)[number]>().toEqualTypeOf<FarmMobilePermission>();
expectTypeOf<(typeof FARM_DESKTOP_PERMISSIONS)[number]>().toEqualTypeOf<FarmDesktopPermission>();

// `@farm.js/core`, `/config`, `/mobile` and `/desktop` export the same types.
expectTypeOf<ConfigEntry.FarmMobilePermissionsConfig>().toEqualTypeOf<FarmMobilePermissionsConfig>();
expectTypeOf<ConfigEntry.FarmDesktopPermissionsConfig>().toEqualTypeOf<FarmDesktopPermissionsConfig>();
expectTypeOf<ConfigEntry.FarmLocationPermissionOptions>().toEqualTypeOf<FarmLocationPermissionOptions>();
expectTypeOf<MobileEntry.FarmMobilePermission>().toEqualTypeOf<FarmMobilePermission>();
expectTypeOf<MobileEntry.FarmMobilePermissionsConfig>().toEqualTypeOf<FarmMobilePermissionsConfig>();
expectTypeOf<MobileEntry.FarmBluetoothPermissionOptions>().toEqualTypeOf<FarmBluetoothPermissionOptions>();
expectTypeOf<MobileEntry.FarmPhotosPermissionOptions>().toEqualTypeOf<FarmPhotosPermissionOptions>();
expectTypeOf<DesktopEntry.FarmDesktopPermission>().toEqualTypeOf<FarmDesktopPermission>();
expectTypeOf<DesktopEntry.FarmPermissionOptions>().toEqualTypeOf<FarmPermissionOptions>();

// Each permission takes its sentence or its own options object.
expectTypeOf<FarmMobilePermissionsConfig["microphone"]>().toEqualTypeOf<
  string | FarmPermissionOptions | undefined
>();
expectTypeOf<FarmMobilePermissionsConfig["location"]>().toEqualTypeOf<
  string | FarmLocationPermissionOptions | undefined
>();
expectTypeOf<FarmMobilePermissionsConfig["calendars"]>().toEqualTypeOf<
  string | FarmCalendarsPermissionOptions | undefined
>();
expectTypeOf<FarmMobilePermissionsConfig["contacts"]>().toEqualTypeOf<
  string | FarmContactsPermissionOptions | undefined
>();
expectTypeOf<FarmMobilePermissionsConfig["localNetwork"]>().toEqualTypeOf<
  string | FarmLocalNetworkPermissionOptions | undefined
>();
// macOS has no options yet.
expectTypeOf<FarmDesktopPermissionsConfig["location"]>().toEqualTypeOf<
  string | FarmPermissionOptions | undefined
>();

// Resolved: every option filled in on mobile, the sentence on desktop.
expectTypeOf<ResolvedFarmMobilePermissions["location"]>().toEqualTypeOf<
  { description: string; background: boolean; precision: "precise" | "approximate" } | undefined
>();
expectTypeOf<ResolvedFarmMobilePermissions["photos"]>().toEqualTypeOf<
  { description: string; media: readonly ("images" | "video")[] } | undefined
>();
expectTypeOf<ResolvedFarmMobilePermissions["microphone"]>().toEqualTypeOf<
  { description: string } | undefined
>();
expectTypeOf<ResolvedFarmDesktopPermissions["camera"]>().toEqualTypeOf<string | undefined>();

defineConfig({
  mobile: {
    permissions: {
      microphone: "Talk to Notes by voice.",
      location: {
        description: "Finds notes near you.",
        background: true,
        precision: "approximate",
      },
      photos: { description: "Backs up your photos.", media: ["images", "video"] },
      bluetooth: { description: "Finds your scale.", advertise: true, neverForLocation: true },
      contacts: { description: "Shares a note.", write: true },
      calendars: { description: "Adds due dates.", access: "writeOnly" },
      localNetwork: { description: "Finds printers.", bonjour: ["_ipp._tcp"] },
      notifications: "Tells you when a note is shared.",
    },
  },
  desktop: {
    permissions: {
      microphone: "Notes records voice memos.",
      camera: { description: "Notes scans whiteboards." },
    },
  },
});

defineConfig({
  mobile: {
    permissions: {
      // @ts-expect-error not a permission name
      mic: "Talk.",
    },
  },
});

// defineConfig infers its argument, so TypeScript skips excess-property checks inside it; the
// runtime check names the unknown option. A block typed as the config type gets them.
export const mobileTypo: FarmMobilePermissionsConfig = {
  // @ts-expect-error not an option of location
  location: { description: "Near.", backgroud: true },
};

defineConfig({
  mobile: {
    permissions: {
      // @ts-expect-error precision is "precise" or "approximate"
      location: { description: "Near.", precision: "fine" },
    },
  },
});

defineConfig({
  mobile: {
    permissions: {
      // @ts-expect-error the object form needs its description
      camera: {},
    },
  },
});

defineConfig({
  mobile: {
    permissions: {
      // @ts-expect-error media lists "images" and "video"
      photos: { description: "Backs up.", media: ["audio"] },
    },
  },
});

export const desktopOption: FarmDesktopPermissionsConfig = {
  // @ts-expect-error macOS takes no location options
  location: { description: "Near.", background: true },
};

defineConfig({
  desktop: {
    permissions: {
      // @ts-expect-error not a macOS permission
      notifications: "Tells you.",
    },
  },
});
