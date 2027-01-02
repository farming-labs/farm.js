import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:net";
import type {
  MobileBundledAssets,
  MobileNativeScreens,
  MobilePageShells,
  MobileShell,
  MobileShellContext,
} from "@farm.js/core/mobile";
import { withProductionNodeEnv } from "@farm.js/core/internal/production-node-env";
import { formatDesktopShellInstallCommand, setFarmPlatform, writeShellFiles } from "./desktop";
import { renderMobilePageShells } from "./mobile-shells";
import { ensureFarmRscPackages } from "./rsc-packages";

/** An expected failure with its own fix; the CLI prints it without a stack. */
export class FarmMobileError extends Error {
  override name = "FarmMobileError";
}

export interface FarmMobileInspectOptions {
  root?: string;
  os?: "android" | "ios";
  profile?: string;
  command?: "dev" | "build";
}

/**
 * `farm config inspect --mobile`: the `mobile` block a dev session or build would use for an OS
 * and profile, each route's screen and what decided it, and the `farm-routes.json` navigator
 * manifest it produces. Writes nothing.
 */
export async function inspectFarmMobileConfig(options: FarmMobileInspectOptions = {}) {
  const root = path.resolve(options.root || process.cwd());
  const configRuntime = await import("@farm.js/core/internal/config-runtime");
  const { resolveFarmMobileApp } = await configRuntime.loadFarmMobileRuntime();
  const { context, mobile, manifest, screens, warnings, nativeLayouts } =
    await resolveFarmMobileApp({
      root,
      os: options.os,
      profile: options.profile,
      command: options.command,
    });
  return {
    context: {
      os: context.os,
      mode: context.mode,
      command: context.command,
      profile: context.profile,
    },
    mobile,
    // What each page route shows on this OS and what decided it: page, config, file, analyzer,
    // or default.
    screens: Object.fromEntries(
      Object.entries(screens).map(([route, decision]) => [
        route,
        {
          screen: decision.screen,
          source: decision.source,
          ...(decision.file ? { file: decision.file } : {}),
          ...(decision.module ? { module: decision.module } : {}),
          ...(decision.requested ? { requested: decision.requested } : {}),
          presentation: decision.presentation,
        },
      ]),
    ),
    ...(Object.keys(nativeLayouts).length > 0 ? { nativeLayouts } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    routes: manifest,
  };
}

export type FarmMobileShellOS = "android" | "ios";

/** `--os` for `farm dev|build --mobile`; Android when omitted. */
export function resolveMobileOS(os: string | undefined): FarmMobileShellOS {
  if (os === undefined || os === "android") return "android";
  if (os === "ios") return "ios";
  throw new FarmMobileError(`--os must be android or ios, not ${JSON.stringify(os)}.`);
}

const MOBILE_SHELL_PACKAGE = "@farm.js/mobile";

function isMobileShell(value: unknown): value is MobileShell {
  const shell = value as Partial<MobileShell> | null;
  return (
    !!shell &&
    typeof shell === "object" &&
    typeof shell.os === "string" &&
    typeof shell.generate === "function" &&
    typeof shell.run === "function" &&
    typeof shell.package === "function"
  );
}

/** Import `@farm.js/mobile/<os>` from the app, or say how to install it. */
export async function loadFarmMobileShell(os: string, root: string): Promise<MobileShell> {
  const specifier = `${MOBILE_SHELL_PACKAGE}/${os}`;
  let entry: string;
  try {
    entry = createRequire(path.join(root, "package.json")).resolve(specifier);
  } catch {
    throw new FarmMobileError(
      `--mobile needs ${MOBILE_SHELL_PACKAGE}, which is not installed in ${root}.\n` +
        `Install it:\n  ${formatDesktopShellInstallCommand(root, MOBILE_SHELL_PACKAGE)}`,
    );
  }
  const shell = ((await import(pathToFileURL(entry).href)) as { default?: unknown }).default;
  if (!isMobileShell(shell)) {
    throw new FarmMobileError(
      `${specifier} does not default-export a mobile shell (os, generate, run, package).`,
    );
  }
  return shell;
}

/**
 * The dev server URL the app loads. An Android emulator reaches the host's loopback as
 * `10.0.2.2`, which `farm dev` listens on by default; an iOS simulator shares the host's network,
 * so it uses `localhost`. `--host <address>` picks a LAN address for a device instead.
 */
export function formatMobileDevServer(
  host: string | boolean | undefined,
  port: number,
  os: FarmMobileShellOS = "android",
): string {
  const wildcard = new Set(["0.0.0.0", "::", "localhost", "127.0.0.1", "::1"]);
  if (typeof host === "string" && host && !wildcard.has(host)) {
    return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
  }
  return os === "ios" ? `http://localhost:${port}` : `http://10.0.2.2:${port}`;
}

const NATIVE_PACKAGE = "@farm.js/native";

interface NativeScreensOptions {
  root: string;
  srcDir?: string;
  outDir: string;
  screens: FarmMobileNativeScreen[];
  basePath: string;
  locales?: string[];
  /** Metro's platform: `.ios.tsx` and `.android.tsx` files and React Native's own platform code. */
  platform?: FarmMobileShellOS;
}

interface ReactNativeInfo {
  version: string;
  hermesVersion: string;
}

/** What the CLI uses of `@farm.js/native/build`, which is loaded from the app at run time. */
interface NativeBuildModule {
  buildFarmNativeScreens(options: NativeScreensOptions): Promise<{
    reactNative: ReactNativeInfo;
    bundle: string;
    /** Metro's output for the images the screens import; older builds do not report it. */
    assets?: string;
    jsBytes: number;
    bytecodeBytes: number;
    bundleMs: number;
    hermesMs: number;
  }>;
  startFarmNativeDevServer(options: NativeScreensOptions & { port?: number }): Promise<{
    reactNative: ReactNativeInfo;
    port: number;
    mainModule: string;
    close(): Promise<void>;
  }>;
}

/** Import `@farm.js/native/build` from the app, or say how to install it. */
export async function loadFarmNativeBuild(root: string): Promise<NativeBuildModule> {
  let entry: string;
  try {
    entry = createRequire(path.join(root, "package.json")).resolve(`${NATIVE_PACKAGE}/build`);
  } catch {
    throw new FarmMobileError(
      `page.native.tsx screens need ${NATIVE_PACKAGE}, React Native, and its Metro config, ` +
        `which are not installed in ${root}.\nInstall them:\n  ` +
        formatDesktopShellInstallCommand(
          root,
          `${NATIVE_PACKAGE} react-native@^0.88 @react-native/metro-config@^0.88`,
        ),
    );
  }
  return (await import(pathToFileURL(entry).href)) as NativeBuildModule;
}

export interface FarmMobileNativeScreen {
  module: string;
  route: string;
  /** Absolute screen file. */
  file: string;
}

/**
 * The routes that render as React Native screens on this OS. Empty for apps without any; those
 * load nothing of React Native and generate the same project as before.
 */
export function listFarmMobileNativeScreens(
  app: {
    config: { root: string };
    screens: Record<string, { screen: string; module?: string; file?: string }>;
  },
  // The decisions are already per OS (`mobile.native.routes[...].ios` and `page.ios.tsx`).
  _os: FarmMobileShellOS = "android",
): FarmMobileNativeScreen[] {
  return Object.entries(app.screens)
    .filter(([, decision]) => decision.screen === "native" && decision.module && decision.file)
    .map(([route, decision]) => ({
      module: decision.module!,
      route,
      file: path.resolve(app.config.root, decision.file!),
    }));
}

function nativeLocales(config: { i18n?: unknown }): string[] | undefined {
  const i18n = config.i18n as
    | { enabled?: boolean; locales?: string[]; routing?: string }
    | undefined;
  return i18n && typeof i18n === "object" && i18n.enabled && i18n.routing !== "none"
    ? i18n.locales
    : undefined;
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer()
      .once("error", () => resolve(false))
      .once("listening", () => probe.close(() => resolve(true)))
      .listen(port);
  });
}

/** React Native's default Metro port, or the next free one. */
async function findMetroPort(start = 8081): Promise<number> {
  for (let port = start; port < start + 20; port++) if (await isPortFree(port)) return port;
  throw new FarmMobileError(`No free port for Metro between ${start} and ${start + 19}.`);
}

type ConfigRuntime = typeof import("@farm.js/core/internal/config-runtime");
type MobileRuntime = Awaited<ReturnType<ConfigRuntime["loadFarmMobileRuntime"]>>;
type MobileApp = Awaited<ReturnType<MobileRuntime["resolveFarmMobileApp"]>>;

function createMobileShellContext(
  app: MobileApp,
  command: "dev" | "build",
  runtime: MobileRuntime,
  native?: MobileNativeScreens,
  assets?: MobileBundledAssets,
  shells?: MobilePageShells,
): MobileShellContext {
  const { config } = app;
  return {
    root: config.root,
    os: app.context.os,
    command,
    mobile: app.mobile,
    basePath: config.basePath === "/" ? "" : config.basePath,
    ...(config.auth?.enabled ? { authBasePath: config.auth.basePath } : {}),
    manifest: app.manifest,
    projectDir: path.resolve(
      config.root,
      runtime.getFarmMobileOutputDirs(config.distDir)[app.context.os],
    ),
    ...(native ? { native } : {}),
    ...(assets ? { assets } : {}),
    ...(shells ? { shells } : {}),
    ...(app.appModules ? { appModules: app.appModules } : {}),
  };
}

async function writeMobileProject(
  shell: MobileShell,
  app: MobileApp,
  command: "dev" | "build",
  runtime: MobileRuntime,
  native?: MobileNativeScreens,
  assets?: MobileBundledAssets,
  shells?: MobilePageShells,
): Promise<MobileShellContext> {
  const context = createMobileShellContext(app, command, runtime, native, assets, shells);
  await writeShellFiles(
    context.projectDir,
    await shell.generate(context),
    (message) => new FarmMobileError(message),
  );
  return context;
}

function shownPath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

export interface FarmMobileDevOptions {
  root?: string;
  port?: number;
  host?: string | boolean;
  profile?: string;
  /** `"android"` (default) or `"ios"`. */
  os?: string;
}

/**
 * `farm dev --mobile`: the dev server with a `--mobile` client, farm-routes.json pointed at it,
 * and the generated native project for `--os`, installed and opened when a device, emulator, or
 * booted simulator is there. The dev server keeps running after the app opens.
 */
export async function devFarmMobile(options: FarmMobileDevOptions = {}) {
  const root = path.resolve(options.root || process.cwd());
  const os = resolveMobileOS(options.os);
  setFarmPlatform("mobile");
  const runtime = await import("@farm.js/core/internal/config-runtime");
  const mobileRuntime = await runtime.loadFarmMobileRuntime();
  const cache = new Map();
  const appOptions = {
    root,
    command: "dev" as const,
    profile: options.profile,
    os,
    cache,
  };
  // Check the block before the server starts, so a config error is not buried under its banner.
  const preflight = await mobileRuntime.resolveFarmMobileApp({
    ...appOptions,
    server: formatMobileDevServer(options.host, options.port ?? 3000, os),
  });
  const shell = await loadFarmMobileShell(os, root);
  // Only an app with React Native screens loads React Native's tooling, and before the server.
  let nativeBuild =
    listFarmMobileNativeScreens(preflight, os).length > 0
      ? await loadFarmNativeBuild(root)
      : undefined;

  const { keepRunningAfterUncaughtErrors, startDevServer } = await import("./dev");
  type DevServer = Awaited<ReturnType<typeof startDevServer>>;
  let metro: { close(): Promise<void> } | undefined;
  // What the running Metro serves, without its port. Metro starts again only when this changes.
  let metroOptions = "null";
  let native: MobileNativeScreens | undefined;
  let appServer: string | undefined;
  // The project the open app was built from.
  let context: MobileShellContext | undefined;
  let stopped = false;
  // Metro stops with `farm dev`, not with a server a config edit replaces.
  const stopMetroWith = (target: DevServer) => {
    const close = target.close.bind(target);
    target.close = async () => {
      if (!(target as { __farmRestarting?: boolean }).__farmRestarting) {
        stopped = true;
        await metro?.close();
      }
      return close();
    };
  };

  const nativeScreensOptions = (app: MobileApp): NativeScreensOptions | undefined => {
    const screens = listFarmMobileNativeScreens(app, os);
    if (screens.length === 0) return undefined;
    return {
      root,
      srcDir: app.config.srcDir,
      outDir: path.resolve(
        root,
        mobileRuntime.getFarmMobileOutputDirs(app.config.distDir).root,
        "native",
      ),
      screens,
      basePath: app.config.basePath === "/" ? "" : app.config.basePath,
      locales: nativeLocales(app.config),
      platform: os,
    };
  };
  // Metro for the app's native screens; a running one stops first, and none starts without them.
  const startMetro = async (app: MobileApp) => {
    const previous = metro;
    metro = undefined;
    native = undefined;
    metroOptions = "null";
    await previous?.close();
    const screensOptions = nativeScreensOptions(app);
    if (!screensOptions) return;
    nativeBuild ??= await loadFarmNativeBuild(root);
    const metroServer = await nativeBuild.startFarmNativeDevServer({
      ...screensOptions,
      port: await findMetroPort(),
    });
    if (stopped) {
      await metroServer.close();
      return;
    }
    metro = metroServer;
    metroOptions = JSON.stringify(screensOptions);
    native = {
      engine: "react-native",
      reactNativeVersion: metroServer.reactNative.version,
      hermesVersion: metroServer.reactNative.hermesVersion,
      modules: screensOptions.screens.map((screen) => screen.module),
      devServer: { port: metroServer.port, mainModule: metroServer.mainModule },
    };
    const count = screensOptions.screens.length;
    runtime.logger.info(
      `React Native ${metroServer.reactNative.version}: ${count} native screen` +
        `${count === 1 ? "" : "s"} from Metro on port ${metroServer.port}`,
    );
  };
  // Writes the project, then installs and opens the app when a device is there.
  const openApp = async (app: MobileApp) => {
    const next = await writeMobileProject(shell, app, "dev", mobileRuntime, native);
    runtime.logger.info(
      `Mobile app (${shell.os}) on ${app.manifest.server}; project in ${shownPath(root, next.projectDir)}`,
    );
    const result = await shell.run(next);
    runtime.logger.info(result.message);
    context = next;
  };

  // An edit that changes what the app is built from (the `mobile` block, the routes it maps, the
  // base path, the dev server's address) writes the project again and reinstalls and reopens the
  // app. Other edits leave the app as it is. One update runs at a time, after the first install.
  let updating: Promise<void> = Promise.resolve();
  const updateApp = () =>
    (updating = updating.then(async () => {
      if (stopped || !context || !appServer) return;
      try {
        const appOptionsWithServer = { ...appOptions, server: appServer };
        const next = await mobileRuntime.resolveFarmMobileApp(appOptionsWithServer);
        const sameMetro = JSON.stringify(nativeScreensOptions(next) ?? null) === metroOptions;
        if (
          sameMetro &&
          JSON.stringify(createMobileShellContext(next, "dev", mobileRuntime, native)) ===
            JSON.stringify(context)
        ) {
          return;
        }
        runtime.logger.info("The mobile app changed. Writing its project again...");
        const app = await mobileRuntime.generateFarmMobileRoutes(appOptionsWithServer);
        for (const warning of app.warnings) runtime.logger.warn(warning);
        if (JSON.stringify(nativeScreensOptions(app) ?? null) !== metroOptions) {
          await startMetro(app);
        }
        if (!stopped) await openApp(app);
      } catch (error) {
        runtime.logger.error(
          `The mobile app was not updated: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }));

  const devServerStarted = keepRunningAfterUncaughtErrors();
  // A config edit starts a new server on the same port, unless it edits `vite.server.port`.
  let server: DevServer = await startDevServer({ root }, options.port, options.host, {
    onRestart(next) {
      server = next;
      stopMetroWith(next);
      // An edited `vite.server.port` moves the server, and the app follows it.
      const address = next.httpServer?.address();
      if (address && typeof address === "object") {
        appServer = formatMobileDevServer(options.host, address.port, os);
      }
      void updateApp();
    },
  });
  devServerStarted();
  stopMetroWith(server);
  try {
    const address = server.httpServer?.address();
    if (!address || typeof address !== "object") {
      throw new FarmMobileError("The dev server did not report its port.");
    }
    appServer = formatMobileDevServer(options.host, address.port, os);
    const opening = (async () => {
      const app = await mobileRuntime.generateFarmMobileRoutes({
        ...appOptions,
        server: appServer,
      });
      for (const warning of app.warnings) runtime.logger.warn(warning);
      await startMetro(app);
      await openApp(app);
    })();
    // An edit made while the app first installs applies after it.
    updating = opening.catch(() => {});
    await opening;
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}

export interface FarmMobileBuildOptions {
  root?: string;
  profile?: string;
  /** `"android"` (default) or `"ios"`. */
  os?: string;
  /** Android: also build the debug app from the generated project (`./gradlew assembleDebug`). */
  apk?: boolean;
}

/**
 * `farm build --mobile`: the production build a web deployment of the app makes, which includes
 * the mobile client, written apart from the web output; farm-routes.json with `mobile.server`; and
 * the generated native project for `--os` with the mobile client's files bundled. On iOS it also
 * builds the simulator app when Xcode and an iOS simulator runtime are installed, and says what to
 * install when they are not.
 */
export async function buildFarmMobile(options: FarmMobileBuildOptions = {}): Promise<string[]> {
  const root = path.resolve(options.root || process.cwd());
  const os = resolveMobileOS(options.os);
  if (options.apk && os !== "android") {
    throw new FarmMobileError("--apk builds the Android app; it is not available with --os ios.");
  }
  return withProductionNodeEnv(async () => {
    // The same build as the web deployment's, so the mobile client's content-hashed names match
    // the ones its documents reference. That build adds the mobile client itself.
    setFarmPlatform("web");
    const runtime = await import("@farm.js/core/internal/config-runtime");
    const productionVite = await runtime.loadFarmProductionVite();
    const userConfig = await runtime.loadConfig(
      root,
      undefined,
      "production",
      productionVite.loadEnv,
    );
    const mobileRuntime = await runtime.loadFarmMobileRuntime();
    const appOptions = {
      root,
      command: "build" as const,
      profile: options.profile,
      os,
      userConfig,
      cache: new Map(),
    };
    // Fails on a missing or invalid block (such as an http server) before anything builds.
    const preflight = await mobileRuntime.resolveFarmMobileApp(appOptions);
    const shell = await loadFarmMobileShell(os, root);
    // Only an app with React Native screens loads React Native's tooling, and before building.
    let nativeBuild =
      listFarmMobileNativeScreens(preflight, os).length > 0
        ? await loadFarmNativeBuild(root)
        : undefined;

    const config = await runtime.resolveConfig(
      { ...userConfig, root: userConfig?.root ?? root },
      "production",
    );
    const dirs = mobileRuntime.getFarmMobileOutputDirs(config.distDir);
    // The build goes next to the native project, never over the web output.
    config.preset = "node-server";
    config.deploy = runtime.resolveDeployConfig(userConfig ?? {}, {
      preset: "node-server",
      outputDir: dirs.www,
      env: {},
    });
    const { build, buildFarmRsc, farmAppUsesRscPipeline, resolveFarmRscCheckConfig } =
      await import("@farm.js/core/internal/build-runtime");
    // serverComponents: the RSC pipeline makes the deployment's build, as in
    // `farm build`, and adds its own mobile entry.
    await ensureFarmRscPackages(userConfig, root);
    if (
      farmAppUsesRscPipeline(await resolveFarmRscCheckConfig(userConfig, root, "production"), root)
    ) {
      // The RSC server has no page shell mode, so these apps bundle no shells yet.
      if (preflight.mobile.shells)
        runtime.logger.warn("mobile.shells: apps with serverComponents get no page shells yet.");
      await buildFarmRsc(userConfig ?? {}, { root, preset: "node-server", outputDir: dirs.www });
    } else {
      // mobile.shells: this build's server, and only it, renders page shells for a random token.
      if (preflight.mobile.shells)
        config.mobileShells = { token: randomBytes(32).toString("base64url") };
      await build(config, { preset: "node-server", root, productionVite });
    }
    const assets = await readBundledAssets(root, config.distDir, mobileRuntime);
    if (assets) {
      // WKWebView cannot answer https requests from the app, so iOS loads the files from the
      // server, where WebKit's cache keeps them (RFC 0004, decisions).
      runtime.logger.info(
        os === "android"
          ? `Mobile client ${assets.entry}: ${assets.files.length} files bundled into the app`
          : `Mobile client ${assets.entry}: loaded from the server (iOS does not bundle it yet)`,
      );
    } else {
      runtime.logger.warn(
        "This build has no mobile client, so the app loads its client from the server and " +
          "navigations stay in the page.",
      );
    }

    let shells: MobilePageShells | undefined;
    if (config.mobileShells && !assets) {
      runtime.logger.warn(
        "mobile.shells: this build has no mobile client, so the app bundles no page shells.",
      );
    } else if (config.mobileShells && assets) {
      const basePath = config.basePath === "/" ? "" : config.basePath;
      const rendered = await renderMobilePageShells({
        root,
        os,
        runtime: mobileRuntime,
        outputDir: path.resolve(root, dirs.www),
        clientDir: assets.dir,
        token: config.mobileShells.token,
        basePath,
        routes: preflight.manifest.rules.flatMap((rule) => (rule.route ? [rule.route] : [])),
        client: assets.entry,
        files: assets.files,
      });
      const count = Object.keys(rendered.shells.routes).length;
      // Most routes have no loading file; name only the ones that have one and still get no shell.
      for (const { route, reason } of rendered.skipped) {
        if (reason !== "it has no loading file") {
          runtime.logger.info(`Page shell ${route}: none, ${reason}`);
        }
      }
      if (count > 0) {
        shells = rendered.shells;
        const files = Object.keys(shells.files).length;
        runtime.logger.info(
          `Page shells: ${count} route${count === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}` +
            (rendered.skipped.length > 0 ? ` (${rendered.skipped.length} without one)` : ""),
        );
      } else {
        runtime.logger.warn(
          "mobile.shells: no route has a page shell. A route gets one from its loading.tsx " +
            "when that file and every layout around the page sit in folders without [params].",
        );
      }
    }

    // The analyzer runs unless mobile.native.auto is "off"; it only reports.
    const app = await mobileRuntime.generateFarmMobileRoutes({
      ...appOptions,
      config,
      analyze: true,
      ...(shells ? { shells: { client: shells.client, routes: shells.routes } } : {}),
    });
    if (app.table) console.log(app.table);
    // Unused native files and config ports nothing builds yet: the same as config inspect.
    for (const warning of app.warnings) runtime.logger.warn(warning);
    let native: MobileNativeScreens | undefined;
    const screens = listFarmMobileNativeScreens(app, os);
    if (screens.length > 0) {
      nativeBuild ??= await loadFarmNativeBuild(root);
      const built = await nativeBuild.buildFarmNativeScreens({
        root,
        srcDir: config.srcDir,
        outDir: path.resolve(root, dirs.root, "native"),
        screens,
        basePath: config.basePath === "/" ? "" : config.basePath,
        locales: nativeLocales(config),
        platform: os,
      });
      native = {
        engine: "react-native",
        reactNativeVersion: built.reactNative.version,
        hermesVersion: built.reactNative.hermesVersion,
        modules: screens.map((screen) => screen.module),
        bundle: built.bundle,
        ...(built.assets ? { assetsDir: built.assets } : {}),
      };
      const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
      runtime.logger.info(
        `React Native ${built.reactNative.version}: ${screens.length} native screen` +
          `${screens.length === 1 ? "" : "s"}, ${kb(built.jsBytes)} JS, ${kb(built.bytecodeBytes)} ` +
          `Hermes bytecode (Metro ${Math.round(built.bundleMs)} ms, hermesc ` +
          `${Math.round(built.hermesMs)} ms)`,
      );
    }
    const context = await writeMobileProject(
      shell,
      app,
      "build",
      mobileRuntime,
      native,
      assets,
      shells,
    );
    runtime.logger.info(`📱 ${shownPath(root, context.projectDir)} (${shell.os} project)`);
    if (os === "android" && !options.apk) {
      runtime.logger.info("Run farm build --mobile --apk to build the debug app.");
      return [context.projectDir];
    }
    const { files, message } = await shell.package({
      ...context,
      distDir: path.resolve(root, dirs.dist),
    });
    for (const file of files) runtime.logger.info(`📦 ${shownPath(root, file)}`);
    if (message) runtime.logger.info(message);
    return files.length > 0 ? files : [context.projectDir];
  });
}

/** The finished build's mobile client, as the shell bundles it; undefined when it has none. */
async function readBundledAssets(
  root: string,
  distDir: string,
  runtime: MobileRuntime,
): Promise<MobileBundledAssets | undefined> {
  const buildDir = path.resolve(root, distDir);
  const manifest = await runtime.readFarmMobileClientManifest(buildDir);
  if (!manifest) return undefined;
  return {
    // The RSC pipeline names the client output it built from; core builds into `client/`.
    dir: path.resolve(root, manifest.clientDir ?? runtime.getFarmMobileOutputDirs(distDir).client),
    files: manifest.files,
    entry: manifest.entry,
  };
}

/**
 * `farm config inspect --mobile --report`: run the build-time analyzer, write
 * `farm-routes.json` and `native-report.json`, and return the report table. Runs even when
 * `mobile.native.auto` is `"off"`, since it was asked for.
 */
export async function reportFarmMobileNative(options: FarmMobileInspectOptions = {}) {
  const root = path.resolve(options.root || process.cwd());
  const configRuntime = await import("@farm.js/core/internal/config-runtime");
  const { generateFarmMobileRoutes } = await configRuntime.loadFarmMobileRuntime();
  const { table, warnings, reportFile } = await generateFarmMobileRoutes({
    root,
    os: options.os,
    profile: options.profile,
    command: options.command,
    analyze: "always",
  });
  return { table: table ?? "", warnings, reportFile };
}
