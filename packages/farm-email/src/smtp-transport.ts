import wellKnown from "nodemailer/lib/well-known";
import { isSmtpService, SMTP_SERVICES, type SmtpService } from "./smtp-services.js";

export interface SmtpAuth {
  user: string;
  pass: string;
}

/** Connection settings, either from `smtp()` options or from `SMTP_*` environment variables. */
export interface SmtpConnectionSettings {
  service?: SmtpService;
  host?: string;
  port?: number;
  secure?: boolean;
  auth?: SmtpAuth;
}

/** The options Farm hands to nodemailer's `createTransport`. */
export interface ResolvedSmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  /** Refuse to send when the connection can't be upgraded to TLS. */
  requireTLS: boolean;
  ignoreTLS?: boolean;
  authMethod?: string;
  auth?: SmtpAuth;
}

type SmtpEnv = Record<string, string | undefined>;

function parsePort(value: unknown, source: string, issues: string[]) {
  if (value === undefined || value === "") return undefined;
  const port = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    issues.push(`${source} must be an integer from 1 to 65535; got ${JSON.stringify(value)}.`);
    return undefined;
  }
  return port;
}

/**
 * Loopback traffic never leaves the machine, so a local test server such as
 * Mailpit or MailDev may run without TLS. Every other host must use TLS.
 */
export function isLoopbackHost(host: string) {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(name)
  );
}

/**
 * Resolve the connection for a Farm-created transport. Reports every problem at
 * once; returns `issues` instead of throwing so the caller can merge them with
 * its own.
 */
export function resolveSmtpTransportOptions(
  settings: SmtpConnectionSettings,
  env: SmtpEnv,
): { options?: ResolvedSmtpTransportOptions; issues: string[] } {
  const issues: string[] = [];

  if (settings.service !== undefined && settings.host !== undefined) {
    issues.push("Pass either `service` or `host` to smtp(), not both.");
  }

  let service: ReturnType<typeof wellKnown> = false;
  if (settings.service !== undefined) {
    if (!isSmtpService(settings.service)) {
      issues.push(
        `Unknown SMTP service ${JSON.stringify(settings.service)}. Use a name nodemailer knows ` +
          `(for example "postmark", "resend", or "ses-eu-west-1"; ${SMTP_SERVICES.length} in all), ` +
          "or pass `host` and `port` instead.",
      );
    } else {
      service = wellKnown(settings.service);
    }
  }

  const usesEnvHost = settings.service === undefined && settings.host === undefined;
  const host =
    settings.host ??
    (service ? (service.host ?? "localhost") : undefined) ??
    (usesEnvHost ? env.SMTP_HOST || undefined : undefined);
  if (!host && settings.service === undefined) {
    issues.push(
      "The SMTP integration needs a server. Set SMTP_HOST, or pass `host`, `service`, or `instance` to smtp().",
    );
  }

  const port =
    parsePort(settings.port, "`port`", issues) ??
    (service ? parsePort(service.port, `Service ${settings.service}'s port`, issues) : undefined) ??
    (usesEnvHost ? parsePort(env.SMTP_PORT, "SMTP_PORT", issues) : undefined);

  const secure = settings.secure ?? (service ? service.secure : undefined) ?? port === 465;

  const user = settings.auth?.user ?? env.SMTP_USER ?? undefined;
  const pass = settings.auth?.pass ?? env.SMTP_PASS ?? undefined;
  if (Boolean(user) !== Boolean(pass)) {
    issues.push(
      "SMTP authentication needs both a user and a password. Set SMTP_USER and SMTP_PASS, or pass `auth: { user, pass }`.",
    );
  }

  if (issues.length > 0 || !host) {
    return { issues };
  }

  const options: ResolvedSmtpTransportOptions = {
    host,
    port: port ?? (secure ? 465 : 587),
    secure,
    requireTLS: !secure && !isLoopbackHost(host),
  };
  if (service && service.ignoreTLS === true && isLoopbackHost(host)) {
    options.ignoreTLS = true;
  }
  if (service && typeof service.authMethod === "string") {
    options.authMethod = service.authMethod;
  }
  if (user && pass) {
    options.auth = { user, pass };
  }

  return { options, issues };
}
