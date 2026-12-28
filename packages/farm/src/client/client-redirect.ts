type RouterWindow = Window & {
  __FARM_SPA_ROUTER__?: { navigate(url: string, options: { replace: true }): Promise<void> };
};

let localize: ((url: string) => string) | undefined;

/** With i18n: puts a target in the locale it names, or else the page's, as the server does. */
export function setFarmRedirectLocalizer(localizer: (url: string) => string): void {
  localize = localizer;
}

/** Opens the target of a redirect() thrown in the browser, in the page's place in the history. */
export async function followFarmRedirect(url: string): Promise<void> {
  const target = localize?.(url) ?? url;
  await (window as RouterWindow).__FARM_SPA_ROUTER__?.navigate(
    // As in a document load, the target keeps the requested fragment unless it names one.
    target.includes("#") ? target : target + window.location.hash,
    { replace: true },
  );
}
