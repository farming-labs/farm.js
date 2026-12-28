import { getFarmPrefetchHref } from "./link-prefetch-href";

const MAX_CONCURRENT = 4;

/** @internal The development router waits for scrolling to settle. Production starts immediately. */
export function createFarmViewportPrefetch(
  prefetch: (href: string) => Promise<void>,
  delay?: number,
) {
  const observed = new Map<HTMLAnchorElement, { href: string; trigger: "viewport" | "manual" }>();
  const timers = new Map<HTMLAnchorElement, ReturnType<typeof setTimeout>>();
  const waiting = new Map<string, Set<HTMLAnchorElement>>();
  const active = new Set<string>();

  function cancel(link: HTMLAnchorElement) {
    const record = observed.get(link);
    if (!record) return;
    const timer = timers.get(link);
    if (timers.delete(link)) clearTimeout(timer);
    const group = waiting.get(record.href);
    if (group?.delete(link) && !group.size) waiting.delete(record.href);
  }

  function unobserve(link: HTMLAnchorElement) {
    cancel(link);
    if (observed.delete(link)) observer.unobserve(link);
  }

  function dispatch(link: HTMLAnchorElement) {
    const record = observed.get(link);
    if (!record) return;
    const href = getFarmPrefetchHref(link, record.trigger);
    if (href !== record.href) {
      // Like an intent timer, this opportunity belongs only to the original destination.
      cancel(link);
      if (href) record.href = href;
      return;
    }
    if (active.has(href)) return unobserve(link);
    if (active.size === MAX_CONCURRENT) {
      const group = waiting.get(href);
      if (group) group.add(link);
      else waiting.set(href, new Set([link]));
      return;
    }

    unobserve(link);
    active.add(href);
    void prefetch(href).finally(() => {
      active.delete(href);
      for (const links of waiting.values()) {
        if (active.size === MAX_CONCURRENT) return;
        // Check every owner, including those after the one that starts the request.
        for (const next of links) dispatch(next);
      }
    });
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const link = entry.target as HTMLAnchorElement;
        if (!entry.isIntersecting) {
          cancel(link);
          continue;
        }
        const record = observed.get(link);
        if (!record || waiting.get(record.href)?.has(link) || timers.has(link)) continue;
        if (delay === undefined) {
          dispatch(link);
        } else {
          const timer = setTimeout(() => {
            if (timers.get(link) !== timer) return;
            timers.delete(link);
            dispatch(link);
          }, delay);
          timers.set(link, timer);
        }
      }
    },
    { rootMargin: delay === undefined ? "50px" : "200px" },
  );

  return {
    observe(link: HTMLAnchorElement) {
      unobserve(link);
      const href = link.getAttribute("href");
      if (!href) return;
      observed.set(link, {
        href,
        trigger: link.hasAttribute("data-farm-link") ? "viewport" : "manual",
      });
      observer.observe(link);
    },
    unobserve,
    disconnect() {
      observer.disconnect();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      observed.clear();
      waiting.clear();
    },
  };
}
