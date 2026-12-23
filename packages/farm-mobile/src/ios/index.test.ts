import { execFile } from "node:child_process";
import { createPublicKey, generateKeyPairSync, sign as signData, verify } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import {
  FARM_MOBILE_PERMISSIONS,
  type FarmMobilePermissionsConfig,
  type MobileShellContext,
} from "@farm.js/core/mobile";
// Core resolves mobile.permissions before a shell runs; the tests do the same.
import { resolveFarmMobileConfig } from "../../../farm/src/mobile/config";
import { IOS_PERMISSIONS } from "./templates";
import { createIosShellPlugins } from "./shell-plugins";
import { PLUGINS_FROM, PLUGINS_TO } from "./web-modules";
import shell, {
  createIosProject,
  IOS_DEPLOYMENT_TARGET,
  IOS_PAGE_SHELLS_DIR,
  hasSimulatorRuntime,
  listBootedSimulators,
  resolveTabSymbol,
} from "./index";
import { decodePngRows, encodePng, PNG_RGBA, readPngChunks } from "../shared/png";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const previousPath = process.env.PATH;
afterEach(async () => {
  process.env.PATH = previousPath;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "farm-mobile-ios-"));
  roots.push(root);
  return root;
}

function context(overrides: Partial<MobileShellContext> = {}): MobileShellContext {
  return {
    root: "/app",
    os: "ios",
    command: "dev",
    basePath: "",
    projectDir: "/app/.farm/output/mobile/ios",
    mobile: {
      name: `Farm "Notes" & Co`,
      id: "com.example.notes",
      server: undefined,
      tabs: [
        { path: "/notes", title: "Notes", icon: "note.text" },
        { path: "/settings", title: "Settings", icon: "gear" },
      ],
      routes: { "/notes/new": { presentation: "modal" } },
      native: {
        engine: "react-native",
        auto: "report",
        routes: { "/feed": { screen: "native" } },
        islands: [],
        prefetch: "intent",
        budgets: {},
      },
    },
    // The shape createFarmMobileRouteManifest writes for iOS: `screen` on every rule, `module`
    // on native and platform screens.
    manifest: {
      version: 1,
      server: "http://localhost:3000",
      tabs: [
        { path: "/notes", title: "Notes", icon: "note.text" },
        { path: "/settings", title: "Settings", icon: "gear" },
      ],
      prefetch: "intent",
      rules: [
        {
          route: "/notes",
          pattern: "^/notes/?$",
          presentation: "tab",
          tab: 0,
          screen: "web",
          source: "default",
        },
        {
          route: "/settings",
          pattern: "^/settings/?$",
          presentation: "tab",
          tab: 1,
          screen: "platform",
          source: "file",
          module: "app/settings",
        },
        {
          route: "/feed",
          pattern: "^/feed/?$",
          presentation: "push",
          screen: "native",
          source: "config",
          module: "app/feed",
        },
        {
          route: "/notes/new",
          pattern: "^/notes/new/?$",
          presentation: "modal",
          screen: "web",
          source: "default",
        },
        {
          route: "/notes/[id]",
          pattern: "^/notes/[^/]+/?$",
          presentation: "push",
          screen: "web",
          source: "default",
        },
        { pattern: "^/", presentation: "push", screen: "web" },
      ],
    },
    ...overrides,
  };
}

function buildContext(): MobileShellContext {
  const ctx = context({ command: "build" });
  ctx.manifest = { ...ctx.manifest, server: "https://notes.example.com" };
  return ctx;
}

/** `mobile.permissions` as core resolves it. */
function declared(
  permissions: FarmMobilePermissionsConfig,
): MobileShellContext["mobile"]["permissions"] {
  return resolveFarmMobileConfig(
    { permissions },
    { root: os.tmpdir(), routes: [] },
    { os: "ios", command: "build" },
  ).permissions;
}

async function generated(ctx: MobileShellContext): Promise<Record<string, string>> {
  return Object.fromEntries(
    (await createIosProject(ctx)).map((file) => [
      file.path,
      typeof file.contents === "string" ? file.contents : `<${file.contents.byteLength} bytes>`,
    ]),
  );
}

async function writeProject(ctx: MobileShellContext): Promise<string> {
  const dir = await tempDir();
  for (const file of await createIosProject(ctx)) {
    const target = path.join(dir, file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.contents);
  }
  return dir;
}

const swiftFiles = (files: Record<string, string>) =>
  Object.entries(files).filter(([file]) => file.endsWith(".swift"));

/** A reader for the old-style (OpenStep) plist format of project.pbxproj. */
function parseOpenStep(source: string): unknown {
  let index = 0;
  const skip = () => {
    for (;;) {
      while (/\s/.test(source[index] ?? "")) index += 1;
      if (source.startsWith("//", index)) index = source.indexOf("\n", index) + 1 || source.length;
      else if (source.startsWith("/*", index)) index = source.indexOf("*/", index) + 2;
      else return;
    }
  };
  const expect = (character: string) => {
    skip();
    if (source[index] !== character) {
      throw new Error(`Expected ${character} at ${index}: ${source.slice(index, index + 40)}`);
    }
    index += 1;
  };
  const value = (): unknown => {
    skip();
    const character = source[index];
    if (character === "{") {
      index += 1;
      const object: Record<string, unknown> = {};
      for (skip(); source[index] !== "}"; skip()) {
        const key = value() as string;
        expect("=");
        if (key in object) throw new Error(`Duplicate key ${key}`);
        object[key] = value();
        expect(";");
      }
      index += 1;
      return object;
    }
    if (character === "(") {
      index += 1;
      const array: unknown[] = [];
      for (skip(); source[index] !== ")"; skip()) {
        array.push(value());
        skip();
        if (source[index] === ",") index += 1;
      }
      index += 1;
      return array;
    }
    if (character === '"') {
      let text = "";
      for (index += 1; source[index] !== '"'; index += 1) {
        if (source[index] === "\\") index += 1;
        text += source[index];
      }
      index += 1;
      return text;
    }
    const match = /^[A-Za-z0-9_$/.:-]+/.exec(source.slice(index));
    if (!match) throw new Error(`Unexpected ${source.slice(index, index + 40)}`);
    index += match[0].length;
    return match[0];
  };
  const root = value();
  skip();
  if (index !== source.length) throw new Error(`Trailing content at ${index}`);
  return root;
}

type PbxObject = Record<string, any>;

function parseProject(files: Record<string, string>) {
  const project = parseOpenStep(files["App.xcodeproj/project.pbxproj"]) as {
    objects: Record<string, PbxObject>;
    rootObject: string;
    objectVersion: string;
  };
  const objects = project.objects;
  const ofType = (isa: string) =>
    Object.entries(objects).filter(([, object]) => object.isa === isa);
  return { project, objects, ofType };
}

describe("@farm.js/mobile/ios", () => {
  it("is the iOS shell", () => {
    expect(shell.os).toBe("ios");
    expect(IOS_DEPLOYMENT_TARGET).toBe("16.0");
  });

  it("generates the Xcode project, sorted and the same every time", async () => {
    const files = await createIosProject(context());
    expect(files.map((file) => file.path)).toEqual([
      "App.xcodeproj/project.pbxproj",
      "App.xcodeproj/project.xcworkspace/contents.xcworkspacedata",
      "App.xcodeproj/xcshareddata/xcschemes/App.xcscheme",
      "App/AppDelegate.swift",
      "App/Assets.xcassets/AccentColor.colorset/Contents.json",
      "App/Assets.xcassets/AppIcon.appiconset/AppIcon.png",
      "App/Assets.xcassets/AppIcon.appiconset/Contents.json",
      "App/Assets.xcassets/Contents.json",
      "App/Assets.xcassets/LaunchBackground.colorset/Contents.json",
      "App/FarmBridge.swift",
      "App/FarmBuild.swift",
      "App/FarmFiles.swift",
      "App/Info.plist",
      "App/MobileSession.swift",
      "App/NativeEngine.swift",
      "App/NativeScreens.swift",
      "App/Navigator.swift",
      "App/Page.swift",
      "App/PageShells.swift",
      "App/RouteConfig.swift",
      "App/SceneDelegate.swift",
      "App/ScreenViewController.swift",
      "App/ServerScreens.swift",
      "App/Theme.swift",
      "App/WebViewPool.swift",
      "App/farm-bridge.js",
      "App/farm-routes.json",
    ]);
    expect(files.filter((file) => file.executable)).toEqual([]);
    const icon = files.find((file) => file.path.endsWith("AppIcon.png"))!.contents as Uint8Array;
    expect(icon).toBeInstanceOf(Uint8Array);
    // A PNG, 1024 x 1024, RGB without alpha (the App Store rejects icons with alpha).
    const png = Buffer.from(icon);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.readUInt32BE(16)).toBe(1024);
    expect(png.readUInt32BE(20)).toBe(1024);
    expect(png[25]).toBe(2);
    expect(await generated(context())).toEqual(await generated(context()));
    // Asset catalog files are JSON.
    for (const [file, source] of Object.entries(await generated(context()))) {
      if (file.endsWith(".json")) expect(() => JSON.parse(source)).not.toThrow();
    }
  });

  it("makes mobile.icon the app icon without its alpha channel, and refuses transparency", async () => {
    const root = await tempDir();
    await mkdir(path.join(root, "assets"));
    const size = 1024;
    // RGBA as design tools export it, every pixel opaque, with a stripe per row to compare.
    const icon = (alpha: (x: number, y: number) => number) =>
      encodePng(
        { width: size, height: size, bitDepth: 8, colorType: PNG_RGBA },
        Array.from({ length: size }, (_, y) => {
          const row = Buffer.alloc(size * 4, 0x80);
          for (let x = 0; x < size; x += 1) row[x * 4 + 3] = alpha(x, y);
          row[0] = y & 0xff;
          return row;
        }),
      );
    await writeFile(
      path.join(root, "assets/icon.png"),
      icon(() => 0xff),
    );
    await writeFile(
      path.join(root, "assets/clear.png"),
      icon((x, y) => (x === 0 && y === 0 ? 0 : 0xff)),
    );
    const withIcon = (file: string) =>
      createIosProject(
        context({ root, mobile: { ...context().mobile, icon: path.join(root, "assets", file) } }),
      );

    const files = await withIcon("icon.png");
    const png = files.find((file) => file.path.endsWith("AppIcon.png"))!.contents as Uint8Array;
    const chunks = readPngChunks(png);
    // RGB, no alpha (the App Store rejects icons with alpha), with the icon's pixels.
    expect(Buffer.from(png).readUInt32BE(16)).toBe(size);
    expect(chunks[0]!.data[9]).toBe(2);
    const rows = decodePngRows(chunks);
    expect(rows[5]!.subarray(0, 6)).toEqual(Buffer.from([5, 0x80, 0x80, 0x80, 0x80, 0x80]));
    expect(rows[5]!.length).toBe(size * 3);

    await expect(withIcon("clear.png")).rejects.toThrow(
      "mobile (os: ios): icon assets/clear.png cannot be the iOS app icon: 1 of its 1048576 " +
        "pixels are not opaque. iOS app icons are opaque. Fill the icon's background and export " +
        "it again, or give iOS its own icon from a function-valued mobile block: " +
        'icon: os === "ios" ? "assets/icon-ios.png" : "assets/icon.png".',
    );
  }, 30_000);

  it("consumes the manifest: bundle ID, routes, app name, start path, and tab icons", async () => {
    const files = await generated(context());
    expect(JSON.parse(files["App/farm-routes.json"])).toEqual(context().manifest);
    expect(files["App/Info.plist"]).toContain(
      "<key>CFBundleDisplayName</key>\n\t<string>Farm &quot;Notes&quot; &amp; Co</string>",
    );
    expect(files["App/Info.plist"]).toContain(
      "<key>CFBundleIdentifier</key>\n\t<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>",
    );
    expect(files["App/FarmBuild.swift"]).toContain('static let startPath = "/"');
    expect(files["App/FarmBuild.swift"]).toContain(
      'static let tabIcons: [String] = ["note.text", "gearshape"]',
    );
    const { ofType } = parseProject(files);
    for (const [, config] of ofType("XCBuildConfiguration")) {
      if (!config.buildSettings.INFOPLIST_FILE) continue;
      expect(config.buildSettings.PRODUCT_BUNDLE_IDENTIFIER).toBe("com.example.notes");
      expect(config.buildSettings.MARKETING_VERSION).toBe("1.0");
      expect(config.buildSettings.CURRENT_PROJECT_VERSION).toBe("1");
      expect(config.buildSettings.IPHONEOS_DEPLOYMENT_TARGET).toBeUndefined();
    }

    const base = context({ basePath: "/docs" });
    base.manifest = { ...base.manifest, tabs: [] };
    const baseFiles = await generated(base);
    expect(baseFiles["App/FarmBuild.swift"]).toContain('static let startPath = "/docs"');
    expect(baseFiles["App/FarmBuild.swift"]).toContain("static let tabIcons: [String] = []");
  });

  it("titles the navigation bar from the page, leaving the tab's configured title", async () => {
    const files = await generated(context());
    const screen = files["App/ScreenViewController.swift"]!;
    // UIViewController.title also renames the tab bar item of a tab's root screen.
    expect(screen).not.toMatch(/\bself\.title = /);
    expect(screen).not.toMatch(/^\s*(if .*\{ )?title = /m);
    expect(screen).toContain("navigationItem.title = title");
    expect(files["App/Navigator.swift"]).toContain(
      "stack.tabBarItem = UITabBarItem(title: tab.title, image: image, tag: index)",
    );
  });

  it("shows a visit to a tab's path in that tab, query included", async () => {
    const files = await generated(context());
    const navigator = files["App/Navigator.swift"]!;
    const body = (signature: string) =>
      navigator.slice(
        navigator.indexOf(signature),
        navigator.indexOf("\n    }\n", navigator.indexOf(signature)),
      );
    // A tab the visit opens starts at the visited URL; a tab already open shows it in its root.
    expect(body("func visit(from:")).toMatch(
      /let open = !stacks\[tab\]\.viewControllers\.isEmpty\n\s+selectTab\(tab, url: url\)\n\s+stacks\[tab\]\.popToRootViewController\(animated: false\)\n\s+if open \{ showInRoot\(url, tab: tab\) \}/,
    );
    expect(body("private func ensureRoot(")).toContain("let url = visited ?? config.url(path)");
    // The root page renders the URL in place, or loads it while its document is still loading,
    // and does nothing when it already shows it.
    const show = body("private func showInRoot(");
    expect(show).toContain("if shown?.path == url.path && shown?.query == url.query { return }");
    expect(show).toMatch(
      /if page\.routerReady \{\n\s+root\.render\(url\)\n\s+\} else \{\n\s+root\.load\(url\)/,
    );
    // Tapping a tab in the tab bar opens it at its path, as before.
    expect(navigator).toContain(
      "if let index = stacks.firstIndex(where: { $0 === viewController }) { ensureRoot(index) }",
    );
  });

  it("writes a project file whose objects all resolve, with every source and resource built", async () => {
    const files = await generated(context());
    const { project, objects, ofType } = parseProject(files);
    expect(project.objectVersion).toBe("56");
    expect(objects[project.rootObject]!.isa).toBe("PBXProject");
    // Every object id is 24 hex digits, and every id-shaped value points at an object.
    const ids = Object.keys(objects);
    for (const id of ids) expect(id).toMatch(/^[0-9A-F]{24}$/);
    const references = JSON.stringify(objects).match(/"[0-9A-F]{24}"/g) ?? [];
    for (const reference of references) expect(ids).toContain(JSON.parse(reference));

    const [[, target]] = ofType("PBXNativeTarget") as [[string, PbxObject]];
    expect(target.productType).toBe("com.apple.product-type.application");
    const phase = (isa: string) =>
      target.buildPhases
        .map((id: string) => objects[id])
        .find((object: PbxObject) => object.isa === isa);
    const built = (isa: string) =>
      phase(isa)
        .files.map((id: string) => objects[objects[id]!.fileRef]!.path)
        .sort();
    const swift = swiftFiles(files)
      .map(([file]) => file.slice("App/".length))
      .sort();
    expect(built("PBXSourcesBuildPhase")).toEqual(swift);
    expect(built("PBXResourcesBuildPhase")).toEqual([
      "Assets.xcassets",
      "farm-bridge.js",
      "farm-routes.json",
    ]);
    // The App group lists exactly the entries under App/, and Info.plist is not a resource.
    const [, group] = ofType("PBXGroup").find(([, object]) => object.path === "App")!;
    const entries = new Set(
      Object.keys(files)
        .filter((file) => file.startsWith("App/"))
        .map((file) => file.split("/")[1]),
    );
    expect(group.children.map((id: string) => objects[id]!.path).sort()).toEqual(
      [...entries].sort(),
    );
    for (const [, config] of ofType("XCBuildConfiguration")) {
      const infoPlist = config.buildSettings.INFOPLIST_FILE;
      if (infoPlist) expect(files[infoPlist]).toBeDefined();
    }
    // The shared scheme builds that target.
    const targetId = ofType("PBXNativeTarget")[0]![0];
    expect(files["App.xcodeproj/xcshareddata/xcschemes/App.xcscheme"]).toContain(
      `BlueprintIdentifier = "${targetId}"`,
    );
  });

  it("allows plain HTTP only for local networking and the dev host under farm dev", async () => {
    const dev = (await generated(context()))["App/Info.plist"];
    expect(dev).toContain("<key>NSAppTransportSecurity</key>");
    expect(dev).toContain("<key>NSAllowsLocalNetworking</key>\n\t\t<true/>");
    expect(dev).toContain("<key>localhost</key>");
    expect(dev).not.toContain("NSAllowsArbitraryLoads");
    const lan = context();
    lan.manifest = { ...lan.manifest, server: "http://devbox.example:3000" };
    expect((await generated(lan))["App/Info.plist"]).toContain("<key>devbox.example</key>");
    const ip = context();
    ip.manifest = { ...ip.manifest, server: "http://192.168.1.20:3000" };
    expect((await generated(ip))["App/Info.plist"]).not.toContain("192.168.1.20");

    const build = (await generated(buildContext()))["App/Info.plist"];
    expect(build).not.toContain("NSAppTransportSecurity");
    expect(build).not.toContain("NSExceptionDomains");
    expect(build).not.toContain("NSLocalNetworkUsageDescription");
  });

  it("adds the usage strings mobile.modules sets to Info.plist", async () => {
    const base = buildContext();
    const plist = (
      await generated({
        ...base,
        mobile: {
          ...base.mobile,
          modules: {
            Device: { permissions: ["android.permission.VIBRATE"], usage: {} },
            "react-native-camera-kit": {
              permissions: [],
              usage: { NSCameraUsageDescription: 'Scans "receipts" & notes.' },
            },
            Contacts: {
              permissions: [],
              usage: { NSContactsUsageDescription: "Finds people to share notes with." },
            },
          },
        },
      })
    )["App/Info.plist"]!;
    expect(plist).toContain(
      "\t<key>NSCameraUsageDescription</key>\n\t<string>Scans &quot;receipts&quot; &amp; notes.</string>",
    );
    expect(plist).toContain(
      "\t<key>NSContactsUsageDescription</key>\n\t<string>Finds people to share notes with.</string>",
    );
    expect(plist).not.toContain("VIBRATE");
    // Without mobile.modules, no usage strings.
    expect((await generated(base))["App/Info.plist"]).not.toContain("UsageDescription");
  });

  it("adds the usage strings mobile.permissions sets for web screens to Info.plist", async () => {
    const base = buildContext();
    const withPermissions = (
      permissions: FarmMobilePermissionsConfig,
      modules: MobileShellContext["mobile"]["modules"] = {},
    ) =>
      generated({
        ...base,
        mobile: { ...base.mobile, permissions: declared(permissions), modules },
      });

    const plist = (
      await withPermissions(
        {
          microphone: "Talk to Notes by voice.",
          camera: "Take a photo for a note.",
          location: "Tags notes with where you are.",
          photos: "Attach photos to notes.",
          savePhotos: "Save images to your photos.",
        },
        {
          // The same string for the same key is fine.
          "react-native-camera-kit": {
            permissions: [],
            usage: { NSCameraUsageDescription: "Take a photo for a note." },
          },
        },
      )
    )["App/Info.plist"]!;
    for (const [key, sentence] of [
      ["NSMicrophoneUsageDescription", "Talk to Notes by voice."],
      ["NSCameraUsageDescription", "Take a photo for a note."],
      ["NSLocationWhenInUseUsageDescription", "Tags notes with where you are."],
      ["NSPhotoLibraryUsageDescription", "Attach photos to notes."],
      ["NSPhotoLibraryAddUsageDescription", "Save images to your photos."],
    ]) {
      expect(plist).toContain(`\t<key>${key}</key>\n\t<string>${sentence}</string>`);
    }
    expect(plist.match(/NSCameraUsageDescription/g)).toHaveLength(1);
    expect(
      (await withPermissions({ microphone: "Talk." }))["App/Info.plist"]!.match(
        /UsageDescription<\/key>/g,
      ),
    ).toHaveLength(1);

    await expect(
      withPermissions(
        { camera: "Take a photo for a note." },
        { Scanner: { permissions: [], usage: { NSCameraUsageDescription: "Scans receipts." } } },
      ),
    ).rejects.toThrow(
      'mobile (os: ios): permissions.camera and modules["Scanner"].usage.NSCameraUsageDescription ' +
        "set different strings, and Info.plist has one per key. Keep one of them.",
    );
  });

  it("writes each permission's Info.plist keys, and what its options change", async () => {
    // One entry per permission core accepts.
    expect(Object.keys(IOS_PERMISSIONS)).toEqual([...FARM_MOBILE_PERMISSIONS]);
    const base = buildContext();
    const plistFor = async (permissions: FarmMobilePermissionsConfig) =>
      (
        await generated({ ...base, mobile: { ...base.mobile, permissions: declared(permissions) } })
      )["App/Info.plist"]!;
    // A build's own Info.plist has no NS keys, so these all come from mobile.permissions.
    const keys = (plist: string) => [...plist.matchAll(/<key>(NS\w+)<\/key>/g)].map((m) => m[1]);

    const sentences = Object.fromEntries(
      FARM_MOBILE_PERMISSIONS.map((name) => [name, `Needs ${name}.`]),
    );
    const every = await plistFor(sentences);
    expect(keys(every).sort()).toEqual([
      "NSAppleMusicUsageDescription",
      "NSBluetoothAlwaysUsageDescription",
      "NSCalendarsFullAccessUsageDescription",
      "NSCalendarsUsageDescription",
      "NSCameraUsageDescription",
      "NSContactsUsageDescription",
      "NSFaceIDUsageDescription",
      "NSLocalNetworkUsageDescription",
      "NSLocationWhenInUseUsageDescription",
      "NSMicrophoneUsageDescription",
      "NSMotionUsageDescription",
      "NSPhotoLibraryAddUsageDescription",
      "NSPhotoLibraryUsageDescription",
      "NSRemindersFullAccessUsageDescription",
      "NSRemindersUsageDescription",
      "NSSpeechRecognitionUsageDescription",
      "NSUserTrackingUsageDescription",
    ]);
    // iOS 16 reads the older calendar and reminder keys, iOS 17 the access-level ones.
    expect(every).toContain(
      "\t<key>NSCalendarsUsageDescription</key>\n\t<string>Needs calendars.</string>",
    );
    // The object form writes the same file.
    expect(
      await plistFor(
        Object.fromEntries(
          FARM_MOBILE_PERMISSIONS.map((name) => [name, { description: `Needs ${name}.` }]),
        ),
      ),
    ).toBe(every);

    const options = await plistFor({
      location: {
        description: "Finds notes near you.",
        background: true,
        precision: "approximate",
      },
      calendars: { description: "Adds due dates.", access: "writeOnly" },
      localNetwork: { description: "Finds printers.", bonjour: ["_ipp._tcp", "_http._tcp"] },
    });
    expect(options).toContain(
      "\t<key>NSLocationWhenInUseUsageDescription</key>\n\t<string>Finds notes near you.</string>",
    );
    expect(options).toContain(
      "\t<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>\n\t<string>Finds notes near you.</string>",
    );
    expect(options).toContain("\t<key>NSLocationDefaultAccuracyReduced</key>\n\t<true/>");
    expect(options).toContain(
      "\t<key>NSCalendarsWriteOnlyAccessUsageDescription</key>\n\t<string>Adds due dates.</string>",
    );
    expect(options).not.toContain("NSCalendarsFullAccessUsageDescription");
    expect(options).toContain(
      "\t<key>NSBonjourServices</key>\n\t<array>\n\t\t<string>_ipp._tcp</string>\n" +
        "\t\t<string>_http._tcp</string>\n\t</array>",
    );
    // Options that only change the Android manifest leave Info.plist alone.
    expect(
      await plistFor({
        bluetooth: { description: "Finds your scale.", advertise: true, neverForLocation: true },
        contacts: { description: "Shares a note.", write: true },
        photos: { description: "Backs up photos.", media: ["video"] },
      }),
    ).toBe(
      await plistFor({
        bluetooth: "Finds your scale.",
        contacts: "Shares a note.",
        photos: "Backs up photos.",
      }),
    );
    // Notifications have no key.
    expect(keys(await plistFor({ notifications: "Tells you when a note is shared." }))).toEqual([]);
  });

  it("lets permissions.localNetwork replace the dev build's local network sentence", async () => {
    const dev = context();
    const shell = (await generated(dev))["App/Info.plist"]!;
    expect(shell).toContain("<string>Connects to the Farm.js dev server on your network.</string>");
    const plist = (
      await generated({
        ...dev,
        mobile: { ...dev.mobile, permissions: declared({ localNetwork: "Finds printers." }) },
      })
    )["App/Info.plist"]!;
    expect(plist).toContain(
      "\t<key>NSLocalNetworkUsageDescription</key>\n\t<string>Finds printers.</string>",
    );
    expect(plist).not.toContain("Farm.js dev server");
  });

  it("copies the app's Swift module classes next to the project, outside the built target", async () => {
    const root = await tempDir();
    const dir = path.join(root, "src/native");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "DeviceModule.swift"), "import Foundation\n");
    await writeFile(path.join(dir, "DeviceModule.kt"), "package com.example\n");
    const files = await generated(
      context({
        appModules: {
          dir,
          specs: [{ name: "Device", file: path.join(dir, "NativeDevice.ts") }],
          android: [path.join(dir, "DeviceModule.kt")],
          ios: [path.join(dir, "DeviceModule.swift")],
        },
      }),
    );
    expect(files["FarmAppModules/DeviceModule.swift"]).toBe("import Foundation\n");
    expect(Object.keys(files).filter((file) => file.endsWith(".kt"))).toEqual([]);
    // iOS does not host React Native yet, so the project neither builds nor lists the class.
    expect(files["App.xcodeproj/project.pbxproj"]).not.toContain("DeviceModule");
    expect(files["App.xcodeproj/project.pbxproj"]).toBe(
      (await generated(context()))["App.xcodeproj/project.pbxproj"],
    );
  });

  it("registers the bridge only with origin and main-frame checks, and evaluates only into the app", async () => {
    const files = await generated(context());
    const registration = /addScriptMessageHandler|\.add\([^)]*\bname:/;
    for (const [file, source] of Object.entries(files)) {
      if (!registration.test(source)) continue;
      // Every file that registers a message handler checks the frame and its origin.
      expect(file).toBe("App/FarmBridge.swift");
      expect(source).toContain("message.frameInfo.isMainFrame");
      expect(source).toContain("message.frameInfo.securityOrigin");
    }
    const bridge = files["App/FarmBridge.swift"];
    expect(bridge.match(new RegExp(registration, "g"))).toHaveLength(1);
    expect(bridge).toContain(
      "controller.add(self, contentWorld: .page, name: FarmBridge.handlerName)",
    );
    expect(bridge).not.toContain("WKScriptMessageHandlerWithReply");
    // The handler drops anything before parsing it unless it comes from the app's main frame.
    const handler = bridge.slice(
      bridge.indexOf("didReceive message: WKScriptMessage"),
      bridge.indexOf("handle(raw)"),
    );
    expect(handler).toMatch(
      /guard message\.frameInfo\.isMainFrame,\s+FarmBridge\.origin\(of: message\.frameInfo\.securityOrigin\) == config\.origin,\s+message\.webView === webView,/,
    );
    // The document-start script is main frame only and guarded by the app origin.
    expect(bridge).toContain(
      "WKUserScript(source: scoped, injectionTime: .atDocumentStart, forMainFrameOnly: true)",
    );
    expect(bridge).toContain(
      'let scoped = "if (location.origin === \\(FarmBridge.jsString(config.origin))) {\\n\\(source)\\n}"',
    );
    // Replies only go into a page on the app origin.
    for (const [file, source] of swiftFiles(files)) {
      if (file !== "App/FarmBridge.swift") expect(source).not.toContain("evaluateJavaScript(");
    }
    expect(bridge).toMatch(
      /guard let webView, let current = webView\.url, config\.isAppURL\(current\) else \{ return \}\n\s+webView\.evaluateJavaScript\(/,
    );
    // Malformed messages are dropped: no force unwraps or force casts on message fields.
    expect(bridge).not.toMatch(/message\[[^\]]+\]!|as! /);
    expect(bridge).toContain("if FarmBuild.dev {");
  });

  it("keeps the device session in the Keychain on this device only, out of every WebView", async () => {
    const files = await generated({ ...context(), basePath: "/docs" });
    const session = files["App/MobileSession.swift"]!;
    expect(session).toContain("kSecClassGenericPassword");
    expect(session).toContain("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly");
    expect(session).not.toMatch(/kSecAttrSynchronizable|UserDefaults/);
    // Its own cookie-less URLSession: nothing it sends or receives lands in a shared jar.
    expect(session).toContain("configuration.httpCookieStorage = nil");
    expect(session).toContain("configuration.httpCookieAcceptPolicy = .never");
    expect(session).toContain('request.setValue(appId, forHTTPHeaderField: "X-Farm-Mobile")');
    expect(session).not.toMatch(/evaluateJavaScript|"Origin"/);
    for (const endpoint of ["challenge", "refresh", "revoke"]) {
      expect(session).toContain(`"/__farm/mobile/session/${endpoint}"`);
    }
    expect(session).toContain('private static let marker = "farm_mobile"');
    expect(files["App/FarmBuild.swift"]).toContain('static let basePath = "/docs"');
    expect(files["App/SceneDelegate.swift"]).toContain("MobileSession.start(config: config)");
    expect(files["App/Page.swift"]!.match(/MobileSession\.shared\?\.sync\(\)/g)).toHaveLength(2);
  });

  it("signs native screens in only under auth.basePath on mobile.server, with no cookie or redirect", async () => {
    const files = await generated(context({ authBasePath: "/api/auth" }));
    expect(files["App/FarmBuild.swift"]).toContain('static let authBasePath = "/api/auth"');
    expect((await generated(context()))["App/FarmBuild.swift"]).toContain(
      'static let authBasePath = ""',
    );
    const session = files["App/MobileSession.swift"]!;
    const signIn = session.slice(
      session.indexOf("    func signIn(path: String, body: String)"),
      session.indexOf("    nonisolated static func isAuthRoute("),
    );
    // The path is checked before anything is sent, and the URL is always mobile.server's.
    expect(signIn).toContain(
      "guard Self.isAuthRoute(path, authBasePath: FarmBuild.authBasePath) else {",
    );
    expect(signIn).toContain(
      "var request = URLRequest(url: config.url(FarmBuild.basePath + path))",
    );
    expect(signIn).toContain('request.httpMethod = "POST"');
    expect(signIn).toContain("request.httpShouldHandleCookies = false");
    const sent = signIn.slice(0, signIn.indexOf("let reply = SignInReply("));
    expect(sent).toContain("try await http.data(for: request)");
    expect(sent).not.toMatch(/"Cookie"|"Origin"|X-Farm-Mobile/);
    // The session's URLSession refuses every redirect, so a 3xx comes back as it is.
    expect(session).toContain(
      "http = URLSession(configuration: configuration, delegate: RefuseRedirects(), delegateQueue: nil)",
    );
    expect(session).toMatch(
      /willPerformHTTPRedirection response: HTTPURLResponse,\n\s+newRequest request: URLRequest\n\s+\) async -> URLRequest\? \{\n\s+nil\n/,
    );
    // A refused sign-in or a redirect keeps no cookie and issues nothing; a success issues the
    // device token through the same challenge and exchange a web sign-in uses.
    const refused = signIn.indexOf(
      "guard (200..<300).contains(response.statusCode), !cookies.isEmpty else { return reply }",
    );
    expect(refused).toBeGreaterThan(0);
    expect(signIn.indexOf("await store.setCookie(cookie)")).toBeGreaterThan(refused);
    expect(signIn.indexOf("await issue(cookieHeader: header)")).toBeGreaterThan(refused);
    expect(session.match(/post\("\/__farm\/mobile\/session\/challenge"/g)).toHaveLength(1);
  });

  it("reaches native sign-in only from native code, never from a WebView page", async () => {
    const files = await generated(context({ authBasePath: "/api/auth" }));
    // WebView pages reach native code only through FarmBridge's message handler, which never
    // touches the device session, and the scene registers no plugins.
    expect(files["App/FarmBridge.swift"]).not.toMatch(/MobileSession|signIn|session/i);
    expect(files["App/SceneDelegate.swift"]).toContain("let plugins: [String: FarmPlugin] = [:]");
    expect(files["App/farm-bridge.js"]).not.toMatch(/signIn|session/i);
    for (const [file, source] of swiftFiles(files)) {
      // No type adopts FarmPlugin, so a page's `__farmBridge.call` reaches no native code.
      expect(source, file).not.toMatch(
        /(?:class|struct|enum|extension)\s+\w+\s*:[^{]*\bFarmPlugin\b/,
      );
      // iOS has no React Native host yet, so nothing calls it; the method waits for that module.
      if (file !== "App/MobileSession.swift") expect(source, file).not.toMatch(/\.signIn\(/);
    }
    expect(files["App/Page.swift"]!.match(/MobileSession\.shared\?\.\w+/g)).toEqual([
      "MobileSession.shared?.sync",
      "MobileSession.shared?.sync",
    ]);
  });

  it("sets FarmBuild.dev only under farm dev, and reads launch overrides only when it is set", async () => {
    const farmBuild = async (ctx: MobileShellContext) =>
      (await generated(ctx))["App/FarmBuild.swift"];
    expect(await farmBuild(context())).toContain("static let dev = true");
    expect(await farmBuild(buildContext())).toContain("static let dev = false");

    const files = await generated(buildContext());
    const scene = files["App/SceneDelegate.swift"];
    for (const [file, source] of swiftFiles(files)) {
      if (file !== "App/SceneDelegate.swift") {
        expect(source).not.toContain("ProcessInfo.processInfo.arguments");
        expect(source).not.toContain("UserDefaults");
      }
    }
    expect(scene).toContain("let arguments = ProcessInfo.processInfo.arguments");
    expect(scene).toContain("LaunchOptions.read(arguments: arguments, dev: FarmBuild.dev)");
    // -FarmOpen, the one option every build reads, only visits a path of the app's own server.
    expect(scene).toContain("LaunchOpen.read(arguments: arguments)");
    expect(scene).toContain('path.hasPrefix("/"), !path.hasPrefix("//")');
    expect(scene.match(/ProcessInfo\.processInfo\.arguments/g)).toHaveLength(1);
    // The first statement of read() returns the defaults outside dev builds.
    const read = scene.slice(scene.indexOf("static func read("));
    expect(read).toMatch(
      /^static func read\(arguments: \[String\], dev: Bool\) -> LaunchOptions \{\n\s+guard dev else \{ return LaunchOptions\(server: nil, pool: poolSize\) \}/,
    );
    const guard = read.indexOf("guard dev else");
    for (const name of ['"-FarmServer"', '"-FarmPool"']) {
      expect(scene.indexOf(name)).toBeGreaterThan(scene.indexOf("static func read(") + guard);
    }
  });

  it("reads screen on every rule, tab roots included, with module ids from the route", async () => {
    const files = await generated(context());
    const routes = files["App/RouteConfig.swift"];
    expect(routes).toContain(
      'private static let screens: Set<String> = [web, "native", "platform", "server"]',
    );
    // "server" rules draw the page the server renders, and fall back to the web screen.
    expect(files["App/Navigator.swift"]).toContain('if rule.screen == "server" {');
    expect(files["App/Navigator.swift"]).toContain(
      "self.showWeb(replacing: screen, url: url, reason: reason)",
    );
    expect(files["App/ServerScreens.swift"]).toContain(
      'static let contentType = "application/vnd.farm.native+json"',
    );
    // A server screen titles the navigation bar only: UIViewController.title would also rename
    // the tab bar item when the screen is a tab's root.
    expect(files["App/ServerScreens.swift"]).toContain("parent?.navigationItem.title = title");
    expect(files["App/ServerScreens.swift"]).not.toMatch(/parent\?\.title = /);
    // An info-level selection log does not prove the tree loaded and is not persisted by log show.
    const server = files["App/ServerScreens.swift"];
    const completion =
      'Navigator.log.notice("server screen ready: \\(self.url.path, privacy: .public)")';
    expect(server).toContain(completion);
    expect(server.indexOf(completion)).toBeGreaterThan(
      server.indexOf("scroll.addSubview(content)"),
    );
    expect(server.indexOf(completion)).toBeGreaterThan(server.indexOf("loaded = true"));
    // A redraw replaces only the previous tree: the scroll view also holds the refresh control,
    // and pull to refresh stops working once that leaves the view.
    expect(server).toContain("scroll.refreshControl = refresher");
    expect(server).not.toContain("scroll.subviews");
    expect(server).toContain("drawn?.removeFromSuperview()");
    // Table cells (`flex: <colspan> 1 0`) split a row's width by their grow, so columns line up:
    // a stack's hugging priority alone gives the free width to one of them.
    expect(server).toContain(
      "other.widthAnchor.constraint(equalTo: first.widthAnchor, multiplier: grow / firstGrow)",
    );
    expect(files["App/Navigator.swift"]).toContain('screen.navigationItem.title = ""');
    expect(routes).toContain(
      'let screen = (json["screen"] as? String).flatMap { screens.contains($0) ? $0 : nil } ?? web',
    );
    expect(routes).toContain("var isNative: Bool { screen != RouteConfig.web }");
    expect(routes).toContain('route.map { $0 == "/" ? "app" : "app\\($0)" }');
    const navigator = files["App/Navigator.swift"];
    expect(navigator).toContain("makeScreen(isModal: false, rule: config.match(url), url: url)");
    expect(navigator).toContain("if rule.isNative {");
    expect(navigator).toContain("SFSafariViewController(url: url)");
    expect(navigator).toContain("sheet.modalPresentationStyle = .pageSheet");
    expect(navigator).toContain("stack.interactivePopGestureRecognizer?.isEnabled = true");
    // A transition blocks visits only until UIKit ends it or the cap passes: a present()
    // completion that never runs (seen on Mac Catalyst) must not stop navigation for good.
    expect(navigator.match(/transitioning = true/g)).toHaveLength(1);
    expect(navigator).toMatch(
      /private func beginTransition\(\) -> Int \{\n\s+transition \+= 1\n\s+transitioning = true\n\s+let id = transition\n\s+DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ Navigator\.warmWait \+ Navigator\.transitionCap\)/,
    );
    const screens = files["App/NativeScreens.swift"];
    expect(screens).toContain("Farm does not build page.swift screens yet.");
    expect(screens).toContain("The native screen \\(module) is not in this build.");
    expect(files["App/Page.swift"]).toContain(
      "func webViewWebContentProcessDidTerminate(_ webView: WKWebView)",
    );
  });

  it("grants getUserMedia to the app's own pages, without a WebKit prompt per load", async () => {
    const page = (await generated(context()))["App/Page.swift"]!;
    expect(page).toContain(
      "@objc(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:)",
    );
    const method = page.slice(page.indexOf("requestMediaCapturePermissionFor origin"));
    expect(method).toMatch(
      /let own = frame\.isMainFrame && FarmBridge\.origin\(of: origin\) == config\.origin\n\s+decisionHandler\(own \? \.grant : \.deny\)/,
    );
    expect(page.match(/requestMediaCapturePermissionFor origin/g)).toHaveLength(1);
  });

  it("loads every app document with the shell header, so it keeps the mobile client", async () => {
    // WKWebView cannot answer https requests from the app, so the iOS project bundles no client
    // files: the mobile client loads from the server and stays in WebKit's cache.
    const assets = {
      dir: "/app/.farm/client",
      entry: "/farm-mobile-client-h1a2b3c4d.js",
      files: ["/farm-mobile-client-h1a2b3c4d.js"],
    };
    const withAssets = await generated({ ...buildContext(), assets });
    expect(Object.keys(withAssets)).toEqual(Object.keys(await generated(buildContext())));
    expect(
      Object.keys(withAssets).some((file) => /farm-www|farm-assets|farm-mobile-client/.test(file)),
    ).toBe(false);

    const page = withAssets["App/Page.swift"];
    expect(page).toContain('request.setValue("ios", forHTTPHeaderField: Page.shellHeader)');
    expect(page).toContain('static let shellHeader = "X-Farm-Shell"');
    // The one place documents load from, and the policy that sends header-less app documents
    // (redirects, router fallbacks, reloads) through it.
    expect(page.match(/webView\.load\(/g)).toHaveLength(1);
    expect(page).toMatch(
      /if decision == \.allow, let url = navigationAction\.request\.url, needsShellHeader\(navigationAction, url\) \{\n\s+decisionHandler\(\.cancel\)\n\s+load\(url\)/,
    );
    expect(page).toContain("action.navigationType != .backForward");
    expect(page).toContain('(action.request.httpMethod ?? "GET").uppercased() == "GET"');
    expect(page).toContain("action.request.value(forHTTPHeaderField: Page.shellHeader) == nil");
  });

  it("tells a page through the bridge each time its screen shows it again", async () => {
    const files = await generated(context());
    const bridge = files["App/FarmBridge.swift"];
    expect(bridge).toContain(
      'evaluate("window.__farmBridge && window.__farmBridge._screenShow()")',
    );
    const screen = files["App/ScreenViewController.swift"];
    const body = (source: string, signature: string) =>
      source.slice(
        source.indexOf(signature),
        source.indexOf("\n    }\n", source.indexOf(signature)),
      );
    // UIKit's appearance after the screen was out of view: its tab selected again, the screen
    // above it popped. A first showing and a cancelled back swipe never disappeared.
    expect(body(screen, "override func viewDidAppear(")).toContain("backInView()");
    expect(body(screen, "override func viewDidDisappear(")).toMatch(
      /super\.viewDidDisappear\(animated\)\n\s+outOfView = true/,
    );
    expect(body(screen, "func backInView()")).toMatch(
      /guard outOfView else \{ return \}\n\s+outOfView = false\n\s+page\?\.bridge\.screenShow\(\)/,
    );
    // UIKit tells a page sheet's presenter nothing: the navigator covers the screen under a sheet
    // and shows it again when the sheet closes or is swiped down, unless the screen reloads or a
    // visit left it.
    const navigator = files["App/Navigator.swift"];
    expect(body(navigator, "private func presentModal(")).toContain(
      "(stacks[current].topViewController as? ScreenViewController)?.coveredBySheet()",
    );
    const dismiss = body(navigator, "private func dismissModal(");
    expect(dismiss).toMatch(
      /guard !refresh, let self, let under,\s+self\.stacks\[self\.current\]\.topViewController === under\s+else \{ return \}\s+under\.backInView\(\)/,
    );
    expect(body(navigator, "func presentationControllerDidDismiss(")).toContain(
      "(stacks[current].topViewController as? ScreenViewController)?.backInView()",
    );
    // A push into a pooled page, which has run since launch: once its render is done, and never
    // when the render failed and the page loads the document instead.
    expect(navigator).toContain("screen.render(url, showing: true)");
    expect(body(screen, "func page(_ page: Page, rendered token: Int")).toMatch(
      /shown\(title\)\n\s+if showOnRender \{\n\s+showOnRender = false\n\s+page\.bridge\.screenShow\(\)/,
    );
    expect(body(screen, "func page(_ page: Page, renderError token: Int")).toContain(
      "showOnRender = false",
    );
    // The event itself is the shared bridge script's, the same on Android.
    for (const [, source] of swiftFiles(files)) expect(source).not.toContain("dispatchEvent");
    expect(files["App/farm-bridge.js"]).toContain(
      'window.dispatchEvent(new Event("farm:screenshow"))',
    );
  });

  it("uses the Android shell's colors", async () => {
    const theme = (await generated(context()))["App/Theme.swift"];
    const androidDir = fileURLToPath(
      new URL("../../templates/android/app/src/main/res", import.meta.url),
    );
    const colors = async (dir: string) =>
      Object.fromEntries(
        [
          ...(await readFile(path.join(androidDir, dir, "colors.xml"), "utf8")).matchAll(
            /<color name="farm_(\w+)">#([0-9A-F]{6})<\/color>/g,
          ),
        ].map(([, name, value]) => [name, value]),
      );
    const light = await colors("values");
    const dark = await colors("values-night");
    expect(Object.keys(light).sort()).toEqual(["accent", "background", "surface", "text"]);
    for (const name of Object.keys(light)) {
      expect(theme).toContain(
        `static let ${name} = dynamic(light: 0x${light[name]}, dark: 0x${dark[name]})`,
      );
    }
  });

  it("maps tab icons to SF Symbols", () => {
    expect(resolveTabSymbol("note.text")).toBe("note.text");
    expect(resolveTabSymbol("ic_notes")).toBe("note.text");
    expect(resolveTabSymbol("gear")).toBe("gearshape");
    expect(resolveTabSymbol("Settings")).toBe("gearshape");
    expect(resolveTabSymbol("house")).toBe("house");
    expect(resolveTabSymbol("star.fill")).toBe("star.fill");
  });
});

/** True when `command args` exits 0. */
async function runs(command: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(command, args);
    return true;
  } catch {
    return false;
  }
}

const hasPlutil = process.platform === "darwin" && (await runs("plutil", ["-help"]));
const hasSwiftc = await runs("swiftc", ["--version"]);

/**
 * An SDK with UIKit and WebKit to type-check against: the iOS Simulator SDK when Xcode is
 * installed, else the macOS SDK's Mac Catalyst frameworks, which the Command Line Tools ship.
 */
async function uikitSdk(): Promise<string[] | undefined> {
  if (process.platform !== "darwin" || !hasSwiftc) return undefined;
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  try {
    const { stdout } = await execFileAsync("xcrun", [
      "--sdk",
      "iphonesimulator",
      "--show-sdk-path",
    ]);
    return [
      "-sdk",
      stdout.trim(),
      "-target",
      `${arch}-apple-ios${IOS_DEPLOYMENT_TARGET}-simulator`,
    ];
  } catch {
    // Command Line Tools only.
  }
  try {
    const sdk = (await execFileAsync("xcrun", ["--show-sdk-path"])).stdout.trim();
    const ios = path.join(sdk, "System", "iOSSupport");
    await stat(path.join(ios, "System", "Library", "Frameworks", "UIKit.framework"));
    return [
      "-sdk",
      sdk,
      "-target",
      `${arch}-apple-ios${IOS_DEPLOYMENT_TARGET}-macabi`,
      "-Fsystem",
      path.join(ios, "System", "Library", "Frameworks"),
      "-I",
      path.join(ios, "usr", "lib", "swift"),
    ];
  } catch {
    return undefined;
  }
}

const sdkFlags = await uikitSdk();

const DEVICE_KEY = fileURLToPath(
  new URL("../../templates/ios-plugins/DeviceKeyPlugin.swift", import.meta.url),
);

/** `ctx` with `mobile.permissions.biometrics`, which turns DeviceKey on. */
function withBiometrics(ctx: MobileShellContext): MobileShellContext {
  return {
    ...ctx,
    mobile: { ...ctx.mobile, permissions: declared({ biometrics: "Signs you in to Notes." }) },
  };
}

describe("DeviceKey", () => {
  it("adds nothing without mobile.permissions.biometrics", async () => {
    for (const ctx of [
      context(),
      {
        ...context(),
        mobile: { ...context().mobile, permissions: declared({ camera: "Scans." }) },
      },
    ]) {
      const files = await generated(ctx);
      expect(Object.keys(files).filter((file) => /DeviceKey/.test(file))).toEqual([]);
      expect(files["App/SceneDelegate.swift"]).toContain("let plugins: [String: FarmPlugin] = [:]");
      expect(files["App.xcodeproj/project.pbxproj"]).not.toContain("DeviceKey");
      expect(files["App/Info.plist"]).not.toContain("NSFaceIDUsageDescription");
    }
  });

  it("builds and registers native.DeviceKey with mobile.permissions.biometrics", async () => {
    const files = await generated(withBiometrics(buildContext()));
    expect(files["App/DeviceKeyPlugin.swift"]).toBe(await readFile(DEVICE_KEY, "utf8"));
    expect(files["App/SceneDelegate.swift"]).toContain(
      'let plugins: [String: FarmPlugin] = ["DeviceKey": DeviceKeyPlugin()]',
    );
    expect(files["App/SceneDelegate.swift"]).not.toContain("[String: FarmPlugin] = [:]");
    // The sentence is the Face ID usage string, which iOS needs before LocalAuthentication runs.
    expect(files["App/Info.plist"]).toContain(
      "<key>NSFaceIDUsageDescription</key>\n\t<string>Signs you in to Notes.</string>",
    );
    const { objects, ofType } = parseProject(files);
    const [[, target]] = ofType("PBXNativeTarget") as [[string, PbxObject]];
    const sources = target.buildPhases
      .map((id: string) => objects[id])
      .find((object: PbxObject) => object.isa === "PBXSourcesBuildPhase")
      .files.map((id: string) => objects[objects[id]!.fileRef]!.path);
    expect(sources).toContain("DeviceKeyPlugin.swift");
  });

  it("registers DeviceKey next to the app's modules for web screens", async () => {
    const scene = (
      await readFile(
        fileURLToPath(new URL("../../templates/ios/App/SceneDelegate.swift", import.meta.url)),
        "utf8",
      )
    ).replace(PLUGINS_FROM, PLUGINS_TO);
    const files = await createIosShellPlugins(withBiometrics(buildContext()), [
      { path: "App/SceneDelegate.swift", contents: scene },
    ]);
    expect(files.map((file) => file.path)).toEqual([
      "App/DeviceKeyPlugin.swift",
      "App/SceneDelegate.swift",
    ]);
    expect(files[1]!.contents).toContain(
      'let plugins = farmWebModules().merging(["DeviceKey": DeviceKeyPlugin()] as [String: FarmPlugin]) { module, _ in module }',
    );
  });

  it("refuses an app module for web screens named DeviceKey", async () => {
    const ctx = withBiometrics(buildContext());
    ctx.appModules = {
      dir: "/app/src/native",
      specs: [
        {
          name: "DeviceKey",
          file: "/app/src/native/NativeDeviceKey.ts",
          web: { methods: [], unsupported: [] },
        },
      ],
      android: [],
      ios: [],
    } as unknown as MobileShellContext["appModules"];
    await expect(createIosProject(ctx)).rejects.toThrow(
      "mobile.modules.DeviceKey.web: DeviceKey is the shell's own module, which mobile.permissions.biometrics turns on. Rename the app's module, or remove web.",
    );
  });

  it("keeps the private key in the Secure Enclave, usable only after the enrolled biometric", async () => {
    const swift = await readFile(DEVICE_KEY, "utf8");
    // A P-256 key made in the Secure Enclave, kept on this device and bound to today's enrollment.
    expect(swift).toContain("kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave");
    expect(swift).toContain("kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom");
    expect(swift).toContain("kSecAttrKeySizeInBits as String: 256");
    expect(swift).toContain(
      "kSecAttrAccessibleWhenUnlockedThisDeviceOnly,\n            keyAccess,",
    );
    expect(swift).toContain(
      "        #if targetEnvironment(simulator)\n        // The Simulator refuses a Secure Enclave key bound to biometrics; `sign` asks for Face ID.\n        [.privateKeyUsage]\n        #else\n        [.privateKeyUsage, .biometryCurrentSet]\n        #endif",
    );
    expect(swift).not.toMatch(
      /kSecAttrAccessibleAfterFirstUnlock|kSecAttrAccessibleAlways|\.devicePasscode|\.userPresence|\.biometryAny|deviceOwnerAuthentication\b/,
    );
    // The prompt shows the page's reason, then signs ECDSA over SHA-256, DER encoded. Only a
    // Simulator build asks for Face ID apart from the key.
    expect(swift).toMatch(
      /#if targetEnvironment\(simulator\)\n        context\.evaluatePolicy\(\.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason\)[\s\S]*?#else[\s\S]*?context\.evaluateAccessControl\(access, operation: \.useKeySign, localizedReason: reason\)[\s\S]*?#endif/,
    );
    expect(swift.match(/evaluatePolicy\(/g)).toHaveLength(1);
    expect(swift.match(/targetEnvironment\(simulator\)/g)).toHaveLength(2);
    expect(swift).toContain(".ecdsaSignatureMessageX962SHA256");
    // Keys are named per app, so apps never share one.
    expect(swift).toContain('prefix = "\\(bundleIdentifier ?? "app").farm.devicekey."');
    // Every rejection code the page reads.
    for (const code of ["canceled", "unavailable", "locked_out", "no_key", "invalid_args"]) {
      expect(swift).toContain(`code: "${code}"`);
    }
  });

  it("never logs keys, data, or signatures", async () => {
    const swift = await readFile(DEVICE_KEY, "utf8");
    expect(swift).not.toMatch(/\b(?:print|NSLog|os_log|debugPrint|dump)\(|Logger\(|\.log\./);
    expect(swift).toContain("let logsValues = false");
    const bridge = (await generated(context()))["App/FarmBridge.swift"]!;
    expect(bridge).toContain(
      'let shown = plugins[pluginName]?.logsValues == false ? "<not logged>" : payload',
    );
    expect(bridge).toContain("-> \\(shown, privacy: .public)");
    expect(bridge).not.toContain("-> \\(payload, privacy: .public)");
  });

  it("encodes the public key as the DER SubjectPublicKeyInfo of a P-256 key", async () => {
    const swift = await readFile(DEVICE_KEY, "utf8");
    const header = /publicKeyHeader = Data\(\[([\s\S]*?)\]\)/.exec(swift)![1]!;
    const bytes = Buffer.from(header.match(/0x[0-9A-F]{2}/g)!.map((byte) => Number(byte)));
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    // What SecKeyCopyExternalRepresentation returns for a P-256 public key: 0x04 || X || Y.
    const point = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x!, "base64url"),
      Buffer.from(jwk.y!, "base64url"),
    ]);
    const spki = Buffer.concat([bytes, point]);
    expect(spki).toEqual(publicKey.export({ format: "der", type: "spki" }));
    // A server reads it, and checks a DER signature with it.
    const key = createPublicKey({ key: spki, format: "der", type: "spki" });
    const challenge = Buffer.from("challenge");
    expect(verify("sha256", challenge, key, signData("sha256", challenge, privateKey))).toBe(true);
  });

  it.skipIf(!hasSwiftc || process.platform !== "darwin")(
    "checks names and base64url the way the plugin does, before any key is touched",
    async () => {
      const swift = await readFile(DEVICE_KEY, "utf8");
      const extract = (signature: string) =>
        new RegExp(`    nonisolated static func ${signature}[\\s\\S]*?\\n    \\}\\n`)
          .exec(swift)![0]
          .replace("nonisolated ", "");
      const names = [
        "session",
        "a",
        "Sophie.sign-in_v2",
        "k".repeat(64),
        "",
        "k".repeat(65),
        "a b",
        "a/b",
        "../x",
        "caf\u00e9",
        "a\n",
      ];
      const encoded = [
        "AQID",
        "AQI",
        "AQ",
        "AQ==",
        "AQI=",
        "-_8",
        "",
        "A",
        "AQ=",
        "AQ===",
        "AQID=",
        "AQ+/",
        "AQ ID",
      ];
      const dir = await tempDir();
      const main = `import Foundation
enum Check {
${extract("isName\\(")}${extract("base64url\\(decoding")}${extract("base64url\\(_ data")}}
let names: [String] = [${names.map((name) => JSON.stringify(name)).join(", ")}]
print(names.map { Check.isName($0) ? "1" : "0" }.joined())
let encoded: [String] = [${encoded.map((text) => JSON.stringify(text)).join(", ")}]
for text in encoded {
    print(Check.base64url(decoding: text).map { $0.map { String(format: "%02x", $0) }.joined() } ?? "nil")
}
print(Check.base64url(Data([0xfb, 0xff])), Check.base64url(Data([1, 2, 3])))
`;
      await writeFile(path.join(dir, "main.swift"), main);
      await execFileAsync("swiftc", ["-o", path.join(dir, "check"), path.join(dir, "main.swift")], {
        maxBuffer: 16 * 1024 * 1024,
      });
      const { stdout } = await execFileAsync(path.join(dir, "check"));
      expect(stdout.trim().split("\n")).toEqual([
        "11110000000",
        "010203",
        "0102",
        "01",
        "01",
        "0102",
        "fbff",
        "",
        "nil",
        "nil",
        "nil",
        "nil",
        "nil",
        "nil",
        "-_8 AQID",
      ]);
    },
    120_000,
  );
});

describe("page shells", () => {
  const html =
    "<!DOCTYPE html><html data-farm-page-shell><head><style>p{color:red}</style></head><body><p>Loading</p></body></html>";
  const shells = {
    client: "/farm-mobile-client-h1a2b3c4d.js",
    routes: { "/notes": "0123456789abcdef.html" },
    files: { "0123456789abcdef.html": html },
  };
  const withShells = () => {
    const base = context({ command: "build" });
    return context({
      command: "build",
      shells,
      manifest: { ...base.manifest, shells: { client: shells.client, routes: shells.routes } },
    });
  };

  it("bundles the shells as a folder resource and maps routes to them in farm-routes.json", async () => {
    const files = await generated(withShells());
    expect(files[`App/${IOS_PAGE_SHELLS_DIR}/0123456789abcdef.html`]).toBe(html);
    expect(JSON.parse(files["App/farm-routes.json"]).shells).toEqual({
      client: "/farm-mobile-client-h1a2b3c4d.js",
      routes: { "/notes": "0123456789abcdef.html" },
    });
    const { objects, ofType } = parseProject(files);
    const [[, target]] = ofType("PBXNativeTarget") as [[string, PbxObject]];
    const resources = target.buildPhases
      .map((id: string) => objects[id])
      .find((object: PbxObject) => object.isa === "PBXResourcesBuildPhase")
      .files.map((id: string) => objects[objects[id]!.fileRef]!);
    expect(resources.find((file: PbxObject) => file.path === IOS_PAGE_SHELLS_DIR)).toMatchObject({
      isa: "PBXFileReference",
      lastKnownFileType: "folder",
    });
    // Without shells the project has no such folder.
    const plain = await generated(context({ command: "build" }));
    expect(Object.keys(plain).some((file) => file.includes(IOS_PAGE_SHELLS_DIR))).toBe(false);
    expect(plain["App.xcodeproj/project.pbxproj"]).not.toContain(IOS_PAGE_SHELLS_DIR);
  });

  it("shows a shell with loadHTMLString before a cold document load, never on a warm render", async () => {
    const files = await generated(context());
    const navigator = files["App/Navigator.swift"];
    const warm = navigator.slice(
      navigator.indexOf("if warm {"),
      navigator.indexOf("} else {", navigator.indexOf("if warm {")),
    );
    expect(warm).toContain("screen.render(url, showing: true)");
    expect(warm).not.toContain("shell");
    expect(navigator).toContain("screen.load(url, shell: shell)");
    const page = files["App/Page.swift"];
    expect(page).toContain("shellNavigation = webView.loadHTMLString(shell, baseURL: url)");
    // The document loads once the shell has finished, with the shell header.
    expect(page).toContain("if navigation === shellNavigation {\n            loadShellTarget()");
    expect(page).toContain("shells?.observe(client)");
    expect(files["App/PageShells.swift"]).toContain("subdirectory: PageShells.directory");
    expect(files["App/SceneDelegate.swift"]).toContain(
      "let shells = PageShells.load(config: config)",
    );
  });
});

describe("generated files on this machine's tools", () => {
  it.skipIf(!hasSwiftc || process.platform !== "darwin")(
    "sends server screens only cookies valid for the request URL",
    async () => {
      const source = (await generated(context()))["App/ServerScreens.swift"]!;
      const match = /    nonisolated static func matchingCookies\([\s\S]*?\n    \}\n/.exec(
        source,
      )![0];
      const program = `import Foundation
enum ScreenCookies {
${match}
}
func cookie(_ name: String, _ domain: String, _ path: String = "/", secure: Bool = false, expired: Bool = false) -> HTTPCookie {
    var properties: [HTTPCookiePropertyKey: Any] = [.name: name, .value: "value", .domain: domain, .path: path]
    if secure { properties[.secure] = "TRUE" }
    if expired { properties[.expires] = Date(timeIntervalSince1970: 1) }
    return HTTPCookie(properties: properties)!
}
let cookies = [
    cookie("host", "notes.example.com"),
    cookie("domain", ".notes.example.com"),
    cookie("secure", "notes.example.com", secure: true),
    cookie("admin", "notes.example.com", "/admin"),
    cookie("expired", "notes.example.com", expired: true),
    cookie("other", "other.example.com"),
]
let cases: [(String, [String])] = [
    ("http://notes.example.com/", ["domain", "host"]),
    ("https://notes.example.com/admin", ["admin", "domain", "host", "secure"]),
    ("https://notes.example.com/admin/notes", ["admin", "domain", "host", "secure"]),
    ("https://notes.example.com/administrator", ["domain", "host", "secure"]),
    ("https://sub.notes.example.com/", ["domain"]),
    ("https://notes.example.com.evil.test/", []),
]
for (address, expected) in cases {
    let actual = ScreenCookies.matchingCookies(cookies, for: URL(string: address)!).map(\\.name).sorted()
    precondition(actual == expected, "\\(address): \\(actual) != \\(expected)")
}
print("Cookie scope checks passed.")
`;
      const dir = await tempDir();
      const entry = path.join(dir, "cookies.swift");
      const binary = path.join(dir, "cookies");
      await writeFile(entry, program);
      await execFileAsync("swiftc", [entry, "-o", binary]);
      const { stdout } = await execFileAsync(binary);
      expect(stdout).toContain("Cookie scope checks passed.");
    },
    60_000,
  );

  it.skipIf(!hasPlutil)(
    "passes plutil: Info.plist lints, the project file converts",
    async () => {
      for (const ctx of [context(), buildContext()]) {
        const dir = await writeProject(ctx);
        await execFileAsync("plutil", ["-lint", path.join(dir, "App", "Info.plist")]);
        const { stdout } = await execFileAsync("plutil", [
          "-convert",
          "json",
          "-o",
          "-",
          path.join(dir, "App.xcodeproj", "project.pbxproj"),
        ]);
        // plutil reads the project file exactly as this test's parser does.
        expect(JSON.parse(stdout)).toEqual(parseProject(await generated(ctx)).project);
      }
    },
    60_000,
  );

  it.skipIf(!hasSwiftc)(
    "parses every generated Swift file with swiftc -parse",
    async () => {
      const dir = await writeProject(context());
      const files = swiftFiles(await generated(context())).map(([file]) => path.join(dir, file));
      expect(files.length).toBeGreaterThan(5);
      for (const file of files) await execFileAsync("swiftc", ["-parse", file]);
    },
    120_000,
  );

  it.skipIf(!hasSwiftc || process.platform !== "darwin")(
    "runs the shell's auth route check: only safe paths under auth.basePath",
    async () => {
      const session = (await generated(context()))["App/MobileSession.swift"]!;
      const check = /    nonisolated static func isAuthRoute\([\s\S]*?\n    \}\n/.exec(session)![0];
      const accepted = ["/api/auth/sign-in/email", "/api/auth/sign-up/email"];
      const refused = [
        "/api/auth",
        "/api/auth/",
        "/api/authx/sign-in/email",
        "/api/notes",
        "/api/auth/../notes",
        "/api/auth/%2e%2e/notes",
        "/api/auth/sign-in/email?callbackURL=https://evil.example",
        "/api/auth/sign-in/email#x",
        "/api/auth//evil.example/sign-in",
        "//evil.example/api/auth/sign-in/email",
        "https://evil.example/api/auth/sign-in/email",
        "/api/auth/sign-in/email\n",
        "/api/auth/sign-\u00e9/email",
      ];
      const dir = await tempDir();
      const cases = [
        ...accepted.map((path) => [path, "/api/auth"]),
        ...refused.map((path) => [path, "/api/auth"]),
        ["/api/auth/sign-in/email", ""],
      ];
      const main = `import Foundation
enum Check {
${check.replace("nonisolated ", "")}}
let cases: [(String, String)] = [${cases.map(([p, base]) => `(${JSON.stringify(p)}, ${JSON.stringify(base)})`).join(", ")}]
print(cases.map { Check.isAuthRoute($0.0, authBasePath: $0.1) ? "1" : "0" }.joined())
`;
      await writeFile(path.join(dir, "main.swift"), main);
      await execFileAsync("swiftc", ["-o", path.join(dir, "check"), path.join(dir, "main.swift")], {
        maxBuffer: 16 * 1024 * 1024,
      });
      const { stdout } = await execFileAsync(path.join(dir, "check"));
      expect(stdout.trim()).toBe(`${"1".repeat(accepted.length)}${"0".repeat(refused.length)}0`);
    },
    120_000,
  );

  it.skipIf(!sdkFlags)(
    "type-checks the Swift shell against UIKit and WebKit in Swift 5 and Swift 6 modes",
    async () => {
      for (const ctx of [context(), buildContext(), withBiometrics(buildContext())]) {
        const dir = await writeProject(ctx);
        const sources = swiftFiles(await generated(ctx)).map(([file]) => path.join(dir, file));
        for (const [version, defines] of [
          ["5", ["-D", "DEBUG"]],
          ["5", []],
          ["6", ["-D", "DEBUG"]],
        ] as const) {
          const { stderr } = await execFileAsync(
            "swiftc",
            [
              "-typecheck",
              "-swift-version",
              version,
              ...defines,
              ...sdkFlags!,
              "-module-name",
              "App",
              "-parse-as-library",
              ...sources,
            ],
            { maxBuffer: 16 * 1024 * 1024 },
          );
          // A delegate method that only "nearly matches" its requirement is never called.
          expect(stderr).not.toMatch(/error:|warning:/);
        }
      }
    },
    300_000,
  );

  it.skipIf(!sdkFlags)(
    "type-checks DeviceKey registered next to the app's modules for web screens",
    async () => {
      const ctx = withBiometrics(buildContext());
      const dir = await writeProject(ctx);
      const files = await generated(ctx);
      // SceneDelegate as the web modules step leaves it, then DeviceKey added; the dispatcher
      // itself needs React Native, so a stand-in returns the same type.
      const [, scene] = await createIosShellPlugins(ctx, [
        {
          path: "App/SceneDelegate.swift",
          contents: (
            await readFile(
              fileURLToPath(
                new URL("../../templates/ios/App/SceneDelegate.swift", import.meta.url),
              ),
              "utf8",
            )
          ).replace(PLUGINS_FROM, PLUGINS_TO),
        },
      ]);
      await writeFile(path.join(dir, "App/SceneDelegate.swift"), scene!.contents);
      await writeFile(
        path.join(dir, "App/FarmWebModules.swift"),
        "@MainActor\nfunc farmWebModules() -> [String: FarmPlugin] { [:] }\n",
      );
      const sources = [...swiftFiles(files).map(([file]) => file), "App/FarmWebModules.swift"].map(
        (file) => path.join(dir, file),
      );
      for (const version of ["5", "6"]) {
        const { stderr } = await execFileAsync(
          "swiftc",
          [
            "-typecheck",
            "-swift-version",
            version,
            ...sdkFlags!,
            "-module-name",
            "App",
            "-parse-as-library",
            ...sources,
          ],
          { maxBuffer: 16 * 1024 * 1024 },
        );
        expect(stderr).not.toMatch(/error:|warning:/);
      }
    },
    300_000,
  );
});

describe("the bridge script on iOS", () => {
  async function loadBridge(origin = "http://localhost:3000", client: string | null = null) {
    const files = await generated(context());
    const source = files["App/farm-bridge.js"].replace("__FARM_PLUGINS__", "[]");
    // What FarmBridge.swift installs: the script inside an origin check.
    const scoped = `if (location.origin === ${JSON.stringify("http://localhost:3000")}) {\n${source}\n}`;
    const posted: Array<Record<string, unknown>> = [];
    const window: Record<string, any> = {
      webkit: {
        messageHandlers: {
          farmNative: {
            postMessage: (message: unknown) => {
              // WKScriptMessage bodies are JSON strings, parsed the same way as on Android.
              expect(typeof message).toBe("string");
              posted.push(JSON.parse(message as string));
            },
          },
        },
      },
    };
    const url = new URL("/notes", origin);
    const sandbox = {
      window,
      location: { href: url.href, origin: url.origin, pathname: url.pathname, search: "" },
      document: {
        title: "Notes",
        addEventListener() {},
        querySelector: (selector: string) =>
          client !== null && selector.includes("farm-mobile-client-")
            ? { getAttribute: (name: string) => (name === "src" ? client : null) }
            : null,
        documentElement: {
          attributes: {} as Record<string, string>,
          setAttribute(name: string, value: string) {
            this.attributes[name] = value;
          },
        },
      },
      performance: { now: () => 0 },
      requestAnimationFrame: (callback: () => void) => callback(),
      URL,
      Blob,
      Uint8Array,
      atob,
      Array,
      Promise,
      Map,
      JSON,
      String,
      Object,
      Error,
      Event,
    };
    vm.runInNewContext(scoped, sandbox);
    return { bridge: window.__farmBridge, window, posted, root: sandbox.document.documentElement };
  }

  it("reports the mobile client a document loaded, for page shells", async () => {
    const { window, posted } = await loadBridge(undefined, "/farm-mobile-client-h1a2b3c4d.js");
    window.__FARM_SPA_ROUTER__ = { navigate: async () => {} };
    expect(posted).toContainEqual(
      expect.objectContaining({ type: "router-ready", client: "/farm-mobile-client-h1a2b3c4d.js" }),
    );
  });

  it("is the shared bridge with the iOS name and message port", async () => {
    const files = await generated(context());
    const script = files["App/farm-bridge.js"];
    expect(script).not.toMatch(/__FARM_SHELL_OS__|__FARM_NATIVE_PORT__/);
    expect(script).toContain("window.webkit.messageHandlers.farmNative");
    const android = (await import("../android/templates")).createAndroidProject;
    const androidScript = (await android({ ...context(), os: "android" })).find(
      (file) => file.path === "app/src/main/assets/farm-bridge.js",
    )!.contents as string;
    // One source: the two scripts differ only in the OS name and the port.
    const normalize = (value: string) =>
      value
        .replaceAll('"ios"', '"<os>"')
        .replaceAll('"android"', '"<os>"')
        .replace(
          "window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.farmNative",
          "<port>",
        )
        .replace("window.FarmNative", "<port>");
    expect(normalize(script)).toBe(normalize(androidScript));
  });

  it("shares farm-files with web screens by reference, scoped to the page", async () => {
    const files = await generated(context());
    const bridge = files["App/FarmBridge.swift"];
    // Arguments go to the module with references resolved; answers come back with them shared.
    expect(bridge).toContain('let args = try files.resolve(message["args"])');
    expect(bridge).toContain("let shared = try files.share(value)");
    expect(bridge).toContain("_resolve(\\(id), \\(ok), \\(payload), \\(document), \\(bytes))");
    // A closed page's files are deleted, and an earlier run's at launch.
    expect(bridge.slice(bridge.indexOf("func detach()"))).toMatch(
      /^func detach\(\) \{\n\s+files\.close\(\)/,
    );
    expect(files["App/SceneDelegate.swift"]).toContain("FarmFiles.clearStale()");
    const store = files["App/FarmFiles.swift"];
    expect(store).toContain('.appendingPathComponent("farm-files", isDirectory: true)');
    expect(store).toContain("guard file.path.hasPrefix(root)");
    expect(store).toContain('code: "invalid_args"');
  });

  it("turns files an answer carries into blob: URLs, and sends them back as references", async () => {
    const { bridge, posted } = await loadBridge();
    const created: Blob[] = [];
    const createObjectURL = URL.createObjectURL;
    URL.createObjectURL = (blob: Blob) => {
      created.push(blob);
      return `blob:http://localhost:3000/${created.length}`;
    };
    try {
      const reference = "/__farm/files/AAAAAAAAAAAAAAAAAAAAAA";
      const picked = bridge.call("Device", "pickPhoto", []);
      const call = posted.at(-1)!;
      // What FarmBridge.swift evaluates: the value with references, the document, then the bytes.
      bridge._resolve(call.id, true, { uri: reference, size: 3 }, call.doc, {
        [reference]: { type: "image/png", data: Buffer.from([1, 2, 3]).toString("base64") },
      });
      const value = await picked;
      expect(value).toEqual({ uri: "blob:http://localhost:3000/1", size: 3 });
      expect(created[0]!.type).toBe("image/png");
      expect([...new Uint8Array(await created[0]!.arrayBuffer())]).toEqual([1, 2, 3]);

      // The page passes the blob: URL back; the module gets the reference, which native resolves.
      void bridge.call("Device", "upload", [value.uri, { nested: [value.uri] }, "other"]);
      expect(posted.at(-1)!.args).toEqual([reference, { nested: [reference] }, "other"]);

      // An answer meant for another document settles nothing here.
      const other = bridge.call("Device", "model", []);
      let settled = false;
      void other.then(() => (settled = true));
      bridge._resolve(posted.at(-1)!.id, true, "Pixel", "another-document");
      await Promise.resolve();
      expect(settled).toBe(false);
    } finally {
      URL.createObjectURL = createObjectURL;
    }
  });

  it("fires farm:screenshow on window when native says the screen shows it again", async () => {
    const { bridge, window, posted } = await loadBridge();
    const fired: Event[] = [];
    window.dispatchEvent = (event: Event) => {
      fired.push(event);
      return true;
    };
    // Nothing fires on its own: only native's call does, and it posts nothing back.
    expect(fired).toEqual([]);
    const before = posted.length;
    bridge._screenShow();
    expect(fired.map((event) => event.type)).toEqual(["farm:screenshow"]);
    expect(fired[0]).toBeInstanceOf(Event);
    expect(posted).toHaveLength(before);
  });

  it("marks the page as running in the iOS shell", async () => {
    const { root, bridge } = await loadBridge();
    expect(root.attributes["data-farm-shell"]).toBe("ios");
    expect(bridge.platform).toBe("ios");
  });

  it("does nothing on another origin", async () => {
    const { root, window, posted } = await loadBridge("https://evil.example");
    expect(root.attributes["data-farm-shell"]).toBeUndefined();
    expect(window.__farmBridge).toBeUndefined();
    window.__FARM_SPA_ROUTER__ = { navigate() {} };
    expect(posted).toEqual([]);
  });

  it("takes in-app navigations as visits, except the ones it renders itself", async () => {
    const { bridge, window, posted } = await loadBridge();
    const navigations: string[] = [];
    const delegate = (context: unknown) => bridge.offerNavigation(context) === true;
    window.__FARM_SPA_ROUTER__ = {
      async navigate(href: string, options: { replace?: boolean }) {
        if (delegate({ url: href, action: options.replace ? "replace" : "push" })) return;
        navigations.push(href);
      },
    };
    expect(posted).toContainEqual({
      type: "router-ready",
      url: "http://localhost:3000/notes",
      title: "Notes",
      client: null,
    });
    expect(delegate({ url: "http://localhost:3000/notes/1", action: "push" })).toBe(true);
    expect(posted.filter((message) => message.type === "visit")).toEqual([
      { type: "visit", url: "http://localhost:3000/notes/1", action: "advance" },
    ]);
    bridge.render("http://localhost:3000/notes/7", 3);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(navigations).toEqual(["http://localhost:3000/notes/7"]);
    expect(posted.at(-1)).toMatchObject({ type: "rendered", token: 3 });

    // Native replies resolve and reject calls by id.
    const ok = bridge.call("haptics", "impact", { style: "light" });
    const failed = bridge.call("camera", "takePhoto");
    const calls = posted.filter((message) => message.type === "call");
    // Each carries the document's id; the iOS shell answers without it.
    const doc = expect.stringMatching(/^[a-z0-9]{1,16}$/);
    expect(calls).toEqual([
      { type: "call", id: 1, plugin: "haptics", method: "impact", args: { style: "light" }, doc },
      { type: "call", id: 2, plugin: "camera", method: "takePhoto", args: {}, doc },
    ]);
    bridge._resolve(1, true, null);
    bridge._resolve(2, false, {
      code: "native_unavailable",
      message: 'No native plugin "camera".',
    });
    await expect(ok).resolves.toBeNull();
    await expect(failed).rejects.toMatchObject({ code: "native_unavailable" });
  });
});

describe("building and running", () => {
  const RUNTIMES = JSON.stringify({
    runtimes: [
      {
        identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-0",
        platform: "iOS",
        isAvailable: true,
      },
    ],
  });

  /**
   * Fake xcodebuild and xcrun on PATH that log their arguments. Without an iOS simulator runtime
   * (`runtimes` lists none), a build fails as Xcode's does.
   */
  async function fakeXcode(options: { installed: boolean; booted: string; runtimes?: string }) {
    const runtimes = options.runtimes ?? RUNTIMES;
    const runtime = (JSON.parse(runtimes) as { runtimes: Array<{ platform?: string }> }).runtimes;
    const buildable = runtime.some((entry) => entry.platform === "iOS");
    const bin = await tempDir();
    const log = path.join(bin, "calls.log");
    const write = async (name: string, body: string) => {
      await writeFile(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}`);
      await chmod(path.join(bin, name), 0o755);
    };
    await write(
      "xcodebuild",
      options.installed
        ? 'if [ "$1" = "-version" ]; then echo "Xcode 16.4"; exit 0; fi\n' +
            (buildable
              ? "mkdir -p build/Build/Products/Debug-iphonesimulator/App.app\n" +
                "echo app > build/Build/Products/Debug-iphonesimulator/App.app/App\n"
              : "echo 'xcodebuild: error: Unable to find a destination matching the provided " +
                "destination specifier: { generic:1, platform:iOS Simulator } (iOS 18.0 is not " +
                "installed. To use with Xcode, first download and install the platform)' >&2\n" +
                "exit 70\n")
        : "echo \"xcode-select: error: tool 'xcodebuild' requires Xcode\" >&2\nexit 1\n",
    );
    await write(
      "xcrun",
      options.installed
        ? `if [ "$1" = "--find" ]; then echo /usr/bin/simctl; exit 0; fi\n` +
            `if [ "$3" = "runtimes" ]; then cat <<'EOF'\n${runtimes}\nEOF\nexit 0; fi\n` +
            `if [ "$2" = "list" ]; then cat <<'EOF'\n${options.booted}\nEOF\nfi\n`
        : 'echo "xcrun: error: unable to find utility" >&2\nexit 72\n',
    );
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    return async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n");
  }

  const BOOTED = JSON.stringify({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.watchOS-11-0": [
        { udid: "WATCH", name: "Apple Watch", state: "Booted" },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-18-0": [
        { udid: "UDID-1", name: "iPhone 16", state: "Booted" },
      ],
    },
  });

  it.skipIf(process.platform !== "darwin")(
    "prints what to install and the commands when Xcode is missing",
    async () => {
      const calls = await fakeXcode({ installed: false, booted: "" });
      const root = await tempDir();
      const ctx = context({
        root,
        projectDir: path.join(root, ".farm", "output", "mobile", "ios"),
      });
      const result = await shell.run(ctx);
      expect(result.launched).toBe(false);
      expect(result.message).toContain(
        "Install Xcode with the iOS 16 or newer SDK from the App Store",
      );
      expect(result.message).toContain(
        "sudo xcode-select -s /Applications/Xcode.app/Contents/Developer",
      );
      expect(result.message).toContain("xcodebuild -downloadPlatform iOS");
      expect(result.message).toContain(
        "cd .farm/output/mobile/ios && xcodebuild -project App.xcodeproj -scheme App -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath build -quiet build",
      );
      expect(result.message).toContain(
        "xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/App.app",
      );
      expect(result.message).toContain("xcrun simctl launch booted com.example.notes");
      expect(await calls()).toEqual(["xcodebuild -version"]);

      const packaged = await shell.package({ ...ctx, distDir: path.join(root, "dist") });
      expect(packaged.files).toEqual([]);
      expect(packaged.message).toContain("Install Xcode with the iOS 16 or newer SDK");
    },
    30_000,
  );

  it.skipIf(process.platform === "darwin")("explains that iOS apps build on macOS", async () => {
    const root = await tempDir();
    const result = await shell.run(
      context({ root, projectDir: path.join(root, ".farm", "output", "mobile", "ios") }),
    );
    expect(result.launched).toBe(false);
    expect(result.message).toContain("iOS apps build only on macOS with Xcode.");
  });

  it.skipIf(process.platform !== "darwin")(
    "says to boot a simulator when none is booted, without building",
    async () => {
      const calls = await fakeXcode({ installed: true, booted: JSON.stringify({ devices: {} }) });
      const root = await tempDir();
      const result = await shell.run(
        context({ root, projectDir: path.join(root, ".farm", "output", "mobile", "ios") }),
      );
      expect(result.launched).toBe(false);
      expect(result.message).toContain("No iOS simulator is booted.");
      expect((await calls()).some((call) => call.endsWith(" build"))).toBe(false);
    },
    30_000,
  );

  it.skipIf(process.platform !== "darwin")(
    "writes only the project when Xcode has no iOS simulator runtime, and says how to get one",
    async () => {
      // Xcode 15 and newer install the simulator runtime apart from Xcode: here only a watchOS
      // runtime and an iOS one that is no longer available.
      const calls = await fakeXcode({
        installed: true,
        booted: JSON.stringify({ devices: {} }),
        runtimes: JSON.stringify({
          runtimes: [
            {
              identifier: "com.apple.CoreSimulator.SimRuntime.watchOS-11-0",
              platform: "watchOS",
              isAvailable: true,
            },
            {
              identifier: "com.apple.CoreSimulator.SimRuntime.iOS-17-0",
              isAvailable: false,
            },
          ],
        }),
      });
      expect(await hasSimulatorRuntime()).toBe(false);
      const root = await tempDir();
      const ctx = context({
        root,
        projectDir: path.join(root, ".farm", "output", "mobile", "ios"),
      });
      await mkdir(ctx.projectDir, { recursive: true });
      const packaged = await shell.package({ ...ctx, distDir: path.join(root, "dist") });
      expect(packaged.files).toEqual([]);
      expect(packaged.message).toBe(
        [
          "No iOS simulator runtime is installed, so the simulator app was not built. The Xcode " +
            "project is ready: open .farm/output/mobile/ios/App.xcodeproj in Xcode to run it on " +
            "a device.",
          "For the simulator, install a runtime and run this again:",
          "  xcodebuild -downloadPlatform iOS",
        ].join("\n"),
      );
      const result = await shell.run(ctx);
      expect(result).toEqual({ launched: false, message: packaged.message });
      expect((await calls()).some((call) => call.endsWith(" build"))).toBe(false);
    },
    30_000,
  );

  it.skipIf(process.platform !== "darwin")(
    "builds for the booted simulator, installs, and launches the bundle ID",
    async () => {
      const calls = await fakeXcode({ installed: true, booted: BOOTED });
      expect(await listBootedSimulators()).toEqual([{ udid: "UDID-1", name: "iPhone 16" }]);
      const projectDir = await tempDir();
      const result = await shell.run(context({ root: projectDir, projectDir }));
      expect(result).toEqual({ launched: true, message: `Opened Farm "Notes" & Co on iPhone 16.` });
      const app = path.join(projectDir, "build/Build/Products/Debug-iphonesimulator/App.app");
      expect(
        (await calls()).filter((call) => !call.includes("-version") && !call.includes("--find")),
      ).toEqual([
        "xcrun simctl list devices booted --json",
        "xcrun simctl list devices booted --json",
        "xcodebuild -project App.xcodeproj -scheme App -configuration Debug -destination id=UDID-1 -derivedDataPath build -quiet build",
        `xcrun simctl install UDID-1 ${app}`,
        "xcrun simctl launch UDID-1 com.example.notes",
      ]);

      const distDir = path.join(projectDir, "dist");
      const packaged = await shell.package({
        ...context({ root: projectDir, projectDir }),
        distDir,
      });
      expect(packaged.files).toEqual([path.join(distDir, "com.example.notes-simulator.app")]);
      expect(await readFile(path.join(packaged.files[0]!, "App"), "utf8")).toBe("app\n");
    },
    30_000,
  );
});
