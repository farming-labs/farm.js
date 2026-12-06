# @farm.js/mobile

Mobile shells for Farm.js apps (preview). Each shell is a subpath, picked by `--os`:
`@farm.js/mobile/android` (the default) and `@farm.js/mobile/ios`.

```sh
pnpm add -D @farm.js/mobile
```

```ts
// farm.config.ts
export default defineConfig({
  mobile: {
    id: "com.example.notes",
    server: "https://notes.example.com",
    tabs: [
      { path: "/notes", title: "Notes", icon: "notes" },
      { path: "/settings", title: "Settings", icon: "settings" },
    ],
    routes: { "/notes/new": { presentation: "modal" } },
  },
});
```

```sh
farm dev --mobile          # dev server, Android project, install and open on an emulator or device
farm build --mobile        # mobile client build and Android project
farm build --mobile --apk  # also the debug APK
farm dev --mobile --os ios    # dev server, Xcode project, build and open on a booted simulator
farm build --mobile --os ios  # mobile client build and Xcode project (and the simulator app with Xcode and a simulator runtime)
```

## Android

On every run Farm writes a Gradle project to `.farm/output/mobile/android`: a Kotlin + Views
shell (AppCompat, Material, androidx.webkit, Custom Tabs) whose navigator reads
`farm-routes.json`. Tabs keep their own stacks, routes push, present as a modal, or replace by
rule (a visit to a tab's path shows its URL, query included, in the tab's root page), back is
predictive, two pre-warmed WebViews back pushes, and links to other origins open in
Custom Tabs. A small bridge script, injected only into pages on the server's origin, receives the
navigations a `--mobile` client hands over with `delegateNavigation`. Pages stay alive out of sight
(a tab you left, the screen under a push or modal), so each time a screen shows its page again (its
tab selected again, the screen above popped, the modal over it closed, or a push rendered into a
warm page) the bridge fires `farm:screenshow` on `window` for the page to refresh what can go stale.
It never fires on a screen's first showing of a document it just loaded.

Rules whose `screen` is `"native"` (`page.native.tsx`) are built as React Native surfaces in one
shared runtime by `@farm.js/native`; the project gets React Native only when such a route exists.
They run under `farm dev --mobile` on an Android emulator; production (Hermes bytecode) builds and
real devices are not verified yet. A screen that throws while loading shows React Native's error
screen in dev and its web twin (`page.tsx`) in builds. They send no cookies and no `Origin` header,
so they can only call public API routes for now. `"platform"` rules (`page.kt`)
open `FarmNativeScreens` screens by module id, such as `app/settings/device`; none are built yet, so
they show a placeholder that names the module.

The toolchain is JDK 17 or newer and the Android SDK (platform 35, build-tools 35,
platform-tools), found through `ANDROID_HOME`. Apps with React Native screens also use NDK
27.1.12297006 (2.4 GB) and CMake 3.22.1 (94 MB), which Gradle installs on the first build for
`libappmodules.so` (73 KB). That first build also downloads about 400 MB of React Native AARs; the
debug APK is about 73.7 MB unstripped and targets `arm64-v8a` and `x86_64` only (no 32-bit
devices).

## iOS

`--os ios` writes an Xcode project to `.farm/output/mobile/ios`: `App.xcodeproj` (written by Farm,
no XcodeGen or CocoaPods) and a Swift + UIKit shell for iOS 16 and newer that reads the same
`farm-routes.json`. A tab bar holds a navigation stack per tab, routes push, present as a sheet, or
replace by rule (a visit to a tab's path shows its URL in the tab's root page, as on Android), back
is the system swipe, two pre-warmed WKWebViews back pushes, and links to
other origins open in `SFSafariViewController`. The bridge script is the Android one
(`templates/shared/farm-bridge.js`), installed as a document-start `WKUserScript` on the server's
origin only; its `WKScriptMessageHandler` drops messages that are not from the main frame of that
origin. It fires `farm:screenshow` as on Android: from UIKit's `viewDidAppear` after the screen was
out of view, when the page sheet over it closes (UIKit tells a sheet's presenter nothing), and
after a warm push renders. Server-screen rules render the page's server tree with UIKit; React Native and platform
rules still show a placeholder on iOS. Server-screen and image requests use the WebView's
cookies only when their host, domain, path, Secure flag and expiry allow the requested URL.
`getUserMedia` from the main frame of the server's origin is granted without WebKit's prompt on
every load (iOS still asks once for the app); other origins and iframes are denied. The app needs
the matching usage string in `Info.plist`, such as `NSMicrophoneUsageDescription`, or iOS ends it.

The generated project builds and launches in the Mobile iOS CI workflow. The smoke check requires
a native home route, its content-ready log marker and no web fallback. Swift is also type-checked
against the Mac Catalyst SDK. Building locally needs Xcode with the iOS 16 or
newer SDK and an iOS simulator runtime. When `xcodebuild` and
`xcrun simctl` are missing, as with the Command Line Tools alone, `farm dev|build --mobile --os ios`
still writes the project and prints what to install and the commands to run. With Xcode but no iOS
simulator runtime (Xcode 15 and newer download it separately), `farm build --mobile --os ios`
writes the project, skips the simulator app, and says how to install one; a device build from
Xcode needs no runtime.

## App icon

`mobile.icon` is a 1024×1024 PNG, relative to the app root, that becomes the iOS app icon and the
Android launcher icon (`res/drawable-nodpi/ic_launcher.png`, in place of the vector placeholder).
Core checks that it is a PNG of that size. iOS rejects app icons with an alpha channel, so the iOS
shell drops one whose pixels are all opaque and fails, naming the count, when some are not.

## Page shells

With `mobile.shells: true`, `farm build --mobile` passes each route's page shell (its layouts
around `loading.tsx`, without scripts) in the shell context, and both shells bundle them under
`farm-shells/`. A cold document load shows the route's shell first: Android in a WebView without
JavaScript over the page until it paints, iOS with `loadHTMLString` (stylesheets inlined) before
the document. A warm push never shows one, and shells turn off while documents load another client
build. Not yet run on an emulator or simulator.

## Permissions

`mobile.permissions` declares what the app may ask for: `microphone`, `camera`, `location`,
`photos`, `savePhotos`, `speechRecognition`, `bluetooth`, `contacts`, `calendars`, `reminders`,
`music`, `motion`, `notifications`, `biometrics`, `localNetwork` and `tracking`. Each value is the
sentence iOS shows, or `{ description, ...options }`:

```ts
permissions: {
  microphone: "Talk to Notes by voice.",
  location: { description: "Finds notes near you.", precision: "approximate" },
  bluetooth: { description: "Finds your scale.", neverForLocation: true },
},
```

The iOS shell writes the matching `Info.plist` keys and the Android shell the manifest
permissions, with `maxSdkVersion` and `usesPermissionFlags` where Android needs them. Options exist
only where a platform has a choice: `location` (`background`, `precision`), `photos` (`media`),
`bluetooth` (`scan`, `connect`, `advertise`, `neverForLocation`), `contacts` (`write`), `calendars`
(`access`) and `localNetwork` (`bonjour`). A config of sentences writes the same files as before
options existed.

Pages on the server's origin use the microphone, camera and location through web APIs. Android's
`WebChromeClient` asks for a runtime permission the first time such a page needs it, only for what
the manifest declares, then grants that page `getUserMedia` or geolocation; other origins are
refused. The other permissions declare what native code and modules ask for themselves. On
Android, file inputs do nothing yet (no file chooser).

## Device keys

`biometrics` also builds `native.DeviceKey` into both shells: P-256 keys that never leave the
phone and sign only after Face ID, Touch ID or a fingerprint, for a passkey-style sign-in from web
screens. Without `biometrics`, neither project has its code.

```ts
import { native } from "@farm.js/core/native";

// Once: the server saves this public key (base64url DER SubjectPublicKeyInfo).
const publicKey = await native.DeviceKey.create("sign-in");
// Each sign-in: Face ID, then a DER ECDSA SHA-256 signature over the server's challenge.
const signature = await native.DeviceKey.sign("sign-in", challenge, "Sign in to Notes.");
```

iOS makes the key in the Secure Enclave (`.privateKeyUsage`, `.biometryCurrentSet`,
`WhenUnlockedThisDeviceOnly`); a Simulator build, which can't bind a Secure Enclave key to Face
ID, asks for Face ID before signing instead. Android uses the Keystore (StrongBox when there is
one) with a strong biometric for every use, invalidated by a new enrollment, and adds
`androidx.biometric` for `BiometricPrompt`. Rejection codes are `canceled`, `unavailable`,
`locked_out`, `no_key` and `invalid_args`. Dev builds log these calls without their values.

See the [Mobile Apps](https://farmjs.dev/docs/mobile) docs.
