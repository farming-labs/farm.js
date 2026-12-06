import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type {
  FarmMobileOS,
  FarmMobilePermission,
  MobileGeneratedFile,
  MobileShellContext,
} from "@farm.js/core/mobile";

/**
 * The shell's own device plugins. Web screens call them as `native.<name>` from
 * `@farm.js/core/native`, which types them. Each one is generated only when the app declares the
 * permission that turns it on: without it, the project has none of its code, nothing registers it,
 * and `native.<name>.available()` is false, as in a browser.
 *
 * A plugin is one file per OS, `templates/<os>-plugins/<name>Plugin.{swift,kt}`. The Swift class
 * takes no arguments; the Kotlin class takes the activity.
 */
export const SHELL_PLUGINS = {
  /** Face ID, Touch ID, or fingerprint-guarded signing keys. */
  DeviceKey: { permission: "biometrics" },
} as const satisfies Record<string, { permission: FarmMobilePermission }>;

export type ShellPluginName = keyof typeof SHELL_PLUGINS;

const TEMPLATES: Record<FarmMobileOS, { dir: string; extension: string }> = {
  ios: { dir: "ios-plugins", extension: "swift" },
  android: { dir: "android-plugins", extension: "kt" },
};

/** The shell plugins `context` turns on, in the order of {@link SHELL_PLUGINS}. */
export function enabledShellPlugins(context: MobileShellContext): ShellPluginName[] {
  // A core from before `mobile.permissions` resolves none.
  const permissions = context.mobile.permissions ?? {};
  const names = (Object.keys(SHELL_PLUGINS) as ShellPluginName[]).filter(
    (name) => permissions[SHELL_PLUGINS[name].permission] !== undefined,
  );
  // An app module for web screens with a plugin's name would take its place on the bridge.
  for (const spec of context.appModules?.specs ?? []) {
    if (spec.web && (names as string[]).includes(spec.name)) {
      throw Object.assign(
        new Error(
          `mobile.modules.${spec.name}.web: ${spec.name} is the shell's own module, which ` +
            `mobile.permissions.${SHELL_PLUGINS[spec.name as ShellPluginName].permission} turns on. ` +
            "Rename the app's module, or remove web.",
        ),
        { name: "FarmMobileError" },
      );
    }
  }
  return names;
}

/** The source of each plugin `context` turns on, at `dir/<name>Plugin.<extension>`. */
export async function createShellPluginFiles(
  context: MobileShellContext,
  os: FarmMobileOS,
  dir: string,
): Promise<MobileGeneratedFile[]> {
  const { dir: templates, extension } = TEMPLATES[os];
  return Promise.all(
    enabledShellPlugins(context).map(async (name) => ({
      path: `${dir}/${name}Plugin.${extension}`,
      contents: await readFile(
        fileURLToPath(
          new URL(`../../templates/${templates}/${name}Plugin.${extension}`, import.meta.url),
        ),
        "utf8",
      ),
    })),
  );
}

/** What turns each of `plugins` on, for the comment above the line that registers them. */
export function describeShellPlugins(plugins: readonly ShellPluginName[]): string {
  return plugins
    .map((name) => `${name} (mobile.permissions.${SHELL_PLUGINS[name].permission})`)
    .join(", ");
}

/**
 * `file` with the line that registers the device plugins replaced. Each OS passes its two forms
 * (the template's, and the one with app modules for web screens) and the line for each.
 */
export function registerShellPlugins(
  file: MobileGeneratedFile | undefined,
  forms: ReadonlyArray<{ from: string; to: string }>,
): MobileGeneratedFile {
  const source = String(file?.contents ?? "");
  const form = forms.find(({ from }) => source.includes(from));
  if (!file || !form) {
    throw new Error(
      `${file?.path ?? "A shell file"} no longer contains "${forms[0]!.from.trim()}".`,
    );
  }
  return { ...file, contents: source.replace(form.from, form.to) };
}
