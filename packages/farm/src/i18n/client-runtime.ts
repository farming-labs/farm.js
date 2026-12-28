import IntlMessageFormat from "intl-messageformat";
import { compiledFarmI18nMessages as compiled, getFarmI18nClientState } from "./client-state";
export {
  _hydrateFarmI18n,
  getFarmI18nClientState,
  subscribeFarmI18n,
  localizeActiveFarmHref,
  isFarmLocaleChangeHref,
} from "./client-state";
import type {
  FarmI18nClientSnapshot,
  FarmI18nMessageArgs,
  FarmI18nMessageKey,
  FarmTranslator,
} from "./types";

// Only own catalog entries count. `snapshot.messages` is a spread object that
// inherits Object.prototype, so a bare lookup for a key like "toString" or
// "constructor" would resolve to a native method. The server side guards the
// same way (readOwnMessage), so without this the client diverges: the server
// renders the literal key while the client feeds a function to IntlMessageFormat
// and throws during hydration.
const readOwnMessage = (messages: Record<string, string>, key: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(messages, key) ? messages[key] : undefined;

const translate = (key: string, values?: Record<string, unknown>, rich = false): unknown => {
  const snapshot = requireSnapshot();
  const message = readOwnMessage(snapshot.messages, key);
  if (message === undefined) return key;
  const cacheKey = `${snapshot.locale}\u0000${key}\u0000${message}`;
  let formatter = compiled.get(cacheKey);
  if (!formatter) {
    formatter = new IntlMessageFormat(message, snapshot.locale);
    compiled.set(cacheKey, formatter);
  }
  const result = formatter.format(values as any);
  if (rich) return Array.isArray(result) && result.length === 1 ? result[0] : result;
  if (Array.isArray(result) && result.some((part) => typeof part !== "string")) {
    throw new Error(`Farm i18n message "${key}" contains rich content. Render it with t.rich().`);
  }
  return Array.isArray(result) ? result.join("") : String(result);
};

export const t: FarmTranslator = /* @__PURE__ */ (() => {
  const translator = ((key: string, values?: Record<string, unknown>) =>
    translate(key, values)) as FarmTranslator;
  translator.rich = (key: string, values?: Record<string, unknown>) => translate(key, values, true);
  translator.raw = (key: string) => readOwnMessage(requireSnapshot().messages, key) ?? key;
  translator.has = (key: string) =>
    Object.prototype.hasOwnProperty.call(requireSnapshot().messages, key);
  return translator;
})();

export function createFarmClientTranslator(): FarmTranslator {
  return (<TKey extends FarmI18nMessageKey>(key: TKey, ...args: FarmI18nMessageArgs<TKey>) =>
    t(key, ...args)) as FarmTranslator;
}

function requireSnapshot(): FarmI18nClientSnapshot {
  const snapshot = getFarmI18nClientState();
  if (!snapshot) {
    throw new Error("Farm i18n is not configured or has not been hydrated.");
  }
  return snapshot;
}
