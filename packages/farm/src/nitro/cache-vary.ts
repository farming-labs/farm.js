/**
 * Nitro's cache route rules (`swr`, `cache`) store a response by URL, and refuse to store one
 * whose `Vary` names a request header the rule does not key on. Farm's own responses vary on:
 * `Accept` where a page negotiates its Markdown alternate, `X-Farm-Shell` where a mobile
 * shell's document loads a different client, and `F-Layouts` where an islands-mode navigation
 * names the layouts it keeps (that render is private, the whole page is shared). The cache keys
 * on those headers too, so it can store those responses and serve each request the variant it
 * asked for.
 *
 * The same holds for the request data a config redirect or rewrite condition reads: a cached
 * path whose rule has a header, cookie, or query condition must vary on that name, or the
 * handler sees none of it and the wrong result is cached for everyone. `varies` carries the
 * header names, `allowCookies` the cookie names, and `allowQuery` the query parameter names; a
 * `host` condition needs nothing, since the cache key already covers the request origin.
 */
export interface FarmNitroCacheVary {
  /** Request header names, for a cache rule's `varies`. */
  varies?: readonly string[];
  /** Cookie names, for a cache rule's `allowCookies`. */
  allowCookies?: readonly string[];
  /** Query parameter names, for a cache rule's `allowQuery`. */
  allowQuery?: readonly string[];
  /**
   * Let `authorization` and `proxy-authorization` reach the handler and key the cache. Nitro
   * strips both from a cached request even when `varies` names them.
   */
  allowAuthorization?: boolean;
}

export function varyFarmNitroCacheRules(
  rules: Record<string, any>,
  vary: FarmNitroCacheVary,
): Record<string, any> {
  const headerNames = vary.varies ?? [];
  const cookieNames = vary.allowCookies ?? [];
  const queryNames = vary.allowQuery ?? [];
  const allowAuthorization = vary.allowAuthorization === true;
  if (
    headerNames.length === 0 &&
    cookieNames.length === 0 &&
    queryNames.length === 0 &&
    !allowAuthorization
  ) {
    return rules;
  }
  return Object.fromEntries(
    Object.entries(rules).map(([source, rule]) => {
      const cached =
        (rule?.swr !== undefined && rule.swr !== false) ||
        (rule?.cache !== undefined && rule.cache !== false);
      if (!cached || rule.cache === false) return [source, rule];
      const cache = rule.cache && typeof rule.cache === "object" ? rule.cache : {};
      const varies = [
        ...new Set([...(Array.isArray(cache.varies) ? cache.varies : []), ...headerNames]),
      ];
      const allowCookies = [
        ...new Set([
          ...(Array.isArray(cache.allowCookies) ? cache.allowCookies : []),
          ...cookieNames,
        ]),
      ];
      const allowQuery = [
        ...new Set([...(Array.isArray(cache.allowQuery) ? cache.allowQuery : []), ...queryNames]),
      ];
      return [
        source,
        {
          ...rule,
          cache: {
            ...cache,
            ...(varies.length > 0 ? { varies } : {}),
            ...(allowCookies.length > 0 ? { allowCookies } : {}),
            ...(allowQuery.length > 0 ? { allowQuery } : {}),
            ...(allowAuthorization ? { allowAuthorization: true } : {}),
          },
        },
      ];
    }),
  );
}
