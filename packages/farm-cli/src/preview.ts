import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { loadConfig, logger } from "@farm.js/core/internal/cli-runtime";
import type { PreviewAgentSession } from "@farm.js/tunnel";
import {
  createPreviewGatewayPlan,
  formatGatewayPlan,
  runPreviewGateway,
  type PreviewGatewayPlan,
  type PreviewGatewaySession,
} from "./preview-gateway";
import { runNativePreviewTunnel } from "./preview-native";
import { createHttpLocalUrl } from "./local-url";
import { startPreviewMarkerProxy } from "./preview-local-proxy";
import {
  authorizePreviewGatewayPlan,
  parsePreviewDuration,
  type PreviewAuthRuntime,
} from "./preview-auth";
import { resolvePreviewProject } from "./preview-project";

export interface PreviewFarmOptions {
  root?: string;
  configPath?: string;
  port?: number | string;
  host?: string;
  url?: string;
  gatewayUrl?: string;
  name?: string;
  project?: string;
  dryRun?: boolean;
  noProbe?: boolean;
  timeoutMs?: number;
  provider?: "farm" | "local";
  expires?: string | number;
  login?: boolean;
  /** Send a Farm.js Infrastructure API key to a gateway you run (`--trust-gateway`). */
  trustGateway?: boolean;
  /**
   * Called once the public URL is live. `previewFarm` itself resolves only when the preview
   * ends, so a caller that keeps working while it runs (`farm preview --mcp`) waits for this.
   */
  onReady?: (preview: PreviewReady) => void;
  /** Closes the preview, like Ctrl+C. */
  signal?: AbortSignal;
  /** Sign-in hooks: how to open the browser, ask questions, and keep the key. */
  authRuntime?: PreviewAuthRuntime;
}

export interface PreviewReady {
  publicUrl: string;
  localUrl: string;
  expiresAt?: number;
}

export interface PreviewTarget {
  localUrl: string;
  host: string;
  port: number;
  source: "url" | "port" | "config" | "detected";
}

export interface PreviewTunnelPlan {
  command: string;
  args: string[];
  shell?: boolean;
  provider?: "custom" | "cloudflared" | "localtunnel";
  target: PreviewTarget;
  requestedName: string;
  requestedHostname: string;
}

export interface PreviewFarmResult {
  target: PreviewTarget;
  plan: PreviewTunnelPlan | PreviewFarmGatewayPlan;
  publicUrl?: string;
  session?: PreviewAgentSession | PreviewFarmGatewaySession;
}

/** The managed plan exposed to callers, without its internal relay credential. */
export type PreviewFarmGatewayPlan = Omit<PreviewGatewayPlan, "relayToken">;

/** The compatibility gateway session exposed to callers, without its control credential. */
export type PreviewFarmGatewaySession = Omit<PreviewGatewaySession, "token">;

const MAX_TUNNEL_SCAN_CHARS = 64 * 1024;
const DEFAULT_PREVIEW_PORTS = [3000, 4319, 5173, 4173, 8080];
const PREVIEW_URL_PATTERN = /https:\/\/[^\s"')\]}]+/g;

export async function previewFarm(options: PreviewFarmOptions = {}): Promise<PreviewFarmResult> {
  // Loading the config reads the app's .env files the way farm dev does, so a
  // FARMJS_API_KEY kept there signs the preview in. A broken config doesn't stop it.
  await loadPreviewEnvironment(options.root, options.configPath);
  const target = await resolvePreviewTarget(options);

  logger.info("Creating public preview for the running app...");
  logger.info(`Local:  ${target.localUrl}`);

  if (shouldUseManagedGateway(options)) {
    const expiresInMs = parsePreviewDuration(options.expires);
    const plan = {
      ...createPreviewGatewayPlan(target, options),
      project: await resolvePreviewProject(options),
      ...(expiresInMs ? { expiresInMs } : {}),
    };

    if (options.dryRun) {
      logger.info(formatGatewayPlan(plan));
      logger.success("Preview gateway dry run completed.");
      return { target, plan: redactPreviewGatewayPlan(plan) };
    }

    const authorizedPlan = await authorizePreviewGatewayPlan(plan, {
      expiresInMs,
      forceLogin: options.login,
      trustGateway: options.trustGateway,
      root: options.root,
      ...(options.authRuntime ? { runtime: options.authRuntime } : {}),
    });
    logger.info(`Relay: ${authorizedPlan.relayUrl}`);
    logger.info("Opening native Farm preview tunnel...");
    try {
      const session = await runNativePreviewTunnel(authorizedPlan, {
        signal: options.signal,
        onReady: (ready) =>
          options.onReady?.({
            publicUrl: ready.publicUrl,
            localUrl: target.localUrl,
            ...(authorizedPlan.expiresAt ? { expiresAt: authorizedPlan.expiresAt } : {}),
          }),
      });
      return {
        target,
        plan: redactPreviewGatewayPlan(authorizedPlan),
        publicUrl: session.publicUrl,
        session,
      };
    } catch (error) {
      logger.warn(
        `Native preview relay unavailable; using compatibility gateway polling.${formatPreviewError(error)}`,
      );
      const session = await runPreviewGateway(authorizedPlan, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        onReady: (ready) => options.onReady?.({ ...ready, localUrl: target.localUrl }),
      });
      return {
        target,
        plan: redactPreviewGatewayPlan(authorizedPlan),
        publicUrl: session.publicUrl,
        session: redactPreviewGatewaySession(session),
      };
    }
  }

  if (options.dryRun) {
    const plan = createPreviewTunnelPlan(target, options);
    logger.info(`Command: ${formatCommand(plan)}`);
    logger.info("The tunnel will reach the app through a local proxy that marks preview requests.");
    logger.success("Preview tunnel dry run completed.");
    return { target, plan };
  }

  // A local provider forwards public traffic straight to the dev server, which would treat it
  // as the developer's own browser. The proxy marks it, so the preview guard still applies.
  const proxy = await startPreviewMarkerProxy(target);
  try {
    const plan = createPreviewTunnelPlan(proxy.target, options);
    logger.info("Opening public tunnel...");
    const publicUrl = await runPreviewTunnel(plan, options.timeoutMs ?? 30000, {
      signal: options.signal,
      onReady: (url) => options.onReady?.({ publicUrl: url, localUrl: target.localUrl }),
    });
    return { target, plan, publicUrl };
  } finally {
    await proxy.close();
  }
}

function redactPreviewGatewayPlan(plan: PreviewGatewayPlan): PreviewFarmGatewayPlan {
  const { relayToken: _relayToken, ...publicPlan } = plan;
  return publicPlan;
}

function redactPreviewGatewaySession(session: PreviewGatewaySession): PreviewFarmGatewaySession {
  const { token: _token, ...publicSession } = session;
  return publicSession;
}

function formatPreviewError(error: unknown) {
  return error instanceof Error && error.message ? ` ${error.message}` : "";
}

function shouldUseManagedGateway(options: PreviewFarmOptions) {
  if (options.provider === "farm" || process.env.FARM_PREVIEW_PROVIDER === "farm") {
    return true;
  }
  if (options.provider === "local" || process.env.FARM_PREVIEW_PROVIDER === "local") {
    return false;
  }
  return !process.env.FARM_PREVIEW_TUNNEL_COMMAND;
}

export async function resolvePreviewTarget(
  options: PreviewFarmOptions = {},
): Promise<PreviewTarget> {
  if (options.url) {
    let parsed: URL;
    try {
      parsed = new URL(options.url);
    } catch {
      throw new Error(`Preview URL ${JSON.stringify(options.url)} is not a valid URL.`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Preview URL must use http or https.");
    }
    if (!parsed.hostname) {
      throw new Error("Preview URL must include a hostname.");
    }
    if (parsed.username || parsed.password) {
      throw new Error("Preview URL cannot include credentials.");
    }
    if (parsed.search || parsed.hash) {
      throw new Error("Preview URL cannot include a query string or fragment.");
    }
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`Could not resolve a port from ${options.url}.`);
    }
    return {
      localUrl: normalizeLocalUrl(parsed.toString()),
      host: parsed.hostname,
      port,
      source: "url",
    };
  }

  const root = options.root || process.cwd();
  const host = options.host || process.env.FARM_PREVIEW_HOST || "localhost";
  const configuredPort = options.port ?? process.env.FARM_PREVIEW_PORT;
  const explicitPort = normalizePort(configuredPort);
  if (configuredPort !== undefined && configuredPort !== "" && explicitPort === undefined) {
    throw new Error("Preview port must be an integer between 1 and 65535.");
  }
  const configPort = explicitPort ? undefined : await readConfigPort(root, options.configPath);
  // A port that was asked for is the only one probed: falling back to whatever
  // else answers would publish a different local app.
  const candidates = explicitPort
    ? [explicitPort]
    : uniqueNumbers([
        normalizePort(process.env.FARM_PORT),
        normalizePort(process.env.PORT),
        configPort,
        ...DEFAULT_PREVIEW_PORTS,
      ]);

  if (!candidates.length) {
    throw new Error("No preview port candidates were available.");
  }

  if (options.noProbe && explicitPort) {
    return {
      localUrl: createLocalUrl(host, explicitPort),
      host,
      port: explicitPort,
      source: "port",
    };
  }

  const timeoutMs = options.timeoutMs ?? 1500;
  for (const port of candidates) {
    const localUrl = createLocalUrl(host, port);
    if (await isReachable(localUrl, timeoutMs)) {
      return {
        localUrl,
        host,
        port,
        source: explicitPort ? "port" : configPort === port ? "config" : "detected",
      };
    }
  }

  const hint = explicitPort
    ? createLocalUrl(host, explicitPort)
    : candidates.map((port) => port).join(", ");
  throw new Error(
    `No running Farm app was found (${hint}). Start "farm dev" first, or pass --port/--url to the running app.`,
  );
}

export function createPreviewTunnelPlan(
  target: PreviewTarget,
  options: Pick<PreviewFarmOptions, "name"> = {},
): PreviewTunnelPlan {
  const requestedName =
    sanitizePreviewName(options.name || process.env.FARM_PREVIEW_NAME) || randomPreviewName();
  const domain = normalizePreviewDomain(process.env.FARM_PREVIEW_DOMAIN || "preview.farmjs.dev");
  const requestedHostname = `${requestedName}.${domain}`;
  const template = process.env.FARM_PREVIEW_TUNNEL_COMMAND;

  if (template) {
    return {
      command: expandTunnelTemplate(template, target, requestedName, requestedHostname),
      args: [],
      shell: true,
      provider: "custom",
      target,
      requestedName,
      requestedHostname,
    };
  }

  if (commandExists("cloudflared")) {
    return {
      command: "cloudflared",
      args: ["tunnel", "--url", target.localUrl],
      provider: "cloudflared",
      target,
      requestedName,
      requestedHostname,
    };
  }

  if (commandExists("npx")) {
    return {
      command: "npx",
      args: [
        "--yes",
        "localtunnel",
        "--port",
        String(target.port),
        "--local-host",
        target.host,
        "--subdomain",
        requestedName,
      ],
      // Windows exposes npx as a .cmd shim; spawn needs a shell to resolve it.
      shell: process.platform === "win32",
      provider: "localtunnel",
      target,
      requestedName,
      requestedHostname,
    };
  }

  throw new Error(
    "No preview tunnel command is available. Install cloudflared, ensure npx is available, or set FARM_PREVIEW_TUNNEL_COMMAND.",
  );
}

export function parsePreviewPublicUrl(
  output: string,
  preferredHostname?: string,
  options: { allowUnknownHost?: boolean } = {},
): string | undefined {
  const matches = output.match(PREVIEW_URL_PATTERN) || [];
  const urls = matches.filter((value) => {
    try {
      const url = new URL(value);
      return Boolean(url.hostname);
    } catch {
      return false;
    }
  });

  if (preferredHostname) {
    const preferred = urls.find((value) => new URL(value).hostname === preferredHostname);
    if (preferred) return preferred;
  }

  const knownUrl = urls.find((value) => {
    const host = new URL(value).hostname;
    return (
      host.endsWith(".trycloudflare.com") ||
      host.endsWith(".loca.lt") ||
      host.endsWith(".localtunnel.me") ||
      host.endsWith(".ngrok.app") ||
      host.endsWith(".ngrok-free.app") ||
      host.endsWith(".ngrok.dev") ||
      host.endsWith(".ngrok.io") ||
      host.endsWith(".preview.farmjs.dev") ||
      host.endsWith(".preview.farming-labs.dev")
    );
  });
  return knownUrl || (options.allowUnknownHost === false ? undefined : urls[0]);
}

export async function runPreviewTunnel(
  plan: PreviewTunnelPlan,
  timeoutMs: number,
  options: { onReady?: (publicUrl: string) => void; signal?: AbortSignal } = {},
): Promise<string> {
  const child = spawn(plan.command, plan.args, {
    env: {
      ...process.env,
      FARM_PREVIEW_LOCAL_URL: plan.target.localUrl,
      FARM_PREVIEW_NAME: plan.requestedName,
      FARM_PREVIEW_HOSTNAME: plan.requestedHostname,
    },
    shell: plan.shell,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  let publicUrl: string | undefined;
  let settled = false;

  const cleanup = () => {
    if (!child.killed) child.kill("SIGTERM");
  };
  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);
  if (options.signal?.aborted) cleanup();
  else options.signal?.addEventListener("abort", cleanup, { once: true });

  try {
    publicUrl = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Timed out waiting for the preview URL."));
      }, timeoutMs);

      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString();
        process.stdout.write(text);
        // The buffer exists only to find the public URL. Once that is known it
        // has no further use, and until then only a bounded trailing window is
        // needed - a long-lived or noisy tunnel would otherwise grow one string
        // for the whole session. The window is far larger than any URL line, so
        // a URL split across chunks is still matched.
        if (settled) return;
        output =
          output.length + text.length > MAX_TUNNEL_SCAN_CHARS
            ? (output + text).slice(-MAX_TUNNEL_SCAN_CHARS)
            : output + text;
        const nextUrl = parsePreviewPublicUrl(output, plan.requestedHostname, {
          allowUnknownHost: plan.provider === undefined || plan.provider === "custom",
        });
        if (nextUrl && !settled) {
          settled = true;
          clearTimeout(timer);
          logger.success("Preview URL ready.");
          logger.info(`Public: ${nextUrl}`);
          logger.info("Forwarding requests until Ctrl+C.");
          resolve(nextUrl);
        }
      };

      child.stdout?.on("data", handleChunk);
      child.stderr?.on("data", handleChunk);
      child.on("error", (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      });
      // "close" fires after stdout and stderr are drained. "exit" can arrive
      // first (notably on Windows pipes), before the chunk that holds the URL.
      child.on("close", (code, signal) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(
            new Error(
              `Preview tunnel exited before returning a URL (${signal || `exit code ${code ?? 0}`}).`,
            ),
          );
        }
      });
    });

    options.onReady?.(publicUrl);
    await waitForTunnelExit(child);
    return publicUrl;
  } catch (error) {
    // The timeout (and any spawn or early-exit failure) rejects while the child
    // may still be running. Nothing else terminates it: the SIGINT/SIGTERM
    // handlers are removed below, so without this the tunnel process outlives
    // the command that started it.
    cleanup();
    throw error;
  } finally {
    process.removeListener("SIGINT", cleanup);
    process.removeListener("SIGTERM", cleanup);
    options.signal?.removeEventListener("abort", cleanup);
  }
}

function waitForTunnelExit(child: ChildProcess) {
  return new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
  });
}

async function isReachable(url: string, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    await fetch(url, {
      method: "GET",
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    await delay(0);
  }
}

/** The app's .env files, loaded the way farm dev loads them. A broken config is ignored. */
export async function loadPreviewEnvironment(root = process.cwd(), configPath?: string) {
  await loadAppConfig(root, configPath).catch(() => undefined);
}

const appConfigs = new Map<string, ReturnType<typeof loadConfig>>();

/** The app's config, loaded once per root for this process. */
function loadAppConfig(root: string, configPath?: string) {
  const key = `${root}\0${configPath ?? ""}`;
  let config = appConfigs.get(key);
  if (!config) {
    config = loadConfig(root, configPath, "development");
    appConfigs.set(key, config);
  }
  return config;
}

async function readConfigPort(root: string, configPath?: string) {
  try {
    const config = await loadAppConfig(root, configPath);
    const vite = config?.vite;
    if (!vite || typeof vite === "function") return undefined;
    return normalizePort(vite.server?.port);
  } catch {
    return undefined;
  }
}

function commandExists(command: string) {
  const result = spawnSync(command, ["--version"], {
    shell: process.platform === "win32",
    stdio: "ignore",
  });
  return !result.error && result.status === 0;
}

function expandTunnelTemplate(
  template: string,
  target: PreviewTarget,
  requestedName: string,
  requestedHostname: string,
) {
  return template
    .split("{url}")
    .join(shellQuote(target.localUrl))
    .split("{port}")
    .join(shellQuote(String(target.port)))
    .split("{host}")
    .join(shellQuote(target.host))
    .split("{name}")
    .join(shellQuote(requestedName))
    .split("{hostname}")
    .join(shellQuote(requestedHostname));
}

function shellQuote(value: string) {
  return `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

function formatCommand(plan: PreviewTunnelPlan) {
  if (plan.shell) return plan.command;
  return [plan.command, ...plan.args].join(" ");
}

function normalizeLocalUrl(value: string) {
  return value.replace(/\/+$/, "");
}

function createLocalUrl(host: string, port: number) {
  return createHttpLocalUrl(host, port);
}

function normalizePort(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
}

function uniqueNumbers(values: Array<number | undefined>) {
  return [...new Set(values.filter((value): value is number => value !== undefined))];
}

function sanitizePreviewName(value: string | undefined) {
  if (!value) return undefined;
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function randomPreviewName() {
  return `farm-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizePreviewDomain(value: string) {
  return value
    .replace(/^https?:\/\//, "")
    .replace(/^\.*/, "")
    .replace(/\/*$/, "");
}
