import { defineConfig } from "@farm.js/core";

export default defineConfig({
  i18n: {
    locales: ["en", "es"],
    defaultLocale: "en",
    fallbackLocale: "en",
    routing: "prefix-except-default",
    strict: true,
  },
  // Only `farm dev|build --mobile` and `farm config inspect --mobile` call this. A web build
  // never does, and strips the block like `desktop`.
  mobile: ({ command }) => ({
    name: "Farm Field Notes",
    id: "dev.farmjs.examples.fieldnotes",
    // The web deployment the app loads pages from. `farm dev --mobile` uses the dev server.
    server: command === "dev" ? undefined : (process.env.FIELD_NOTES_SERVER ?? "https://field-notes.farmjs.dev"),
    tabs: [
      { path: "/", title: "Home", icon: "house" },
      { path: "/notes", title: "Notes", icon: "note.text" },
      { path: "/settings", title: "Settings", icon: "gear" },
    ],
    // A cold document load shows the route's layouts around src/app/(styled)/loading.tsx first,
    // and keeps them while offline.
    shells: true,
    routes: {
      // Each step renders in the screen that shows the wizard instead of pushing a new one.
      "/navigation/step/[n]": { presentation: "replace" },
    },
    native: {
      // Pages the analyzer proves render natively become `server` screens: the server renders the
      // page and the shell draws it with native views. Pages with client-side logic stay web.
      auto: "on",
    },
    // The app's own Device module (src/native/: DeviceModule.kt on Android, DeviceModule.mm on
    // iOS) vibrates, so the Android manifest declares VIBRATE, an install-time permission with no
    // prompt. `web: true` lets web screens call it too, as native.Device from
    // @farm.js/core/native (/settings).
    modules: {
      Device: { permissions: ["android.permission.VIBRATE"], web: true },
    },
    // The Face ID usage string, which also builds the shell's own native.DeviceKey: signing keys
    // that never leave the phone, used after Face ID or a fingerprint (/settings).
    permissions: {
      biometrics: "Signs you in to Field Notes.",
    },
  }),
});
