import { isPlainObject, type PlatformBlockChecker } from "./platform-blocks";

/**
 * Shared by `mobile.permissions` and `desktop.permissions`: the option types an app writes, and
 * the checks and defaults both blocks use. Each permission is a sentence, or an object with that
 * sentence as `description` plus the options its platform offers.
 */

/** A permission as an object. The string form `"…"` is short for `{ description: "…" }`. */
export interface FarmPermissionOptions {
  /** The sentence the OS shows when it asks the user, such as `"Notes records voice memos."`. */
  description: string;
}

/** `mobile.permissions.location` as an object. */
export interface FarmLocationPermissionOptions extends FarmPermissionOptions {
  /**
   * Location while the app is in the background too, not only while it's open. iOS adds
   * `NSLocationAlwaysAndWhenInUseUsageDescription` (the same sentence), Android adds
   * `ACCESS_BACKGROUND_LOCATION`. Pages never need it. Defaults to `false`.
   */
  background?: boolean;
  /**
   * `"approximate"` asks for a rough area only. iOS sets `NSLocationDefaultAccuracyReduced`, so
   * the prompt grants approximate location; Android declares `ACCESS_COARSE_LOCATION` without
   * `ACCESS_FINE_LOCATION`. Defaults to `"precise"`.
   */
  precision?: "precise" | "approximate";
}

/** `mobile.permissions.photos` as an object. */
export interface FarmPhotosPermissionOptions extends FarmPermissionOptions {
  /**
   * The media the app reads from the library on Android: `"images"` declares
   * `READ_MEDIA_IMAGES` and `"video"` `READ_MEDIA_VIDEO`, each with
   * `READ_MEDIA_VISUAL_USER_SELECTED` and, up to Android 12L, `READ_EXTERNAL_STORAGE`. Leave it
   * out when pages pick photos with a file input, which needs no Android permission. Google Play
   * only allows these permissions for apps whose core feature needs the whole library. iOS
   * asks once for both.
   */
  media?: readonly ("images" | "video")[];
}

/** `mobile.permissions.contacts` as an object. */
export interface FarmContactsPermissionOptions extends FarmPermissionOptions {
  /**
   * Add and edit contacts too. Android adds `WRITE_CONTACTS`; iOS asks once for both.
   * Defaults to `false`.
   */
  write?: boolean;
}

/** `mobile.permissions.calendars` as an object. */
export interface FarmCalendarsPermissionOptions extends FarmPermissionOptions {
  /**
   * `"full"` reads and changes events: iOS 17 `NSCalendarsFullAccessUsageDescription`, Android
   * `READ_CALENDAR` and `WRITE_CALENDAR`. `"writeOnly"` only adds them: iOS 17
   * `NSCalendarsWriteOnlyAccessUsageDescription`, Android `WRITE_CALENDAR`. Both also write
   * `NSCalendarsUsageDescription` for iOS 16. Defaults to `"full"`.
   */
  access?: "full" | "writeOnly";
}

/** `mobile.permissions.bluetooth` as an object. Each option is an Android 12 permission. */
export interface FarmBluetoothPermissionOptions extends FarmPermissionOptions {
  /** Find nearby devices: `BLUETOOTH_SCAN`. Defaults to `true`. */
  scan?: boolean;
  /** Talk to paired devices: `BLUETOOTH_CONNECT`. Defaults to `true`. */
  connect?: boolean;
  /** Make this device discoverable: `BLUETOOTH_ADVERTISE`. Defaults to `false`. */
  advertise?: boolean;
  /**
   * The app never works out where the user is from scan results. `BLUETOOTH_SCAN` gets
   * `usesPermissionFlags="neverForLocation"` and `ACCESS_FINE_LOCATION`, which scanning needs,
   * stops at Android 11. Android then leaves some beacons out of scan results. Needs `scan`.
   * Defaults to `false`.
   */
  neverForLocation?: boolean;
}

/** `mobile.permissions.localNetwork` as an object. */
export interface FarmLocalNetworkPermissionOptions extends FarmPermissionOptions {
  /**
   * The Bonjour service types the app browses for, such as `["_http._tcp"]`. iOS:
   * `NSBonjourServices`; browsing for a type that isn't listed finds nothing. Android needs none.
   */
  bonjour?: readonly string[];
}

/** One option of a permission: what it accepts and its value when left out. */
export type PermissionOptionSpec =
  | { kind: "boolean"; default: boolean }
  | { kind: "choice"; values: readonly string[]; default: string }
  /** A list of distinct values from `values`. */
  | { kind: "list"; values: readonly string[]; default: readonly string[] }
  /** A list of distinct names that match `pattern`: `label`s such as `example`. */
  | {
      kind: "names";
      label: string;
      pattern: RegExp;
      example: string;
      default: readonly string[];
    };

/** The options each permission takes on a platform, keyed by permission, in the order docs list them. */
export type PermissionSpecs<Config> = {
  readonly [Name in keyof Config]-?: {
    readonly [Option in Exclude<
      keyof Exclude<Config[Name], string | undefined>,
      "description"
    >]-?: PermissionOptionSpec;
  };
};

/** A declared permission: its trimmed sentence and every option, with defaults filled in. */
export type ResolvedPermission<Options extends FarmPermissionOptions> = {
  -readonly [Key in keyof Options]-?: Exclude<Options[Key], undefined>;
};

function quoted(values: readonly string[], conjunction: "or" | "and"): string {
  const items = values.map((value) => `"${value}"`);
  return items.length < 3
    ? items.join(` ${conjunction} `)
    : `${items.slice(0, -1).join(", ")} ${conjunction} ${items[items.length - 1]}`;
}

function checkOption(
  value: unknown,
  spec: PermissionOptionSpec,
  where: string,
  fail: (message: string) => never,
): void {
  if (spec.kind === "boolean") {
    if (typeof value !== "boolean") fail(`${where} must be true or false.`);
    return;
  }
  if (spec.kind === "choice") {
    if (typeof value !== "string" || !spec.values.includes(value)) {
      fail(`${where} must be ${quoted(spec.values, "or")}, got ${JSON.stringify(value)}.`);
    }
    return;
  }
  const list =
    spec.kind === "list"
      ? `one or more of ${quoted(spec.values, "and")}, such as ${JSON.stringify(spec.values.slice(0, 1))}`
      : `one or more ${spec.label}s, such as ["${spec.example}"]`;
  const item =
    spec.kind === "list" ? quoted(spec.values, "or") : `a ${spec.label} such as "${spec.example}"`;
  if (!Array.isArray(value) || value.length === 0) {
    fail(`${where} must list ${list}. Leave it out for none.`);
  }
  const seen = new Set<unknown>();
  (value as unknown[]).forEach((entry, index) => {
    const valid =
      typeof entry === "string" &&
      (spec.kind === "list" ? spec.values.includes(entry) : spec.pattern.test(entry));
    if (!valid) fail(`${where}[${index}] must be ${item}, got ${JSON.stringify(entry)}.`);
    if (seen.has(entry)) fail(`${where} lists "${String(entry)}" twice.`);
    seen.add(entry);
  });
}

/**
 * Check a `permissions` block: known names, a non-empty sentence or an object with one as
 * `description`, and each option the platform offers. `asker` is the OS whose prompt shows the
 * sentence. `rules` checks options against each other, returning a problem or undefined.
 */
export function checkPermissions<Config>(
  input: unknown,
  specs: PermissionSpecs<Config>,
  check: PlatformBlockChecker,
  asker: string,
  rules: (name: string, entry: Record<string, unknown>) => string | undefined = () => undefined,
): void {
  const { checkKeys } = check;
  function fail(message: string): never {
    return check.fail(message);
  }
  if (input === undefined) return;
  if (!isPlainObject(input)) {
    fail('permissions must be an object, such as { microphone: "Notes records voice memos." }.');
  }
  const optionSpecs = specs as Record<string, Record<string, PermissionOptionSpec>>;
  checkKeys(input, new Set(Object.keys(optionSpecs)), "permissions.");
  const sentence = `the sentence ${asker} shows when it asks for access, such as "Notes records voice memos."`;
  for (const [name, options] of Object.entries(optionSpecs)) {
    const value = input[name];
    const where = `permissions.${name}`;
    if (value === undefined || (typeof value === "string" && value.trim())) continue;
    if (!isPlainObject(value)) {
      fail(
        `${where} must be ${sentence}, or an object such as ` +
          '{ description: "Notes records voice memos." }. Leave it out for no access.',
      );
    }
    checkKeys(value, new Set(["description", ...Object.keys(options)]), `${where}.`);
    if (typeof value.description !== "string" || !value.description.trim()) {
      fail(`${where}.description must be ${sentence}`);
    }
    for (const [option, spec] of Object.entries(options)) {
      if (value[option] !== undefined) checkOption(value[option], spec, `${where}.${option}`, fail);
    }
    const problem = rules(name, value);
    if (problem) fail(`${where}: ${problem}`);
  }
}

/**
 * The declared permissions of a checked block, in `names` order, as objects with every option
 * filled in. Undefined when none is declared.
 */
export function resolvePermissions<Config, Resolved>(
  input: Config | undefined,
  specs: PermissionSpecs<Config>,
  names: readonly (keyof Config & string)[],
): Resolved | undefined {
  const optionSpecs = specs as Record<string, Record<string, PermissionOptionSpec>>;
  const declared = (input ?? {}) as Record<string, string | Record<string, unknown> | undefined>;
  const resolved: Record<string, Record<string, unknown>> = {};
  for (const name of names) {
    const value = declared[name];
    if (value === undefined) continue;
    const entry = typeof value === "string" ? { description: value } : value;
    const permission: Record<string, unknown> = {
      description: String(entry.description).trim(),
    };
    for (const [option, spec] of Object.entries(optionSpecs[name] ?? {})) {
      const given = entry[option] ?? spec.default;
      permission[option] = Array.isArray(given) ? [...given] : given;
    }
    resolved[name] = permission;
  }
  return Object.keys(resolved).length ? (resolved as Resolved) : undefined;
}
