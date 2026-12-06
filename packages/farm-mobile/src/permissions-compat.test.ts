import os from "node:os";
import { describe, expect, it } from "vitest";
import type { MobileShellContext } from "@farm.js/core/mobile";
import { resolveFarmMobileConfig } from "../../farm/src/mobile/config";
import { createAndroidProject } from "./android/index";
import { createIosProject } from "./ios/index";

// The snapshots were written by the shells and core from before `mobile.permissions` took
// objects, so a config of sentences must keep producing exactly these files.

const SENTENCES = {
  microphone: "Talk to Notes by voice.",
  camera: "Take a photo for a note.",
  location: ' Tags notes with "where" & <when>. ',
  photos: "Attach photos to notes.",
  savePhotos: "Save images to your photos.",
};

const CASES: Record<
  string,
  Pick<MobileShellContext["mobile"], "modules"> & { permissions?: object }
> = {
  none: { modules: {} },
  sentences: { permissions: SENTENCES, modules: {} },
  "with-modules": {
    permissions: { microphone: "Talk.", camera: "Scans receipts." },
    modules: {
      Device: {
        permissions: ["android.permission.VIBRATE", "android.permission.RECORD_AUDIO"],
        usage: { NSCameraUsageDescription: "Scans receipts." },
        web: false,
      },
    },
  },
};

function context(
  target: MobileShellContext["os"],
  command: MobileShellContext["command"],
  { permissions, modules }: (typeof CASES)[string],
): MobileShellContext {
  const server = command === "build" ? "https://notes.example.com" : "http://10.0.2.2:3000";
  const resolved = resolveFarmMobileConfig(
    { permissions } as never,
    { root: os.tmpdir(), routes: ["/", "/notes"] },
    { os: target, command },
  ).permissions;
  return {
    root: "/app",
    os: target,
    command,
    basePath: "",
    projectDir: `/app/.farm/output/mobile/${target}`,
    mobile: {
      name: "Notes",
      id: "com.example.notes",
      ...(command === "build" ? { server } : {}),
      tabs: [],
      routes: {},
      native: {
        engine: "react-native",
        auto: "report",
        routes: {},
        islands: [],
        prefetch: "intent",
        budgets: {},
      },
      shells: false,
      modules,
      ...(resolved ? { permissions: resolved } : {}),
    },
    manifest: {
      version: 1,
      server,
      tabs: [],
      prefetch: "intent",
      rules: [{ pattern: "^/", presentation: "push", screen: "web" }],
    },
  } as MobileShellContext;
}

describe("mobile.permissions written as sentences", () => {
  for (const [name, entry] of Object.entries(CASES)) {
    for (const command of ["dev", "build"] as const) {
      it(`writes the same Info.plist and manifest as before: ${name}, ${command}`, async () => {
        const plist = (await createIosProject(context("ios", command, entry))).find(
          (file) => file.path === "App/Info.plist",
        );
        const manifest = (await createAndroidProject(context("android", command, entry))).find(
          (file) => file.path === "app/src/main/AndroidManifest.xml",
        );
        await expect(plist?.contents).toMatchFileSnapshot(
          `__snapshots__/permissions-compat/${name}-${command}/Info.plist`,
        );
        await expect(manifest?.contents).toMatchFileSnapshot(
          `__snapshots__/permissions-compat/${name}-${command}/AndroidManifest.xml`,
        );
      });
    }
  }
});
