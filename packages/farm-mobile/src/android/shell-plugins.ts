import type { MobileGeneratedFile, MobileShellContext } from "@farm.js/core/mobile";
import {
  createShellPluginFiles,
  describeShellPlugins,
  enabledShellPlugins,
  registerShellPlugins,
} from "../shared/plugins.js";
import { PLUGINS_FROM, PLUGINS_TO } from "./web-modules.js";

const SHELL_SOURCES = "app/src/main/java/dev/farmjs/mobile/shell";
const MAIN_ACTIVITY = `${SHELL_SOURCES}/MainActivity.kt`;

/**
 * The shell's own device plugins on Android: each one's Kotlin class next to the shell, and
 * `MainActivity` registering it beside any app modules for web screens. Empty when the app turns
 * none on.
 */
export async function createAndroidShellPlugins(
  context: MobileShellContext,
  files: ReadonlyMap<string, MobileGeneratedFile>,
): Promise<MobileGeneratedFile[]> {
  const plugins = enabledShellPlugins(context);
  if (plugins.length === 0) return [];
  const described = describeShellPlugins(plugins);
  const entries = plugins
    .map((name) => `${JSON.stringify(name)} to ${name}Plugin(this)`)
    .join(", ");
  return [
    ...(await createShellPluginFiles(context, "android", SHELL_SOURCES)),
    registerShellPlugins(files.get(MAIN_ACTIVITY), [
      {
        from: PLUGINS_FROM,
        to: `        // The shell's own device plugins this app turns on, reachable as native.<name>:
        // ${described}.
        val plugins = mapOf<String, FarmPlugin>(${entries})`,
      },
      {
        from: PLUGINS_TO,
        to: `        // App native modules web screens call as native.<name> (mobile.modules.<name>.web), and
        // the shell's own device plugins this app turns on: ${described}.
        val plugins = farmWebModules() + mapOf<String, FarmPlugin>(${entries})`,
      },
    ]),
  ];
}
