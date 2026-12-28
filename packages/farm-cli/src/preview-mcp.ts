/**
 * `farm preview --mcp`: Instant Preview as an MCP server over stdio, so a coding agent can give
 * the app running on this machine a public URL. Agents add it once:
 *
 *   claude mcp add farm -- npx farm preview --mcp
 *
 * It has to run here, beside the dev server: the tunnel forwards public requests to localhost,
 * which a hosted MCP server can't reach. Each preview is an ordinary `previewFarm` run that
 * stays open until stop_preview, its expiry, or the end of the MCP session.
 *
 * stdout carries only protocol messages. Everything the preview code logs goes to stderr,
 * which MCP clients keep as the server's log.
 */
import { previewFarm, type PreviewFarmOptions, type PreviewReady } from "./preview";
import { createDefaultPreviewAuthRuntime, type PreviewAuthRuntime } from "./preview-auth";

/** The options of `farm preview` that apply to every preview this server opens. */
export type PreviewMcpOptions = Pick<
  PreviewFarmOptions,
  "root" | "configPath" | "host" | "gatewayUrl" | "provider" | "project" | "trustGateway"
>;

export interface PreviewMcpServerDeps {
  /** Opens one preview; `previewFarm` unless a test replaces it. */
  open?: (options: PreviewFarmOptions) => Promise<unknown>;
  /** The sign-in runtime each preview starts from. */
  authRuntime?: () => PreviewAuthRuntime;
  /** How long a second start_preview waits for a sign-in still waiting for approval. */
  signInWaitMs?: number;
  /** The CLI's version, reported in `initialize`. */
  version?: string;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface OpenPreview extends PreviewReady {
  name?: string;
  close(): void;
}

interface SignIn {
  url: string;
  code?: string;
}

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SIGN_IN_WAIT_MS = 55_000;

const TOOLS = [
  {
    name: "start_preview",
    title: "Start a preview",
    description:
      "Give the app running on this machine a public HTTPS URL with Farm.js Instant Preview. " +
      "Nothing is built or deployed: requests go through a tunnel to the local dev server, which " +
      "must already be running (for example `farm dev`). Without `port` or `url` it finds the " +
      "app on the usual ports. The first time, Farm.js Infrastructure sign-in opens in the " +
      "browser and the result says so; call start_preview again and it waits for the approval " +
      "and returns the URL. The preview stays open until stop_preview, its expiry, or the end " +
      "of this MCP session.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "integer", minimum: 1, maximum: 65535, description: "The local app's port." },
        url: {
          type: "string",
          description:
            "The local app's full URL, such as http://localhost:3000, instead of a port.",
        },
        name: {
          type: "string",
          maxLength: 48,
          description: "A readable name for the URL, such as pricing-page.",
        },
        expires: {
          type: "string",
          description:
            "How long the preview lasts, such as 30m, 2h or 1d. Infra's default when left out.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: "list_previews",
    title: "List previews",
    description: "The previews this session has open: each one's public URL, local URL and expiry.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "stop_preview",
    title: "Stop a preview",
    description:
      "Close a preview's public URL. Without `url`, closes every preview this session opened.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "The preview's public URL." } },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
] as const;

class ToolError extends Error {}

export function createPreviewMcpServer(
  options: PreviewMcpOptions = {},
  deps: PreviewMcpServerDeps = {},
) {
  const open = deps.open ?? previewFarm;
  const signInWaitMs = deps.signInWaitMs ?? SIGN_IN_WAIT_MS;
  const previews = new Map<string, OpenPreview>();
  let pending: { signIn: SignIn; ready: Promise<OpenPreview> } | undefined;

  const describe = (preview: OpenPreview) => ({
    url: preview.publicUrl,
    localUrl: preview.localUrl,
    ...(preview.expiresAt ? { expiresAt: new Date(preview.expiresAt).toISOString() } : {}),
  });

  const ready = (preview: OpenPreview) =>
    result(
      `Preview ready: ${preview.publicUrl}\n` +
        `It forwards to ${preview.localUrl}. Nothing was built or deployed.` +
        (preview.expiresAt ? `\nExpires ${new Date(preview.expiresAt).toISOString()}.` : ""),
      describe(preview),
    );

  const signInResult = ({ url, code }: SignIn, waited: boolean) =>
    result(
      (waited ? "Still waiting for sign-in. " : "Sign in to Farm.js Infrastructure first. ") +
        `Open ${url}${code ? ` and confirm the code ${code}` : ""} (a browser window opens on this machine). ` +
        "After approving, call start_preview again: it waits for the approval and returns the URL.",
      { signIn: { url, ...(code ? { code } : {}) } },
    );

  async function startPreview(args: Record<string, unknown>) {
    const port = optionalPort(args.port);
    const url = optionalString(args.url, "url", 2048);
    const name = optionalString(args.name, "name", 48);
    const expires = optionalString(args.expires, "expires", 16);

    if (pending) {
      const { signIn } = pending;
      const settled = await within(pending.ready, signInWaitMs);
      if (!settled) return signInResult(signIn, true);
      // Declined or expired: say so once; the next call starts over with a new code.
      if (!settled.ok) throw new ToolError(errorMessage(settled.error));
      if (matches(settled.value, port, url, name)) return ready(settled.value);
    }

    for (const preview of previews.values()) {
      if (matches(preview, port, url, name)) return ready(preview);
    }

    const controller = new AbortController();
    const base = (deps.authRuntime ?? createDefaultPreviewAuthRuntime)();
    let signIn: SignIn | undefined;
    let sawSignIn!: () => void;
    const signInStarted = new Promise<void>((resolve) => (sawSignIn = resolve));
    let resolveReady!: (preview: OpenPreview) => void;
    let rejectReady!: (error: unknown) => void;
    const readyPromise = new Promise<OpenPreview>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    readyPromise.catch(() => undefined);

    const authRuntime: PreviewAuthRuntime = {
      ...base,
      // The person is at the browser, approving this device; there is no terminal to type in.
      interactive: !process.env.CI,
      openBrowser: async (signInUrl) => {
        signIn = { url: signInUrl, code: userCode(signInUrl) };
        sawSignIn();
        return base.openBrowser(signInUrl);
      },
      // Approving the code in the browser is the consent. The key it makes is the one
      // `farm preview` keeps and `farm logout` removes, as when Enter answers the CLI's question.
      confirm: async () => true,
      // `expires` or Infra's default; there is no one to ask.
      promptDuration: async () => undefined,
    };

    let preview: OpenPreview | undefined;
    const run = open({
      ...options,
      ...(port !== undefined ? { port } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(expires !== undefined ? { expires } : {}),
      signal: controller.signal,
      authRuntime,
      onReady: (info) => {
        preview = { ...info, ...(name ? { name } : {}), close: () => controller.abort() };
        previews.set(info.publicUrl, preview);
        resolveReady(preview);
      },
    });
    run
      .then(
        () => rejectReady(new Error("The preview closed before its URL was ready.")),
        (error) => rejectReady(error),
      )
      .finally(() => {
        if (preview && previews.get(preview.publicUrl) === preview)
          previews.delete(preview.publicUrl);
      });

    const first = await Promise.race([
      readyPromise.then(
        (value) => ({ ready: value }),
        (error: unknown) => ({ error }),
      ),
      signInStarted.then(() => ({ signIn: true as const })),
    ]);
    if ("ready" in first) return ready(first.ready);
    if ("error" in first) throw new ToolError(errorMessage(first.error));

    const current = { signIn: signIn!, ready: readyPromise };
    pending = current;
    readyPromise
      .catch(() => undefined)
      .finally(() => {
        if (pending === current) pending = undefined;
      });
    return signInResult(signIn!, false);
  }

  function stopPreview(args: Record<string, unknown>) {
    const url = optionalString(args.url, "url", 2048);
    const targets = url
      ? [...previews.values()].filter((preview) => sameUrl(preview.publicUrl, url))
      : [...previews.values()];
    if (url && !targets.length) throw new ToolError(`No open preview has the URL ${url}.`);
    for (const preview of targets) {
      previews.delete(preview.publicUrl);
      preview.close();
    }
    return result(
      targets.length
        ? `Closed ${targets.map((preview) => preview.publicUrl).join(", ")}.`
        : "No previews were open.",
      { closed: targets.map((preview) => preview.publicUrl) },
    );
  }

  async function callTool(name: unknown, args: Record<string, unknown>) {
    try {
      if (name === "start_preview") return await startPreview(args);
      if (name === "list_previews") {
        const open = [...previews.values()].map(describe);
        return result(
          open.length
            ? open.map((preview) => `${preview.url} → ${preview.localUrl}`).join("\n")
            : "No previews are open.",
          { previews: open },
        );
      }
      if (name === "stop_preview") return stopPreview(args);
      return { isError: true, content: [{ type: "text", text: `Unknown tool: ${String(name)}` }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: errorMessage(error) }] };
    }
  }

  /** Answers one JSON-RPC message; notifications get no answer. */
  async function handle(message: JsonRpcMessage): Promise<object | undefined> {
    const { id, method } = message;
    if (id === undefined || id === null) return undefined;
    const reply = (value: object) => ({ jsonrpc: "2.0", id, result: value });
    switch (method) {
      case "initialize": {
        const requested = message.params?.protocolVersion;
        return reply({
          protocolVersion:
            typeof requested === "string" && PROTOCOL_VERSIONS.includes(requested)
              ? requested
              : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: "farm-preview",
            title: "Farm.js Instant Preview",
            version: deps.version ?? "0.0.0",
          },
          instructions:
            "Farm.js Instant Preview: start_preview gives the app running on this machine a " +
            "public HTTPS URL. Nothing is built or deployed. Start the dev server first.",
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: TOOLS });
      case "tools/call": {
        const params = message.params ?? {};
        const args = params.arguments;
        return reply(
          await callTool(
            params.name,
            args && typeof args === "object" && !Array.isArray(args)
              ? (args as Record<string, unknown>)
              : {},
          ),
        );
      }
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${String(method)}` },
        };
    }
  }

  /** Closes every preview; their `previewFarm` runs end as with Ctrl+C. */
  function close() {
    pending = undefined;
    for (const preview of previews.values()) preview.close();
    previews.clear();
  }

  return { handle, close };
}

/** Serves the MCP protocol on stdin and stdout until stdin closes. */
export async function runPreviewMcpServer(options: PreviewMcpOptions = {}, version?: string) {
  // The preview code logs to stdout, which belongs to the protocol here.
  const writeProtocol = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  const send = (message: object) => writeProtocol(`${JSON.stringify(message)}\n`);

  const server = createPreviewMcpServer(options, { version });
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message: JsonRpcMessage;
      try {
        message = JSON.parse(line);
      } catch {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        continue;
      }
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
        continue;
      }
      void server.handle(message).then(
        (response) => response && send(response),
        (error) =>
          message.id != null &&
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: errorMessage(error) },
          }),
      );
    }
  });

  await new Promise<void>((resolve) => {
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  server.close();
}

function result(text: string, structuredContent: object) {
  return { content: [{ type: "text", text }], structuredContent };
}

function matches(preview: OpenPreview, port?: number, url?: string, name?: string) {
  if (name && preview.name !== name) return false;
  if (url) return sameUrl(preview.localUrl, url);
  if (port !== undefined) return new URL(preview.localUrl).port === String(port);
  return true;
}

function sameUrl(a: string, b: string) {
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

function optionalPort(value: unknown) {
  if (value === undefined || value === null || value === "") return undefined;
  const port = typeof value === "string" ? Number(value) : value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new ToolError("port must be an integer between 1 and 65535.");
  return port;
}

function optionalString(value: unknown, field: string, max: number) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > max)
    throw new ToolError(`${field} must be a string of at most ${max} characters.`);
  return value;
}

function userCode(url: string) {
  try {
    return new URL(url).searchParams.get("user_code") ?? undefined;
  } catch {
    return undefined;
  }
}

async function within<T>(promise: Promise<T>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : String(error);
}
