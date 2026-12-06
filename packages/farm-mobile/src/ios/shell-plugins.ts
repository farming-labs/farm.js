import type { MobileGeneratedFile, MobileShellContext } from "@farm.js/core/mobile";
import {
  createShellPluginFiles,
  describeShellPlugins,
  enabledShellPlugins,
  registerShellPlugins,
} from "../shared/plugins.js";
import { swiftString } from "./templates.js";
import { PLUGINS_FROM, PLUGINS_TO } from "./web-modules.js";

const SCENE_DELEGATE = "App/SceneDelegate.swift";

/**
 * The shell's own device plugins on iOS: each one's Swift class next to the shell, and
 * `SceneDelegate` registering it beside any app modules for web screens. Empty when the app turns
 * none on.
 */
export async function createIosShellPlugins(
  context: MobileShellContext,
  files: readonly MobileGeneratedFile[],
): Promise<MobileGeneratedFile[]> {
  const plugins = enabledShellPlugins(context);
  if (plugins.length === 0) return [];
  const described = describeShellPlugins(plugins);
  const entries = plugins.map((name) => `${swiftString(name)}: ${name}Plugin()`).join(", ");
  return [
    ...(await createShellPluginFiles(context, "ios", "App")),
    registerShellPlugins(
      files.find((file) => file.path === SCENE_DELEGATE),
      [
        {
          from: PLUGINS_FROM,
          to: `        // The shell's own device plugins this app turns on, reachable as native.<name>:
        // ${described}.
        let plugins: [String: FarmPlugin] = [${entries}]`,
        },
        {
          from: PLUGINS_TO,
          to: `        // App native modules web screens call as native.<name> (mobile.modules.<name>.web), and
        // the shell's own device plugins this app turns on: ${described}.
        let plugins = farmWebModules().merging([${entries}] as [String: FarmPlugin]) { module, _ in module }`,
        },
      ],
    ),
  ];
}
