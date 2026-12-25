"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { HolidayHeroOptions } from "./hero";
import { holidayEnabled } from "./season";
import "./holiday.css";

const subscribe = () => () => {};

/** False on the server and while hydrating: the season is the visitor's, not the build's. */
function useHoliday(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => holidayEnabled(window.location.search, new Date()),
    () => false,
  );
}

/** Mounts a painter from its own chunk, which visitors only download in season. */
function useHolidayPainter(load: (host: HTMLElement) => Promise<() => () => void>) {
  const enabled = useHoliday();
  const host = useRef<HTMLSpanElement>(null);
  const latest = useRef(load);
  useEffect(() => {
    const parent = host.current?.parentElement;
    if (!enabled || !parent) return;
    let closed = false;
    let stop: (() => void) | undefined;
    latest.current(parent).then(
      (mount) => {
        if (!closed) stop = mount();
      },
      () => {
        // Decoration only: a chunk that fails to load leaves the ordinary page.
      },
    );
    return () => {
      closed = true;
      stop?.();
    };
  }, [enabled]);
  return enabled ? <span aria-hidden hidden ref={host} /> : null;
}

/** Placed inside the header lockup, whose mark it animates. */
export function HolidayMark() {
  return useHolidayPainter((lockup) =>
    import("./mark").then(
      ({ mountHolidayMark }) =>
        () =>
          mountHolidayMark(lockup),
    ),
  );
}

/** Placed inside a hero section, which it decorates. */
export function HolidayHero(options: HolidayHeroOptions) {
  return useHolidayPainter((section) =>
    import("./hero").then(
      ({ mountHolidayHero }) =>
        () =>
          mountHolidayHero(section, options),
    ),
  );
}
