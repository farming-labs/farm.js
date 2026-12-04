/**
 * JSON-safe public config embedded in the browser bundle by the server
 * plugin. It carries only the browser DSN and scalar options — never the
 * server DSN or any other server value.
 *
 * This lives in a plain module (no `"use client"`) so the server plugin can
 * import it as a value. The client module is a `"use client"` module: when
 * the RSC server bundles the package, a value import from it becomes a
 * client reference that throws on the server.
 */
export interface SentryBrowserClientPublic {
  browserDsn?: string;
  environment?: string;
  release?: string;
  sendDefaultPii?: boolean;
}

/**
 * Build the public config the server plugin embeds in the browser bundle.
 * Undefined keys are dropped: the client-plugin build rejects `undefined`
 * values in public data, and a missing key must not clobber anything.
 */
export function resolveSentryBrowserPublicConfig(
  options: SentryBrowserClientPublic,
): SentryBrowserClientPublic {
  const config: SentryBrowserClientPublic = {
    browserDsn: options.browserDsn,
    environment: options.environment,
    release: options.release,
    sendDefaultPii: options.sendDefaultPii ?? false,
  };

  // Drop undefined so the config only carries what the application set.
  for (const key of Object.keys(config) as (keyof SentryBrowserClientPublic)[]) {
    if (config[key] === undefined) delete config[key];
  }

  return config;
}
