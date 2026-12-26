"use client";

/**
 * `@farm.js/core/i18n/client` for an app whose renderer isn't React. That entry also exports React
 * hooks, so it imports React, which such an app doesn't install. Farm resolves imports of it here
 * instead (`farmRendererNeutralEntriesPlugin`), its own browser entry's included: the same
 * functions, and hooks that say where to read the locale from.
 */
import { createFarmLocaleCookie } from "./resolver";
import { localizeFarmHref } from "./routing";
import {
  _hydrateFarmI18n,
  createFarmClientTranslator,
  getFarmI18nClientState,
  t,
} from "./client-runtime";
import type { FarmI18nClientSnapshot, FarmI18nLocale, FarmTranslator } from "./types";

interface FarmListFormatOptions {
  localeMatcher?: "lookup" | "best fit";
  type?: "conjunction" | "disjunction" | "unit";
  style?: "long" | "short" | "narrow";
}

export function getLocale(): FarmI18nLocale {
  return requireSnapshot().locale as FarmI18nLocale;
}

export function getLocaleSource(): FarmI18nClientSnapshot["source"] {
  return requireSnapshot().source;
}

export function createTranslator(): FarmTranslator {
  return createFarmClientTranslator();
}

export function setLocale(locale: FarmI18nLocale): void {
  const snapshot = requireSnapshot();
  if (!snapshot.locales.includes(locale)) {
    throw new Error(`Unsupported Farm i18n locale "${locale}".`);
  }
  if (typeof window === "undefined") return;

  document.cookie = createFarmLocaleCookie(locale, { cookie: snapshot.cookie });

  const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const nextHref = localizeFarmHref(currentHref, locale, snapshot);
  window.location.assign(nextHref);
}

export function _setFarmI18nClientSnapshot(snapshot: FarmI18nClientSnapshot): void {
  _hydrateFarmI18n(snapshot);
}

export const format = {
  number(value: number, options?: Intl.NumberFormatOptions): string {
    return new Intl.NumberFormat(requireSnapshot().locale, options).format(value);
  },
  currency(
    value: number,
    currency: string,
    options: Omit<Intl.NumberFormatOptions, "style" | "currency"> = {},
  ): string {
    return new Intl.NumberFormat(requireSnapshot().locale, {
      ...options,
      style: "currency",
      currency,
    }).format(value);
  },
  date(value: Date | number, options?: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(requireSnapshot().locale, options).format(value);
  },
  relativeTime(
    value: number,
    unit: Intl.RelativeTimeFormatUnit,
    options?: Intl.RelativeTimeFormatOptions,
  ): string {
    return new Intl.RelativeTimeFormat(requireSnapshot().locale, options).format(value, unit);
  },
  list(values: Iterable<string>, options?: FarmListFormatOptions): string {
    const ListFormat = (Intl as any).ListFormat;
    return new ListFormat(requireSnapshot().locale, options).format(Array.from(values));
  },
};

function reactHook(name: string): never {
  throw new Error(
    `[Farm] ${name}() from @farm.js/core/i18n/client is a React hook, and this app's renderer is not React. Use your renderer's bindings instead, such as useI18n() from @farm.js/solid/bindings.`,
  );
}

export function useLocale(): never {
  return reactHook("useLocale");
}

export function useTranslations(): never {
  return reactHook("useTranslations");
}

function requireSnapshot(): FarmI18nClientSnapshot {
  const snapshot = getFarmI18nClientState();
  if (!snapshot) {
    throw new Error("Farm i18n is not configured or has not been hydrated.");
  }
  return snapshot;
}

export { t };
