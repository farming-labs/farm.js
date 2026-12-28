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
pushes, modals, replaces, and the back gesture are native transitions, not web history.

What each kind of navigation does:

- **An in-app link opens a screen.** An in-app `Link` (or `navigateTo`, or a router `push`) is
  handed to the navigator, which opens the next screen, web or native, by its route.
- **A link to a tab's path selects that tab** and pops it to its root, which shows the link's URL,
  query included: `/talk?id=abc` on a `/talk` tab renders in place in the tab's page. A native tab
  root keeps the URL it opened at.
- **In-page navigation stays in the WebView:** back and forward inside a page, same-page hashes,
  and `refresh()`.
- **Links to other origins** open in the system browser sheet.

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

What the app may ask the OS for goes under `permissions`. Each entry is the sentence iOS shows when
it asks, or an object with that sentence as `description` plus the permission's options. Android
shows its own text. Nobody is asked until the app uses a permission.

```ts
// farm.config.ts
mobile: {
  permissions: {
    microphone: "Talk to Notes by voice.",
    camera: { description: "Take a photo for a note." },
    location: {
      description: "Finds notes written near you.",
      precision: "approximate",
    },
  },
},
```

Pages on `mobile.server` use `microphone`, `camera` and `location` through web APIs
(`getUserMedia`, `navigator.geolocation`), and on iOS `photos` and `savePhotos` through file inputs
and an image's menu. Without the key, iOS refuses the page or ends the app, and Android refuses what the
manifest doesn't list. The other permissions have no web API in a WebView: they declare the
permission for native code and [modules](/docs/mobile/modules), which ask the user themselves.

| Name                | iOS `Info.plist`                                                       | Android manifest                                                                                               | Options                                            |
| ------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `microphone`        | `NSMicrophoneUsageDescription`                                         | `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`                                                                        |                                                    |
| `camera`            | `NSCameraUsageDescription`                                             | `CAMERA`                                                                                                       |                                                    |
| `location`          | `NSLocationWhenInUseUsageDescription`                                  | `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION`                                                               | `background`, `precision`                          |
| `photos`            | `NSPhotoLibraryUsageDescription`                                       | none                                                                                                           | `media`                                            |
| `savePhotos`        | `NSPhotoLibraryAddUsageDescription`                                    | none                                                                                                           |                                                    |
| `speechRecognition` | `NSSpeechRecognitionUsageDescription`                                  | none: recognizers use `microphone`'s `RECORD_AUDIO`                                                            |                                                    |
| `bluetooth`         | `NSBluetoothAlwaysUsageDescription`                                    | `BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`, `ACCESS_FINE_LOCATION`; up to Android 11 `BLUETOOTH`, `BLUETOOTH_ADMIN` | `scan`, `connect`, `advertise`, `neverForLocation` |
| `contacts`          | `NSContactsUsageDescription`                                           | `READ_CONTACTS`                                                                                                | `write`                                            |
| `calendars`         | `NSCalendarsFullAccessUsageDescription`, `NSCalendarsUsageDescription` | `READ_CALENDAR`, `WRITE_CALENDAR`                                                                              | `access`                                           |
| `reminders`         | `NSRemindersFullAccessUsageDescription`, `NSRemindersUsageDescription` | none                                                                                                           |                                                    |
| `music`             | `NSAppleMusicUsageDescription`                                         | `READ_MEDIA_AUDIO`; up to Android 12L `READ_EXTERNAL_STORAGE`                                                  |                                                    |
| `motion`            | `NSMotionUsageDescription`                                             | `ACTIVITY_RECOGNITION`                                                                                         |                                                    |
| `notifications`     | none                                                                   | `POST_NOTIFICATIONS`                                                                                           |                                                    |
| `biometrics`        | `NSFaceIDUsageDescription`                                             | `USE_BIOMETRIC`; up to Android 8.1 `USE_FINGERPRINT`                                                           |                                                    |
| `localNetwork`      | `NSLocalNetworkUsageDescription`                                       | `ACCESS_LOCAL_NETWORK`                                                                                         | `bonjour`                                          |
| `tracking`          | `NSUserTrackingUsageDescription`                                       | `com.google.android.gms.permission.AD_ID`                                                                      |                                                    |

Android permissions are in `android.permission.` unless they show another prefix. None of these
needs an iOS entitlement, so the shell writes none.

A few names need a note:

- `calendars` and `reminders` write both keys because iOS 16, the shell's minimum, reads the older
  one and iOS 17 the access-level one.
- iOS has no key for `notifications`, so that sentence only records why the app asks.
- `localNetwork` replaces the sentence `farm dev --mobile` writes for reaching the dev server.
- `biometrics` also turns on [device keys](#device-keys).

| Option                       | Default     | What it changes                                                                                                                                                                                                                               |
| ---------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `location.background`        | `false`     | `true` adds `NSLocationAlwaysAndWhenInUseUsageDescription` (the same sentence) and `ACCESS_BACKGROUND_LOCATION`, for native code. Pages never need it                                                                                         |
| `location.precision`         | `"precise"` | `"approximate"` sets `NSLocationDefaultAccuracyReduced` and declares `ACCESS_COARSE_LOCATION` alone, so pages get approximate location on both                                                                                                |
| `photos.media`               | none        | `["images"]`, `["video"]` or both declare `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO`, with `READ_MEDIA_VISUAL_USER_SELECTED` and, up to Android 12L, `READ_EXTERNAL_STORAGE`, for native code that reads the library. A file input needs none |
| `bluetooth.scan`             | `true`      | `BLUETOOTH_SCAN`, and `ACCESS_FINE_LOCATION`, which scan results need                                                                                                                                                                         |
| `bluetooth.connect`          | `true`      | `BLUETOOTH_CONNECT`                                                                                                                                                                                                                           |
| `bluetooth.advertise`        | `false`     | `BLUETOOTH_ADVERTISE`                                                                                                                                                                                                                         |
| `bluetooth.neverForLocation` | `false`     | `true` marks `BLUETOOTH_SCAN` with `neverForLocation` and keeps `ACCESS_FINE_LOCATION` to Android 11 and lower, unless `location` declares it. Android then leaves some beacons out of scan results                                           |
| `contacts.write`             | `false`     | `true` adds `WRITE_CONTACTS`                                                                                                                                                                                                                  |
| `calendars.access`           | `"full"`    | `"writeOnly"` writes `NSCalendarsWriteOnlyAccessUsageDescription` instead of the full-access key and declares `WRITE_CALENDAR` alone                                                                                                          |
| `localNetwork.bonjour`       | none        | The Bonjour service types the app browses for, such as `["_http._tcp"]`, as `NSBonjourServices`. iOS finds nothing for a type that isn't listed                                                                                               |

Google Play allows `photos.media` only for apps whose core feature needs the whole library, and
reviews background location; leave them out unless the app needs them.

On Android the shell asks the user the first time a page needs a permission, then grants
`getUserMedia` and geolocation to pages on `mobile.server` and refuses other origins. It asks only
for what the manifest declares, so `precision: "approximate"` gets pages approximate location. A key
that a [module's `usage`](/docs/mobile/modules#mobile-modules) also sets must have the same
sentence. For a permission that isn't listed here, use the module's `permissions` and `usage`.

The types are exported from `@farm.js/core` and `@farm.js/core/mobile`:
`FarmMobilePermissionsConfig` for the block, `FarmMobilePermission` for the names, and one type per
object form, such as `FarmLocationPermissionOptions`. Inside `defineConfig`, TypeScript checks each
value, and an unknown option name fails when the config loads, with the supported ones listed.

## The bridge

Pages from `mobile.server` get `window.__farmBridge`, which talks to the shell over a message
channel that accepts only your server's origin, on the main frame, so an embedded cross-origin
iframe cannot reach the app. It carries navigation, [device keys](#device-keys) and, for modules
that opt in, calls from web pages to
[your native modules](/docs/mobile/modules#web-screens-call-app-modules).

## Device keys

`native.DeviceKey` from `@farm.js/core/native` signs with a key that never leaves the phone, and
only after Face ID, Touch ID or a fingerprint. Use it for a passkey-style sign-in: the server keeps
the public key, sends a challenge, and checks the signature. Declaring `biometrics` turns it on;
without it, the shell has none of its code and `native.DeviceKey.available()` is false.

```ts
// farm.config.ts
mobile: {
  permissions: {
    biometrics: "Signs you in to Notes.",
  },
},
```

| Method                     | Resolves with                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `status()`                 | `{ biometry, enrolled }`. `biometry` is `"faceID"`, `"touchID"` or `"opticID"` on iOS, `"biometric"` on Android, `"none"` without one |
| `create(name)`             | A new P-256 key's public key, as DER SubjectPublicKeyInfo. It replaces the key with that name                                         |
| `publicKey(name)`          | The same, or `null` when there is no usable key                                                                                       |
| `sign(name, data, reason)` | Shows the system prompt with `reason`, then resolves with the DER (X9.62) ECDSA SHA-256 signature over the bytes in `data`            |
| `remove(name)`             | Nothing, once the key is gone                                                                                                         |

Keys, data and signatures are unpadded base64url. Names are 1 to 64 letters, digits, `.`, `-` or
`_`, and belong to the app. `data` is 1 byte to 64 KiB and `reason` 1 to 200 characters. Only
`sign` prompts. A rejection is a `NativeCallError` with one of these codes:

| `code`         | When                                                                               |
| -------------- | ---------------------------------------------------------------------------------- |
| `canceled`     | The user or the system closed the prompt, or another `sign` is already showing one |
| `unavailable`  | No biometric is enrolled, or the device has none                                   |
| `locked_out`   | Too many failed attempts. On iOS, unlocking the device with its passcode ends it   |
| `no_key`       | No key has that name, or the enrolled biometrics changed since `create`            |
| `invalid_args` | An argument is wrong, and nothing ran                                              |

Register the device once the user has signed in another way, then sign a fresh challenge each time:

```ts
// src/features/devices/client.ts
import { native, NativeCallError } from "@farm.js/core/native";

const KEY = "sign-in";

export async function rememberThisDevice() {
  const publicKey = await native.DeviceKey.create(KEY);
  await fetch("/api/devices", { method: "POST", body: JSON.stringify({ publicKey }) });
}

export async function signInWithFaceId() {
  const response = await fetch("/api/devices/challenge", { method: "POST" });
  const { id, challenge } = await response.json();
  try {
    const signature = await native.DeviceKey.sign(KEY, challenge, "Sign in to Notes.");
    return await fetch("/api/devices/verify", {
      method: "POST",
      body: JSON.stringify({ id, signature }),
    });
  } catch (error) {
    // New biometrics invalidate the key: sign in another way, then remember the device again.
    if (error instanceof NativeCallError && error.code === "no_key") return null;
    throw error;
  }
}
```

The server issues each challenge once, such as `randomBytes(32).toString("base64url")` from
`node:crypto`, and checks the signature with the public key it saved:

```ts
import { createPublicKey, verify } from "node:crypto";

const key = createPublicKey({
  key: Buffer.from(publicKey, "base64url"),
  format: "der",
  type: "spki",
});
const signed = verify(
  "sha256",
  Buffer.from(challenge, "base64url"),
  key,
  Buffer.from(signature, "base64url"),
);
```

Node reads the DER signature as is. WebCrypto's `verify` takes the raw `r || s` form instead, so
convert it there.

- **iOS:** the private key is made in the Secure Enclave, needs the Face ID or Touch ID enrolled
  when it was made, and is readable only while the device is unlocked, never on another device or
  from a backup. `reason` is the prompt's text, and the prompt offers no passcode.
- **Android:** the key is in the Android Keystore (StrongBox when the device has one), needs a
  strong biometric for every use, and is invalidated when one is enrolled. `BiometricPrompt` shows
  the app's name with `reason` under it. The shell adds `androidx.biometric` only with
  `biometrics`.
- **The iOS Simulator** makes Secure Enclave keys but refuses one bound to Face ID, so a Simulator
  build binds the key to the app and asks for Face ID before each signature. Enroll and match with
  Features > Face ID. Device builds always bind the key to Face ID.
- **Not WebAuthn.** There is no attestation, so the server can't prove where a key lives, and a key
  never syncs to the user's other devices. A key belongs to one install of the app, though on iOS
  it can outlive an uninstall, as keychain items do; `create` replaces it.
- `farm dev --mobile` logs these calls without their arguments or results.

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
