// Only opt in public pages with the same scripts, styles and security policy.
export function enhanceLinks({ paths, render }) {
  const navigation = window.navigation;
  if (!navigation) return () => {};
  const pages = new Set(paths);
  const matches = (url) =>
    url.origin === location.origin && !url.search && !url.hash && pages.has(url.pathname);

  let disposed = false;
  function navigate(event) {
    if (!event.canIntercept || event.hashChange || event.downloadRequest !== null || event.formData)
      return;
    const link = event.sourceElement;
    const follow =
      event.navigationType === "push" &&
      link instanceof HTMLAnchorElement &&
      !link.target &&
      !link.hasAttribute("download") &&
      !link.hasAttribute("ping") &&
      !link.referrerPolicy &&
      !link.relList.contains("external") &&
      !link.relList.contains("noreferrer");
    const history = event.navigationType === "traverse" && event.destination.sameDocument;
    if (!follow && !history) return;
    const url = new URL(event.destination.url);
    if (!matches(new URL(location.href)) || !matches(url) || url.href === location.href) return;

    // The browser owns history, focus, scrolling and cancellation of superseded loads.
    const { signal } = event;
    event.intercept({
      async handler() {
        try {
          const response = await fetch(url, {
            signal,
            mode: "same-origin",
            redirect: "error",
            cache: "no-store",
            headers: { Accept: "text/html" },
          });
          const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
          if (
            response.status !== 200 ||
            type !== "text/html" ||
            response.headers.has("content-disposition")
          ) {
            throw new Error("Expected an HTML page.");
          }
          const text = await response.text();
          if (signal.aborted) return;
          if (disposed) return location.reload();
          render(new DOMParser().parseFromString(text, "text/html"), url);
        } catch (error) {
          if (signal.aborted) return;
          console.warn("Could not update this page. Loading it normally.", error);
          location.reload();
        }
      },
    });
  }

  navigation.addEventListener("navigate", navigate);
  return () => {
    disposed = true;
    navigation.removeEventListener("navigate", navigate);
  };
}
