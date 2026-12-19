"use client";

import type React from "react";
import { forwardRef, useEffect, useRef, useCallback, type AnchorHTMLAttributes } from "react";
import { defineHostElement } from "@farm.js/islx/react";
import { isFarmBlockedNavigationURL, resolveFarmNavigationURL } from "./navigation-url";
import { targetsCurrentContext } from "./link-navigation";
import { getFarmPrefetchHref, hasPendingFarmLinkIntent, prefetchFarmLink } from "./link-prefetch";
import type { FarmViewTransitionMode } from "./spa-router";
import { isFarmLocaleChangeHref, rememberFarmLinkLocale } from "../i18n/client-state";
import { useOptionalFarm } from "../provider";
import { resolveFarmLink, type DefaultRouteHref, type FarmLinkOptions } from "./link-attributes";

export type {
  DefaultRouteHref,
  DefaultRoutePath,
  DefaultRoutePattern,
  ExternalHref,
  FarmLinkAttributes,
  FarmLinkOptions,
  LinkDefaultRoute,
  LinkExternalUriSchemes,
  PrefetchBehavior,
  ResolvedRouteHref,
  RouteHref,
  RouteOptionalParamValue,
  RouteParams,
  RouteParamValue,
} from "./link-attributes";

export type LinkProps<
  TRoute extends string = DefaultRouteHref,
  THref extends string = string,
> = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & FarmLinkOptions<TRoute, THref>;

function isModifierEvent(e: React.MouseEvent): boolean {
  return !!(e.metaKey || e.altKey || e.ctrlKey || e.shiftKey);
}

function getRouter(): {
  prefetch(href: string): Promise<void>;
  observeForPrefetch(el: HTMLAnchorElement): void;
  unobserveForPrefetch(el: HTMLAnchorElement): void;
  navigate(
    href: string,
    opts: { replace?: boolean; scroll?: boolean; viewTransition?: FarmViewTransitionMode },
  ): void;
} | null {
  if (typeof window !== "undefined" && (window as any).__FARM_SPA_ROUTER__) {
    return (window as any).__FARM_SPA_ROUTER__;
  }
  return null;
}

function LinkInner<TRoute extends string = DefaultRouteHref, THref extends string = string>(
  {
    href,
    params,
    query,
    hash,
    trailingSlash,
    prefetch,
    prefetchDelay: prefetchDelayOption,
    replace = false,
    scroll = true,
    viewTransition = false,
    locale,
    onClick,
    target,
    onMouseEnter,
    onMouseLeave,
    onFocus,
    onBlur,
    onTouchStart,
    ...props
  }: LinkProps<TRoute, THref>,
  ref: React.ForwardedRef<HTMLAnchorElement>,
) {
  const elementRef = useRef<HTMLAnchorElement | null>(null);
  const intentTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activePrefetch = useRef<symbol | null>(null);
  const farm = useOptionalFarm();

  const link = resolveFarmLink(
    {
      href,
      params,
      query,
      hash,
      trailingSlash,
      prefetch,
      prefetchDelay: prefetchDelayOption,
      replace,
      scroll,
      viewTransition,
      locale,
    } as FarmLinkOptions<string>,
    farm?.basePath,
  );
  const { intent, viewport, render } = link.prefetch;
  const { prefetchDelay, localizedHref } = link;
  const resolvedHref = link.href;
  const isExternal = link.external;
  const isScriptHref = link.script;

  const doPrefetch = useCallback(() => {
    if (isExternal || activePrefetch.current) return;
    const element = elementRef.current;
    if (!element || !targetsCurrentContext(element)) return;
    const router = getRouter();
    if (!router) return;
    const token = Symbol(resolvedHref);
    activePrefetch.current = token;
    const reset = () => {
      if (activePrefetch.current === token) activePrefetch.current = null;
    };
    void prefetchFarmLink(router, resolvedHref).then(reset);
  }, [resolvedHref, isExternal]);

  useEffect(() => {
    activePrefetch.current = null;
  }, [resolvedHref]);

  useEffect(() => {
    const element = elementRef.current;
    if (!element || isExternal || !viewport || !targetsCurrentContext(element)) return;

    const router = getRouter();
    if (!router) return;

    router.observeForPrefetch(element);
    return () => router.unobserveForPrefetch(element);
  }, [resolvedHref, viewport, isExternal, target, props.download]);

  useEffect(() => {
    const element = elementRef.current;
    if (!render || isExternal || !element || !targetsCurrentContext(element)) return;

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const tryRenderPrefetch = () => {
      if (cancelled || activePrefetch.current) return;

      const router = getRouter();
      if (!router) {
        timeoutId = setTimeout(tryRenderPrefetch, 30);
        return;
      }

      doPrefetch();
    };

    tryRenderPrefetch();

    return () => {
      cancelled = true;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    };
  }, [render, isExternal, resolvedHref, doPrefetch, target, props.download]);

  const cancelIntent = useCallback(() => {
    if (intentTimeoutRef.current !== null) {
      clearTimeout(intentTimeoutRef.current);
      intentTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => cancelIntent, [cancelIntent, resolvedHref, intent]);

  const scheduleIntentPrefetch = useCallback(() => {
    if (isExternal || !intent || activePrefetch.current) return;
    const element = elementRef.current;
    if (!element || hasPendingFarmLinkIntent(element) || !targetsCurrentContext(element)) return;
    cancelIntent();
    intentTimeoutRef.current = setTimeout(() => {
      intentTimeoutRef.current = null;
      if (
        elementRef.current === element &&
        getFarmPrefetchHref(element, "intent") === resolvedHref
      ) {
        doPrefetch();
      }
    }, prefetchDelay);
  }, [intent, isExternal, resolvedHref, prefetchDelay, doPrefetch, cancelIntent]);

  const handleMouseEnter = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      onMouseEnter?.(event);
      scheduleIntentPrefetch();
    },
    [onMouseEnter, scheduleIntentPrefetch],
  );

  const handleMouseLeave = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      onMouseLeave?.(event);
      cancelIntent();
    },
    [onMouseLeave, cancelIntent],
  );

  const handleTouchStart = useCallback(
    (event: React.TouchEvent<HTMLAnchorElement>) => {
      onTouchStart?.(event);
      scheduleIntentPrefetch();
    },
    [onTouchStart, scheduleIntentPrefetch],
  );

  const handleFocus = useCallback(
    (event: React.FocusEvent<HTMLAnchorElement>) => {
      onFocus?.(event);
      scheduleIntentPrefetch();
    },
    [onFocus, scheduleIntentPrefetch],
  );

  const handleBlur = useCallback(
    (event: React.FocusEvent<HTMLAnchorElement>) => {
      onBlur?.(event);
      cancelIntent();
    },
    [onBlur, cancelIntent],
  );

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (isScriptHref) {
        event.preventDefault();
        isFarmBlockedNavigationURL(resolveFarmNavigationURL(resolvedHref, window.location.href));
        return;
      }
      if (event.defaultPrevented) return;
      if (isExternal) return;
      if (!targetsCurrentContext(event.currentTarget)) return;
      if (isModifierEvent(event)) return;
      if (event.button !== 0) return;

      if (typeof window !== "undefined") {
        // The RSC document listener handles current-context links after app handlers can cancel them.
        if ((window as Window & { __FARM_RSC_HYDRATED?: boolean }).__FARM_RSC_HYDRATED) return;
        event.preventDefault();
        if (isFarmLocaleChangeHref(localizedHref)) {
          rememberFarmLinkLocale(event.currentTarget);
          window.location.assign(resolvedHref);
          return;
        }
        const router = getRouter();
        if (router) {
          router.navigate(resolvedHref, { replace, scroll, viewTransition });
        } else {
          if (replace) window.location.replace(resolvedHref);
          else window.location.href = resolvedHref;
        }
      }
    },
    [
      localizedHref,
      resolvedHref,
      replace,
      scroll,
      viewTransition,
      isExternal,
      isScriptHref,
      onClick,
    ],
  );

  const setRefs = useCallback(
    (node: HTMLAnchorElement | null) => {
      elementRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as React.MutableRefObject<HTMLAnchorElement | null>).current = node;
    },
    [ref],
  );

  return (
    <a
      ref={setRefs}
      target={target}
      onClick={handleClick}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onTouchStart={handleTouchStart}
      {...props}
      {...link.attributes}
    />
  );
}

type LinkComponentType = <TRoute extends string = DefaultRouteHref, THref extends string = string>(
  props: LinkProps<TRoute, THref> & { ref?: React.ForwardedRef<HTMLAnchorElement> },
) => React.ReactElement;

// The anchor `LinkInner` renders on the server: its props with the link's attributes, which the
// app's router reads to navigate and prefetch. A server tree holds it in place of the Link; an
// event handler among the props keeps it as server HTML there, where the handler would not run
// either.
function renderLinkAnchor({
  href,
  params,
  query,
  hash,
  trailingSlash,
  prefetch,
  prefetchDelay,
  replace,
  scroll,
  viewTransition,
  locale,
  ...props
}: Record<string, unknown>): React.ReactElement {
  const link = resolveFarmLink({
    href,
    params,
    query,
    hash,
    trailingSlash,
    prefetch,
    prefetchDelay,
    replace,
    scroll,
    viewTransition,
    locale,
  } as FarmLinkOptions<string>);
  return <a {...props} {...link.attributes} />;
}

export const Link: LinkComponentType = /* @__PURE__ */ (() => {
  const LinkWithRef = forwardRef(LinkInner);
  LinkWithRef.displayName = "Link";
  return defineHostElement(LinkWithRef, renderLinkAnchor) as unknown as LinkComponentType;
})();
