---
title: "The Web Shell"
description: "How web screens run in a Farm.js mobile app: the native navigator, the WebView pool, bundled client assets, page shells, and the bridge."
section: "Runtime"
---

# The Web Shell

Part of [Mobile Apps](/docs/mobile). Every route starts as a web screen: your page, loaded from
`mobile.server` into a WebView inside a native frame. Server rendering, auth, and data work exactly
as on the web, because it is the web.

## Navigation

The native navigator owns one stack per tab. Each screen is a native bar over one WebView, and
pushes, modals, replaces, and the back gesture are native transitions, not web history. An in-app
`Link` (or `navigateTo`, or a router `push`) is handed to the navigator, which opens the next screen,
web or native, by its route. A link to a tab's path selects that tab and pops it to its root, which
shows the link's URL, query included: `/talk?id=abc` on a `/talk` tab renders in place in the tab's
page (a native tab root keeps the URL it opened at). Back and forward inside a page, same-page
hashes, and `refresh()` stay in the WebView. Links to other origins open in the system browser
sheet.

The shell hooks in through [`delegateNavigation`](/docs/routing#navigation-delegates), a public core
API, so a plain browser runs your router unchanged.

## Fast opens

- **A pool of warm WebViews.** The shell keeps two WebViews preloaded with your client router, and
  starts them only after the first tab is ready. A push into a warm WebView is an in-place client
  navigation, which skips the WebView's roughly one second startup; if it fails, the screen loads
  the document normally.
- **Client files from the app (Android).** `farm build --mobile` copies the mobile client's
  content-hashed files into the APK, and the shell serves them from there. Only the document and
  data cross the network. A newer deployment's files load from the server, so the app always runs
  the client its server built. iOS loads them from the server, and WebKit caches them.
- **Page shells (opt-in).** See [below](#page-shells).

Deploy `farm build` as usual: an app with a `mobile` block also builds a mobile client next to the
web client, and the server gives it to documents the shell loads. An app without the block builds
exactly what it did before.

## Page shells

With `shells: true`, `farm build --mobile` bundles a **page shell** for each route: its layouts
around its `loading.tsx`, as HTML with no scripts. A cold open shows it at once, before the server
answers, and keeps showing it when the server cannot be reached.

```ts
export default defineConfig({
  mobile: {
    id: "com.example.notes",
    server: "https://notes.example.com",
    shells: true,
  },
});
```

- A route gets a shell when it has a `loading` file and neither that file nor any layout around
  the page sits in a `[param]` folder, since one shell serves every URL of the route. The build
  lists the routes that have a loading file but get no shell, and why.
- Shells render signed out, in the default locale, with no params or data. `<html>` gets
  `data-farm-page-shell`, so you can hide signed-in UI while one shows:

  ```css
  html[data-farm-page-shell] .account-menu {
    visibility: hidden;
  }
  ```

- A warm push never shows one, since it is already faster. If a document loads a different client
  build than the app's shells were made for, the app stops showing them until the versions match.
- Not yet: shells in `farm dev --mobile`, and shells for server components apps.

## Permissions

A page that records audio or video, reads the location, or picks or saves photos needs the app to
declare it. Without the sentence iOS shows when it asks, iOS refuses the page or ends the app;
Android refuses what the manifest doesn't list.

```ts
// farm.config.ts
mobile: {
  permissions: {
    microphone: "Talk to Notes by voice.",
    camera: "Take a photo for a note.",
  },
},
```

| Key          | For                                             | iOS `Info.plist`                      | Android manifest                                 |
| ------------ | ----------------------------------------------- | ------------------------------------- | ------------------------------------------------ |
| `microphone` | `getUserMedia({ audio: true })`                 | `NSMicrophoneUsageDescription`        | `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`          |
| `camera`     | `getUserMedia({ video: true })`, taking a photo | `NSCameraUsageDescription`            | `CAMERA`                                         |
| `location`   | `navigator.geolocation`                         | `NSLocationWhenInUseUsageDescription` | `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION` |
| `photos`     | choosing from the photo library in a file input | `NSPhotoLibraryUsageDescription`      | none                                             |
| `savePhotos` | Save to Photos in an image's menu               | `NSPhotoLibraryAddUsageDescription`   | none                                             |

Each value is the sentence iOS shows; Android shows its own. Nobody is asked until a page uses
it. On Android the shell asks the user the first time a page needs a permission, then grants
`getUserMedia` and geolocation to pages on `mobile.server` and refuses other origins. A key that a
[module's `usage`](/docs/mobile/modules#mobile-modules) also sets must have the same sentence.

## The bridge

Pages from `mobile.server` get `window.__farmBridge`, which talks to the shell over a message
channel that accepts only your server's origin, on the main frame, so an embedded cross-origin
iframe cannot reach the app. It carries navigation and, for modules that opt in, calls from web
pages to [your native modules](/docs/mobile/modules#web-screens-call-app-modules).

## When a screen shows again

A screen's page keeps running while it is out of sight: in a tab you left, under a push, or under a
sheet. A push into a [warm WebView](#fast-opens) renders in a page that loaded when the app started.
So a page you come back to can show data it read minutes ago. Each time its screen shows it again,
the shell fires `farm:screenshow` on `window`:

- its tab is selected again,
- the screen above it is popped, or the sheet over it closes,
- a push has just rendered into it from the pool.

It doesn't fire when a screen first shows a document it just loaded, and never in a browser. The
shell fetches nothing on its own, so refresh what can go stale:

```tsx
"use client";

import { useEffect } from "react";
import { useRouter } from "@farm.js/core/navigation";

export function RefreshOnShow() {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => router.refresh();
    window.addEventListener("farm:screenshow", refresh);
    return () => window.removeEventListener("farm:screenshow", refresh);
  }, [router]);
  return null;
}
```

`document.visibilityState` is left to the WebView. It turns `hidden` when the app goes to the
background, as in a browser, so `visibilitychange` is still how a page hears the app come back.
Inside the app it follows the WebView, not the screen: the page under a sheet stays `visible`, and
so does a pooled page while it waits, so listen for `farm:screenshow` for moves between screens.

## Limits

- Prerendered pages (`"use ssg"`) are static files, so in the app they load the web client and
  their links navigate inside the WebView.
- On the RSC pipeline, pages get the mobile client but each push loads its document, and
  `platform()` reports `"web"`.
- A document the WebView loads on its own (not through the shell) gets the web client until the
  next navigation.
- On Android, `<input type="file">` does nothing yet: the shell has no file chooser.
