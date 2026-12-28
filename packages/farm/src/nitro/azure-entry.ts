import { existsSync } from "node:fs";
import path from "node:path";

/** The preset for Azure Static Web Apps. */
export const AZURE_PRESET = "azure-swa";

/**
 * The function runtime a build asks Azure for. Nitro asks for Node 18 unless the app's
 * `engines.node` is exactly "20" or "22", and Farm.js needs Node 22.
 */
export const AZURE_API_RUNTIME = "node:22";

/** Nitro's `Set-Cookie` conversion for Azure, next to its Azure entry in the installed package. */
export function resolveNitroAzureUtils(nitroRuntimeEntry: string): string {
  const utils = path.join(
    path.dirname(nitroRuntimeEntry),
    "..",
    "presets",
    "azure",
    "runtime",
    "_utils.mjs",
  );
  if (!existsSync(utils)) {
    throw new Error(
      `[Farm.js] Could not find Nitro's Azure helpers at ${utils}. The Azure function entry ` +
        "uses them to send cookies; reinstall dependencies or report the installed Nitro version.",
    );
  }
  return utils.split(path.sep).join("/");
}

/**
 * Generate the Azure Static Web Apps function entry, in place of Nitro's. Nitro's makes a request
 * from a path alone (`new Request("/about")`), which Node rejects, so every request fails. It also
 * drops the request's headers, and with them cookies and the content type of a body, and hands
 * Azure a stream as the body.
 */
export function createFarmAzureEntry(options: { nitroAzureUtils: string }): string {
  return `
import "#nitro/virtual/polyfills";
import { useNitroApp } from "nitro/app";
import { getAzureParsedCookiesFromHeaders } from ${JSON.stringify(options.nitroAzureUtils)};

const nitroApp = useNitroApp();

// Static Web Apps sends pages to this function too, and names the URL the visitor asked for in a
// header. A request to /api/* arrives without it.
function resolveRequestURL(req, headers) {
  const protocol = headers.get("x-forwarded-proto") || "https";
  const host = headers.get("x-forwarded-host") || headers.get("host") || "localhost";
  const origin = \`\${protocol.split(",")[0].trim()}://\${host.split(",")[0].trim()}\`;
  const original = headers.get("x-ms-original-url");
  if (original) return new URL(original, origin);
  const url = new URL(\`/api/\${req.params?.url ?? ""}\`, origin);
  if (URL.canParse(req.url)) url.search = new URL(req.url).search;
  return url;
}

export async function handle(context, req) {
  const headers = new Headers(req.headers);
  const method = req.method || "GET";
  const response = await nitroApp.fetch(
    new Request(resolveRequestURL(req, headers), {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : (req.bufferBody ?? req.rawBody),
    }),
  );
  context.res = {
    status: response.status,
    body: response.body ? Buffer.from(await response.arrayBuffer()) : undefined,
    cookies: getAzureParsedCookiesFromHeaders(response.headers),
    headers: Object.fromEntries(
      [...response.headers].filter(([name]) => name !== "set-cookie"),
    ),
  };
}
`.trim();
}
