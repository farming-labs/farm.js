"use client";

import { useMemo, useSyncExternalStore } from "react";
import { setLocale } from "./client-neutral";
import {
  createFarmClientTranslator,
  getFarmI18nClientState,
  subscribeFarmI18n,
} from "./client-runtime";
import type { FarmI18nClientSnapshot, FarmI18nLocale, FarmTranslator } from "./types";

export interface FarmLocaleState {
  locale: FarmI18nLocale;
  locales: readonly FarmI18nLocale[];
  direction: "ltr" | "rtl";
  setLocale(locale: FarmI18nLocale): void;
}

export function useLocale(): FarmLocaleState {
  const snapshot = useFarmI18nSnapshot();
  return useMemo(
    () => ({
      locale: snapshot.locale as FarmI18nLocale,
      locales: snapshot.locales as readonly FarmI18nLocale[],
      direction: snapshot.direction,
      setLocale,
    }),
    [snapshot],
  );
}

export function useTranslations(): FarmTranslator {
  useFarmI18nSnapshot();
  return createFarmClientTranslator();
}

function useFarmI18nSnapshot(): FarmI18nClientSnapshot {
  const snapshot = useSyncExternalStore(
    subscribeFarmI18n,
    getFarmI18nClientState,
    getFarmI18nClientState,
  );
  if (!snapshot) {
    throw new Error("Farm i18n is not configured or has not been hydrated.");
  }
  return snapshot;
}

export {
  _setFarmI18nClientSnapshot,
  createTranslator,
  format,
  getLocale,
  getLocaleSource,
  setLocale,
  t,
} from "./client-neutral";
export type {
  FarmI18nClientSnapshot,
  FarmI18nLocale,
  FarmI18nMessageArgs,
  FarmI18nMessageKey,
} from "./types";
