import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
// previewFarm loads the native package dynamically. Keep its ordinary behavior
// for every test except the one high-level result-boundary fixture below.
let nativeTunnel;
let nativeTunnelRuntimeOverride;
try {
  nativeTunnel = require("@farm.js/tunnel");
  const originals = {
    startPreviewAgent: nativeTunnel.startPreviewAgent,
    stopPreviewAgent: nativeTunnel.stopPreviewAgent,
    waitPreviewAgentExit: nativeTunnel.waitPreviewAgentExit,
  };
  nativeTunnel.startPreviewAgent = (...args) =>
    (nativeTunnelRuntimeOverride || originals).startPreviewAgent(...args);
  nativeTunnel.stopPreviewAgent = (...args) =>
    (nativeTunnelRuntimeOverride || originals).stopPreviewAgent(...args);
  nativeTunnel.waitPreviewAgentExit = (...args) =>
    (nativeTunnelRuntimeOverride || originals).waitPreviewAgentExit(...args);
} catch {
  // The optional native package intentionally falls back to gateway polling.
}
const {
  authorizePreviewGatewayPlan,
  createPreviewGatewayPlan,
  createPreviewTunnelPlan,
  forwardGatewayRequest,
  loadPreviewAuthConfig,
  parsePreviewPublicUrl,
  parsePreviewDuration,
  previewFarm,
  resolvePreviewTarget,
  runNativePreviewTunnel,
  runPreviewGateway,
  runPreviewTunnel,
} = require("../dist/index.js");
const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliBin = path.resolve(testDir, "../bin/farm.js");

test("parses public preview urls from tunnel output", () => {
  assert.equal(
    parsePreviewPublicUrl("your url is: https://stripe-demo.preview.farmjs.dev"),
    "https://stripe-demo.preview.farmjs.dev",
  );
  assert.equal(
    parsePreviewPublicUrl(
      "docs: https://developers.cloudflare.com\nready: https://stripe-demo.preview.farmjs.dev",
      "stripe-demo.preview.farmjs.dev",
    ),
    "https://stripe-demo.preview.farmjs.dev",
  );
  assert.equal(
    parsePreviewPublicUrl("legacy: https://stripe-demo.preview.farming-labs.dev"),
    "https://stripe-demo.preview.farming-labs.dev",
  );
  assert.equal(
    parsePreviewPublicUrl("docs: https://example.com\nready: https://stripe-demo.loca.lt"),
    "https://stripe-demo.loca.lt",
  );
});

test("parses explicit preview expiry durations", () => {
  assert.equal(parsePreviewDuration("30m"), 30 * 60 * 1000);
  assert.equal(parsePreviewDuration("2h"), 2 * 60 * 60 * 1000);
  assert.equal(parsePreviewDuration("1d"), 24 * 60 * 60 * 1000);
  assert.throws(() => parsePreviewDuration("90"), /minutes, hours, or days/);
  assert.throws(() => parsePreviewDuration("0h"), /outside the supported range/);
});

test("keeps working while a pre-auth preview gateway is being upgraded", async () => {
  const config = await loadPreviewAuthConfig("https://preview.example.com", async () =>
    Response.json({
      ok: true,
      message: "Farm Preview Gateway",
      createSession: "/api/sessions",
      health: "/api/health",
    }),
  );

  assert.deepEqual(config, {
    enabled: false,
    controlAuth: "query",
    defaultSessionTtlMs: 30 * 60 * 1000,
    maxSessionTtlMs: 30 * 60 * 1000,
  });
});

test("uses a sliding session when a pre-auth gateway has no explicit expiry", async () => {
  let prompted = false;
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.example.com",
    relayUrl: "wss://preview.example.com/agent",
    target: { localUrl: "http://localhost:3000", host: "localhost", port: 3000, source: "port" },
    requestedName: "sliding",
    requestedHostname: "sliding.preview.example.com",
    requestedPublicUrl: "https://sliding.preview.example.com",
  };
  const runtime = {
    fetch: async () => new Response(null, { status: 404 }),
    async openBrowser() {
      return false;
    },
    async wait() {},
    credentials: {
      async get() {},
      async set() {},
      async delete() {},
    },
    async promptDuration() {
      prompted = true;
      return 60_000;
    },
  };

  const authorized = await authorizePreviewGatewayPlan(plan, { runtime });
  assert.equal(authorized.expiresInMs, undefined);
  assert.equal(prompted, false);
  assert.equal(
    (await authorizePreviewGatewayPlan(plan, { runtime, expiresInMs: 120_000 })).expiresInMs,
    120_000,
  );
});

test("returns to the CLI after first-run device login with a scoped tunnel grant", async () => {
  const calls = [];
  let savedCredential;
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.example.com",
    relayUrl: "wss://preview.example.com/agent",
    target: {
      localUrl: "http://localhost:3000",
      host: "localhost",
      port: 3000,
      source: "port",
    },
    requestedName: "first-preview",
    requestedHostname: "first-preview.preview.example.com",
    requestedPublicUrl: "https://first-preview.preview.example.com",
  };
  const runtime = {
    async fetch(url, init = {}) {
      calls.push({ url, init });
      if (url.endsWith("/api/auth/config")) {
        return Response.json({
          enabled: true,
          provider: "github",
          clientId: "github-client",
          scope: "read:user",
          defaultSessionTtlMs: 3_600_000,
          maxSessionTtlMs: 86_400_000,
        });
      }
      if (url === "https://github.com/login/device/code") {
        return Response.json({
          device_code: "device-secret",
          user_code: "FARM-CODE",
          verification_uri: "https://github.com/login/device",
          verification_uri_complete: "https://github.com/login/device?user_code=FARM-CODE",
          expires_in: 900,
          interval: 5,
        });
      }
      if (url === "https://github.com/login/oauth/access_token") {
        return Response.json({ access_token: "github-access-token" });
      }
      if (url.endsWith("/api/auth/exchange")) {
        return Response.json({
          token: "farm-account-token",
          expiresAt: Date.now() + 86_400_000,
          user: { login: "farm-user" },
        });
      }
      if (url.endsWith("/api/tunnel/grants")) {
        assert.equal(init.headers.authorization, "Bearer farm-account-token");
        assert.deepEqual(JSON.parse(init.body), {
          name: "first-preview",
          expiresInMs: 7_200_000,
        });
        return Response.json({ token: "single-preview-grant", expiresAt: Date.now() + 7_200_000 });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    async openBrowser(url) {
      assert.equal(url, "https://github.com/login/device?user_code=FARM-CODE");
      return true;
    },
    async wait() {},
    credentials: {
      async get() {
        return undefined;
      },
      async set(_gatewayUrl, token) {
        savedCredential = token;
      },
      async delete() {},
    },
    async promptDuration() {
      return 7_200_000;
    },
  };

  const authorized = await authorizePreviewGatewayPlan(plan, { runtime, forceLogin: true });
  assert.equal(savedCredential, "farm-account-token");
  assert.equal(authorized.controlAuth, "bearer");
  assert.equal(authorized.relayToken, "single-preview-grant");
  assert.equal(authorized.expiresInMs, 7_200_000);
  assert.ok(authorized.expiresAt > Date.now());
  assert.ok(calls.some((call) => call.url.endsWith("/api/auth/exchange")));
});

test("accepts server grants within clock skew and rejects older grants", async () => {
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.example.com",
    relayUrl: "wss://preview.example.com/agent",
    target: { localUrl: "http://localhost:3000", host: "localhost", port: 3000, source: "port" },
    requestedName: "clock-skew",
    requestedHostname: "clock-skew.preview.example.com",
    requestedPublicUrl: "https://clock-skew.preview.example.com",
  };
  let serverExpiry = Date.now() - 60_000;
  const runtime = {
    async fetch(url) {
      if (url.endsWith("/api/auth/config")) {
        return Response.json({
          enabled: true,
          provider: "github",
          clientId: "github-client",
          defaultSessionTtlMs: 60_000,
          maxSessionTtlMs: 600_000,
        });
      }
      if (url.endsWith("/api/tunnel/grants")) {
        return Response.json({ token: "clock-skew-grant", expiresAt: serverExpiry });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    async openBrowser() {
      return false;
    },
    async wait() {},
    credentials: {
      async get() {
        return "stored-account-token";
      },
      async set() {},
      async delete() {},
    },
    async promptDuration() {
      return 60_000;
    },
  };

  const authorized = await authorizePreviewGatewayPlan(plan, { runtime });
  assert.equal(authorized.relayToken, "clock-skew-grant");
  assert.equal(authorized.expiresAt, serverExpiry);

  serverExpiry = Date.now() - 6 * 60_000;
  await assert.rejects(
    () => authorizePreviewGatewayPlan(plan, { runtime }),
    /Farm Preview returned an invalid tunnel grant\./,
  );
});

test("resolves a running local preview target", async () => {
  const server = await createTestServer();

  try {
    const target = await resolvePreviewTarget({
      port: server.port,
      timeoutMs: 1000,
    });

    assert.equal(target.localUrl, `http://localhost:${server.port}`);
    assert.equal(target.port, server.port);
    assert.equal(target.source, "port");
  } finally {
    await server.close();
  }
});

test("never swaps an explicit port for another running app", async () => {
  const other = await createTestServer();
  const stopped = await createTestServer();
  await stopped.close();
  const previous = process.env.PORT;
  // PORT is a detection candidate; it must not stand in for the port that was asked for.
  process.env.PORT = String(other.port);
  try {
    await assert.rejects(
      resolvePreviewTarget({ port: stopped.port, timeoutMs: 500 }),
      new RegExp(`No running Farm app was found \\(http://localhost:${stopped.port}\\)`),
    );
    const detected = await resolvePreviewTarget({ timeoutMs: 500 });
    assert.equal(detected.port, other.port);
    assert.equal(detected.source, "detected");
  } finally {
    if (previous === undefined) delete process.env.PORT;
    else process.env.PORT = previous;
    await other.close();
  }
});

test("formats a bare IPv6 preview host as a valid local URL", async () => {
  const target = await resolvePreviewTarget({ host: "::1", port: 4321, noProbe: true });

  assert.equal(target.localUrl, "http://[::1]:4321");
  assert.equal(new URL(target.localUrl).hostname, "[::1]");
});

test("rejects invalid explicit preview targets", async () => {
  await assert.rejects(resolvePreviewTarget({ url: "ftp://127.0.0.1:21" }), /http or https/);
  await assert.rejects(resolvePreviewTarget({ url: "file:///tmp/farm" }), /http or https/);
  await assert.rejects(
    resolvePreviewTarget({ url: "http://user:secret@127.0.0.1:3000" }),
    /cannot include credentials/,
  );
  await assert.rejects(
    resolvePreviewTarget({ url: "http://127.0.0.1:3000/app?token=secret" }),
    /query string or fragment/,
  );
  await assert.rejects(resolvePreviewTarget({ port: "3000oops" }), /integer between 1 and 65535/);
  await assert.rejects(resolvePreviewTarget({ port: 0 }), /integer between 1 and 65535/);
});

test("normalizes a valid explicit preview URL", async () => {
  const target = await resolvePreviewTarget({ url: "  http://127.0.0.1:3000/app/  " });

  assert.equal(target.localUrl, "http://127.0.0.1:3000/app");
  assert.equal(target.host, "127.0.0.1");
  assert.equal(target.port, 3000);
});

test("creates a tunnel plan from the preview command template", () => {
  const previousCommand = process.env.FARM_PREVIEW_TUNNEL_COMMAND;
  const previousDomain = process.env.FARM_PREVIEW_DOMAIN;
  process.env.FARM_PREVIEW_TUNNEL_COMMAND =
    "farm-preview-agent tunnel --url {url} --hostname {hostname}";
  process.env.FARM_PREVIEW_DOMAIN = "preview.farmjs.dev";

  try {
    const plan = createPreviewTunnelPlan(
      {
        localUrl: "http://localhost:3000",
        host: "localhost",
        port: 3000,
        source: "port",
      },
      {
        name: "Stripe Webhook",
      },
    );

    assert.equal(plan.shell, true);
    assert.match(plan.command, /farm-preview-agent tunnel/);
    assert.match(plan.command, /"http:\/\/localhost:3000"/);
    assert.match(plan.command, /"stripe-webhook.preview.farmjs.dev"/);
  } finally {
    restoreEnv("FARM_PREVIEW_TUNNEL_COMMAND", previousCommand);
    restoreEnv("FARM_PREVIEW_DOMAIN", previousDomain);
  }
});

test("marks the npx localtunnel plan for Windows shell resolution", () => {
  const plan = createPreviewTunnelPlan(
    {
      localUrl: "http://localhost:3000",
      host: "localhost",
      port: 3000,
      source: "port",
    },
    { name: "Local Tunnel" },
  );

  if (plan.provider === "localtunnel") {
    assert.equal(plan.shell, process.platform === "win32");
  }
});

test("creates a managed gateway preview plan by default", () => {
  const previousGateway = process.env.FARM_PREVIEW_GATEWAY_URL;
  const previousDomain = process.env.FARM_PREVIEW_DOMAIN;
  process.env.FARM_PREVIEW_GATEWAY_URL = "https://preview.farmjs.dev";
  process.env.FARM_PREVIEW_DOMAIN = "preview.farmjs.dev";

  try {
    const plan = createPreviewGatewayPlan(
      {
        localUrl: "http://localhost:3000",
        host: "localhost",
        port: 3000,
        source: "port",
      },
      {
        name: "Stripe Webhook",
      },
    );

    assert.equal(plan.provider, "farm-gateway");
    assert.equal(plan.gatewayUrl, "https://preview.farmjs.dev");
    assert.equal(plan.relayUrl, "wss://preview.farmjs.dev/agent");
    assert.equal(plan.relayToken, undefined);
    assert.equal(plan.requestedPublicUrl, "https://stripe-webhook.preview.farmjs.dev");
  } finally {
    restoreEnv("FARM_PREVIEW_GATEWAY_URL", previousGateway);
    restoreEnv("FARM_PREVIEW_DOMAIN", previousDomain);
  }
});

test("carries a configured relay credential without putting it in the relay URL", async () => {
  const previousToken = process.env.FARM_PREVIEW_RELAY_TOKEN;
  process.env.FARM_PREVIEW_RELAY_TOKEN = "relay-secret";

  const target = {
    localUrl: "http://localhost:3000",
    host: "localhost",
    port: 3000,
    source: "port",
  };
  const calls = [];
  const runtime = {
    async startPreviewAgent(...args) {
      calls.push(args);
      return { sessionId: "native-session", publicUrl: "https://native.preview.example.com" };
    },
    async stopPreviewAgent() {
      return true;
    },
    async waitPreviewAgentExit() {
      return { closeCode: 1000, closeReason: "Preview expired" };
    },
  };

  try {
    const plan = createPreviewGatewayPlan(target, { name: "credentialed" });
    assert.equal(plan.relayToken, "relay-secret");
    // The CLI prints plan.relayUrl, so the credential must not be on it.
    assert.ok(!plan.relayUrl.includes("relay-secret"));

    await runNativePreviewTunnel(plan, { runtime });
    assert.equal(
      calls[0][0],
      `${plan.relayUrl}?token=relay-secret`,
      "expected the native agent to receive the relay credential",
    );
  } finally {
    restoreEnv("FARM_PREVIEW_RELAY_TOKEN", previousToken);
  }
});

test("reads the app's .env files, as farm dev does, even with an explicit port", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "farm-preview-env-"));
  const previous = process.env.FARM_PREVIEW_NAME;
  delete process.env.FARM_PREVIEW_NAME;
  try {
    await fs.writeFile(path.join(root, ".env"), "FARM_PREVIEW_NAME=from-dotenv\n");
    const result = await previewFarm({
      root,
      provider: "farm",
      port: 3000,
      noProbe: true,
      dryRun: true,
    });
    assert.equal(result.plan.requestedName, "from-dotenv");
  } finally {
    restoreEnv("FARM_PREVIEW_NAME", previous);
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("keeps relay credentials out of public preview results", async () => {
  const previousToken = process.env.FARM_PREVIEW_RELAY_TOKEN;
  process.env.FARM_PREVIEW_RELAY_TOKEN = "do-not-expose-this-relay-credential";

  try {
    const result = await previewFarm({
      provider: "farm",
      port: 3000,
      noProbe: true,
      dryRun: true,
      name: "redacted-result",
    });

    assert.equal("relayToken" in result.plan, false);
    assert.ok(!JSON.stringify(result).includes("do-not-expose-this-relay-credential"));
  } finally {
    restoreEnv("FARM_PREVIEW_RELAY_TOKEN", previousToken);
  }
});

test("keeps relay credentials out of native preview results", { skip: !nativeTunnel }, async () => {
  const gateway = await createPreviewGatewayTestServer();
  const previousRelay = process.env.FARM_PREVIEW_RELAY_URL;
  const previousToken = process.env.FARM_PREVIEW_RELAY_TOKEN;
  process.env.FARM_PREVIEW_RELAY_URL = "ws://native.preview.test/agent";
  process.env.FARM_PREVIEW_RELAY_TOKEN = "do-not-expose-native-relay-token";
  const calls = [];
  nativeTunnelRuntimeOverride = {
    async startPreviewAgent(...args) {
      calls.push(["start", ...args]);
      return {
        sessionId: "native-result-session",
        publicUrl: "https://native-result.preview.farmjs.dev",
      };
    },
    async stopPreviewAgent(sessionId) {
      calls.push(["stop", sessionId]);
      return true;
    },
    async waitPreviewAgentExit(sessionId) {
      calls.push(["wait", sessionId]);
      return { closeCode: 1000, closeReason: "Preview expired" };
    },
  };

  try {
    const result = await previewFarm({
      provider: "farm",
      port: 3000,
      noProbe: true,
      gatewayUrl: gateway.url,
      name: "native-result",
    });

    assert.equal("relayToken" in result.plan, false);
    assert.ok(!JSON.stringify(result).includes("do-not-expose-native-relay-token"));
    assert.deepEqual(calls[0], [
      "start",
      "ws://native.preview.test/agent?token=do-not-expose-native-relay-token",
      "native-result",
      "http://localhost:3000",
    ]);
    assert.equal(result.session.sessionId, "native-result-session");
  } finally {
    nativeTunnelRuntimeOverride = undefined;
    restoreEnv("FARM_PREVIEW_RELAY_URL", previousRelay);
    restoreEnv("FARM_PREVIEW_RELAY_TOKEN", previousToken);
    await gateway.close();
  }
});

test(
  "reports a native preview once it is live and closes it on abort",
  { skip: !nativeTunnel },
  async () => {
    const gateway = await createPreviewGatewayTestServer();
    const previousRelay = process.env.FARM_PREVIEW_RELAY_URL;
    process.env.FARM_PREVIEW_RELAY_URL = "ws://native.preview.test/agent";
    let resolveExit;
    const exit = new Promise((resolve) => {
      resolveExit = resolve;
    });
    const calls = [];
    nativeTunnelRuntimeOverride = {
      async startPreviewAgent() {
        return { sessionId: "ready-session", publicUrl: "https://ready.preview.farmjs.dev" };
      },
      async stopPreviewAgent(sessionId) {
        calls.push(["stop", sessionId]);
        resolveExit(null);
        return true;
      },
      async waitPreviewAgentExit() {
        return await exit;
      },
    };
    const controller = new AbortController();
    const ready = [];

    try {
      const running = previewFarm({
        provider: "farm",
        port: 3000,
        noProbe: true,
        gatewayUrl: gateway.url,
        name: "ready",
        signal: controller.signal,
        onReady: (preview) => ready.push(preview),
      });
      while (!ready.length) await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(ready, [
        { publicUrl: "https://ready.preview.farmjs.dev", localUrl: "http://localhost:3000" },
      ]);
      assert.deepEqual(calls, []);

      controller.abort();
      const result = await running;
      assert.equal(result.publicUrl, "https://ready.preview.farmjs.dev");
      assert.deepEqual(calls[0], ["stop", "ready-session"]);
    } finally {
      nativeTunnelRuntimeOverride = undefined;
      restoreEnv("FARM_PREVIEW_RELAY_URL", previousRelay);
      await gateway.close();
    }
  },
);

test("runs the managed preview through the native tunnel lifecycle", async () => {
  let resolveWait;
  const wait = new Promise((resolve) => {
    resolveWait = resolve;
  });
  const calls = [];
  const runtime = {
    async startPreviewAgent(...args) {
      calls.push(["start", ...args]);
      return {
        sessionId: "native-session",
        publicUrl: "https://native.preview.farmjs.dev",
      };
    },
    async stopPreviewAgent(sessionId) {
      calls.push(["stop", sessionId]);
      return false;
    },
    async waitPreviewAgentExit(sessionId) {
      calls.push(["wait-exit", sessionId]);
      return await wait;
    },
  };
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    target: {
      localUrl: "http://localhost:3000",
      host: "localhost",
      port: 3000,
      source: "port",
    },
    requestedName: "native",
    requestedHostname: "native.preview.farmjs.dev",
    requestedPublicUrl: "https://native.preview.farmjs.dev",
  };

  const running = runNativePreviewTunnel(plan, { runtime });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    ["start", "wss://preview.farmjs.dev/agent", "native", "http://localhost:3000"],
    ["wait-exit", "native-session"],
  ]);

  resolveWait({ closeCode: 1000, closeReason: "Preview expired" });
  const session = await running;
  assert.equal(session.sessionId, "native-session");
  assert.deepEqual(calls.at(-1), ["stop", "native-session"]);
});

test("treats an explicit native tunnel stop as a normal shutdown", async () => {
  let resolveExit;
  const exit = new Promise((resolve) => {
    resolveExit = resolve;
  });
  const signalListeners = new Set(process.listeners("SIGTERM"));
  let stopCalls = 0;
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    target: { localUrl: "http://localhost:3000", host: "localhost", port: 3000, source: "port" },
    requestedName: "stopping",
    requestedHostname: "stopping.preview.farmjs.dev",
    requestedPublicUrl: "https://stopping.preview.farmjs.dev",
  };
  const runtime = {
    async startPreviewAgent() {
      return { sessionId: "stopping-session", publicUrl: plan.requestedPublicUrl };
    },
    async stopPreviewAgent() {
      stopCalls += 1;
      resolveExit(null);
      return true;
    },
    async waitPreviewAgentExit() {
      return await exit;
    },
  };

  const running = runNativePreviewTunnel(plan, { runtime });
  await new Promise((resolve) => setImmediate(resolve));
  const stop = process.listeners("SIGTERM").find((listener) => !signalListeners.has(listener));
  assert.ok(stop, "expected a native tunnel SIGTERM listener");
  stop();

  assert.equal((await running).sessionId, "stopping-session");
  assert.equal(stopCalls, 2);
  assert.equal(process.listeners("SIGTERM").includes(stop), false);
});

test("treats an unexpected managed native disconnect as a fallback signal", async (t) => {
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    expiresAt: Date.now() + 10 * 60_000,
    target: await listeningLocalTarget(t),
    requestedName: "reconnect",
    requestedHostname: "reconnect.preview.farmjs.dev",
    requestedPublicUrl: "https://reconnect.preview.farmjs.dev",
  };
  for (const exit of [
    {},
    { closeCode: 1000, closeReason: "Maintenance" },
    { closeCode: 1001, closeReason: "Preview expired" },
  ]) {
    const runtime = {
      async startPreviewAgent() {
        return {
          sessionId: "native-session",
          publicUrl: "https://reconnect.preview.farmjs.dev",
        };
      },
      async stopPreviewAgent() {
        return true;
      },
      async waitPreviewAgentExit() {
        return exit;
      },
    };

    await assert.rejects(runNativePreviewTunnel(plan, { runtime }), /disconnected unexpectedly/);
  }
});

test("reconnects a long-lived native tunnel the relay drops, at the same URL", async (t) => {
  // Vercel ends the relay's connections after the function's maximum duration and on deploys.
  // The preview used to fall back to a polling session the gateway refused, and exit.
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    target: await listeningLocalTarget(t),
    requestedName: "long-lived",
    requestedHostname: "long-lived.preview.farmjs.dev",
    requestedPublicUrl: "https://long-lived.preview.farmjs.dev",
  };
  const calls = [];
  const starts = [
    () => ({ sessionId: "first", publicUrl: plan.requestedPublicUrl }),
    () => {
      throw new Error("relay is redeploying");
    },
    () => ({ sessionId: "second", publicUrl: plan.requestedPublicUrl }),
  ];
  const exits = {
    first: { closeCode: 1006 },
    second: { closeCode: 1000, closeReason: "Preview expired" },
  };
  const runtime = {
    async startPreviewAgent(_relayUrl, name) {
      calls.push(["start", name]);
      return starts.shift()();
    },
    async stopPreviewAgent(sessionId) {
      calls.push(["stop", sessionId]);
      return true;
    },
    async waitPreviewAgentExit(sessionId) {
      calls.push(["wait-exit", sessionId]);
      return exits[sessionId];
    },
  };

  const session = await runNativePreviewTunnel(plan, {
    runtime,
    minConnectedMs: 0,
    reconnectDelaysMs: [0, 0, 0],
  });

  assert.equal(session.sessionId, "first");
  assert.deepEqual(calls.slice(0, 6), [
    ["start", "long-lived"],
    ["wait-exit", "first"],
    ["stop", "first"],
    ["start", "long-lived"],
    ["start", "long-lived"],
    ["wait-exit", "second"],
  ]);
  assert.deepEqual(calls.at(-1), ["stop", "second"]);
});

test("falls back when a dropped native tunnel cannot reconnect", async (t) => {
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    target: await listeningLocalTarget(t),
    requestedName: "gone",
    requestedHostname: "gone.preview.farmjs.dev",
    requestedPublicUrl: "https://gone.preview.farmjs.dev",
  };
  let starts = 0;
  const runtime = {
    async startPreviewAgent() {
      starts += 1;
      if (starts > 1) throw new Error("relay unavailable");
      return { sessionId: "only", publicUrl: plan.requestedPublicUrl };
    },
    async stopPreviewAgent() {
      return true;
    },
    async waitPreviewAgentExit() {
      return { closeCode: 1006 };
    },
  };

  await assert.rejects(
    runNativePreviewTunnel(plan, { runtime, minConnectedMs: 0, reconnectDelaysMs: [0, 0] }),
    /disconnected unexpectedly/,
  );
  assert.equal(starts, 3);
});

test("ends the native tunnel without reconnecting when the local app stops", async () => {
  // The agent closes the same way when the local app stops as when the relay drops it. A stopped
  // app used to look like a relay failure: the CLI reconnected or fell back to polling.
  const target = await closedLocalTarget();
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    target,
    requestedName: "stopped-app",
    requestedHostname: "stopped-app.preview.farmjs.dev",
    requestedPublicUrl: "https://stopped-app.preview.farmjs.dev",
  };
  let starts = 0;
  const runtime = {
    async startPreviewAgent() {
      starts += 1;
      if (starts > 1) throw new Error("reconnected to a stopped app");
      return { sessionId: "stopped-app", publicUrl: plan.requestedPublicUrl };
    },
    async stopPreviewAgent() {
      return true;
    },
    async waitPreviewAgentExit() {
      return {};
    },
  };

  const session = await runNativePreviewTunnel(plan, {
    runtime,
    minConnectedMs: 0,
    reconnectDelaysMs: [0, 0],
  });
  assert.equal(session.sessionId, "stopped-app");
  assert.equal(starts, 1);
});

test("uses the relay close reason for hosted expiry despite client clock skew", async () => {
  const basePlan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    target: { localUrl: "http://localhost:3000", host: "localhost", port: 3000, source: "port" },
    requestedName: "expiring",
    requestedHostname: "expiring.preview.farmjs.dev",
    requestedPublicUrl: "https://expiring.preview.farmjs.dev",
  };
  const runtime = {
    async startPreviewAgent() {
      return { sessionId: "native-session", publicUrl: basePlan.requestedPublicUrl };
    },
    async stopPreviewAgent() {
      return true;
    },
    async waitPreviewAgentExit() {
      return { closeCode: 1000, closeReason: "Preview expired" };
    },
  };

  for (const expiresAt of [Date.now() - 86_400_000, Date.now() + 86_400_000]) {
    const plan = { ...basePlan, expiresAt };
    assert.equal((await runNativePreviewTunnel(plan, { runtime })).sessionId, "native-session");
  }
});

test("rejects a native lifecycle that cannot be observed", async () => {
  const plan = {
    provider: "farm-gateway",
    gatewayUrl: "https://preview.farmjs.dev",
    relayUrl: "wss://preview.farmjs.dev/agent",
    target: { localUrl: "http://localhost:3000", host: "localhost", port: 3000, source: "port" },
    requestedName: "missing",
    requestedHostname: "missing.preview.farmjs.dev",
    requestedPublicUrl: "https://missing.preview.farmjs.dev",
  };
  const runtime = {
    async startPreviewAgent() {
      return { sessionId: "missing-session", publicUrl: plan.requestedPublicUrl };
    },
    async stopPreviewAgent() {
      return false;
    },
    async waitPreviewAgentExit() {
      return null;
    },
  };

  await assert.rejects(
    runNativePreviewTunnel(plan, { runtime }),
    /stopped before its lifecycle could be observed/,
  );
});

test("forwards a gateway request to the local target", async () => {
  const server = await createTestServer((req, res) => {
    res.statusCode = 201;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({ method: req.method, url: req.url, preview: req.headers["x-farm-preview"] }),
    );
  });

  try {
    const response = await forwardGatewayRequest(
      {
        localUrl: `http://localhost:${server.port}`,
        host: "localhost",
        port: server.port,
        source: "port",
      },
      {
        id: "req_1",
        method: "POST",
        path: "/api/hello?from=gateway",
        headers: {
          "content-type": "text/plain",
          // The dev server keeps developer-only files off marked requests; a visitor cannot
          // choose the value.
          "x-farm-preview": "forged",
        },
        body: Buffer.from("hello").toString("base64"),
        encoding: "base64",
      },
    );

    assert.equal(response.status, 201);
    assert.equal(response.encoding, "base64");
    assert.deepEqual(JSON.parse(Buffer.from(response.body, "base64").toString()), {
      method: "POST",
      url: "/api/hello?from=gateway",
      preview: "1",
    });
  } finally {
    await server.close();
  }
});

test("keeps gateway requests beneath the configured target path", async () => {
  const requests = [];
  const server = await createTestServer((req, res) => {
    requests.push(req.url);
    res.end(req.url);
  });
  const target = {
    localUrl: `http://localhost:${server.port}/console`,
    host: "localhost",
    port: server.port,
    source: "url",
  };

  try {
    const response = await forwardGatewayRequest(target, {
      id: "req_nested",
      method: "GET",
      path: "/dashboard?view=compact",
    });
    assert.equal(
      Buffer.from(response.body, "base64").toString(),
      "/console/dashboard?view=compact",
    );

    await assert.rejects(
      forwardGatewayRequest(target, {
        id: "req_escape",
        method: "GET",
        path: "/%2e%2e/admin",
      }),
      /cannot leave the local target path/,
    );
    assert.deepEqual(requests, ["/console/dashboard?view=compact"]);
  } finally {
    await server.close();
  }
});

test("removes headers nominated by Connection in both gateway directions", async () => {
  const server = await createTestServer((req, res) => {
    res.setHeader("connection", "x-response-hop");
    res.setHeader("x-response-hop", "remove-me");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ requestHop: req.headers["x-request-hop"] }));
  });

  try {
    const response = await forwardGatewayRequest(
      {
        localUrl: `http://localhost:${server.port}`,
        host: "localhost",
        port: server.port,
        source: "port",
      },
      {
        id: "req_connection_headers",
        method: "GET",
        path: "/",
        headers: {
          connection: "x-request-hop",
          "x-request-hop": "remove-me",
        },
      },
    );

    assert.equal(JSON.parse(Buffer.from(response.body, "base64").toString()).requestHop, undefined);
    assert.equal(response.headers["x-response-hop"], undefined);
  } finally {
    await server.close();
  }
});

test("forwards local redirects without following them", async () => {
  const server = await createTestServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/destination" });
      res.end();
      return;
    }
    res.end("destination");
  });

  try {
    const response = await forwardGatewayRequest(
      {
        localUrl: `http://localhost:${server.port}`,
        host: "localhost",
        port: server.port,
        source: "port",
      },
      {
        id: "req_redirect",
        method: "GET",
        path: "/redirect",
      },
    );

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, "/destination");
  } finally {
    await server.close();
  }
});

test("asks the local target for a body fetch can read, whatever the visitor accepts", async () => {
  // Chrome accepts zstd, which the fetch of Node.js 22 does not decode. Node.js 22.13 cannot
  // compress it either, so this is "readable page" in zstd.
  const zstd = Buffer.from("KLUv/SANaQAAcmVhZGFibGUgcGFnZQ==", "base64");
  const accepted = [];
  const server = await createTestServer((req, res) => {
    accepted.push(req.headers["accept-encoding"]);
    if (!/zstd/.test(req.headers["accept-encoding"])) return res.end("readable page");
    res.setHeader("content-encoding", "zstd");
    res.end(zstd);
  });

  try {
    const response = await forwardGatewayRequest(
      {
        localUrl: `http://localhost:${server.port}`,
        host: "localhost",
        port: server.port,
        source: "port",
      },
      {
        id: "req_zstd",
        method: "GET",
        path: "/",
        headers: { "accept-encoding": "gzip, deflate, br, zstd" },
      },
    );
    assert.equal(Buffer.from(response.body, "base64").toString(), "readable page");
    assert.deepEqual(accepted, ["identity"]);
  } finally {
    await server.close();
  }
});

test("removes content encoding after fetch decodes a local response", async () => {
  const body = gzipSync("compressed response");
  const server = await createTestServer((_req, res) => {
    res.writeHead(200, {
      "content-encoding": "gzip",
      "content-length": body.byteLength,
    });
    res.end(body);
  });

  try {
    const response = await forwardGatewayRequest(
      {
        localUrl: `http://localhost:${server.port}`,
        host: "localhost",
        port: server.port,
        source: "port",
      },
      {
        id: "req_gzip",
        method: "GET",
        path: "/compressed",
      },
    );

    assert.equal(response.headers["content-encoding"], undefined);
    assert.equal(Buffer.from(response.body, "base64").toString(), "compressed response");
  } finally {
    await server.close();
  }
});

test("stops buffering gateway responses above the configured limit", async () => {
  const server = await createTestServer((_req, res) => {
    res.write("12345678");
    res.end("9");
  });

  try {
    await assert.rejects(
      forwardGatewayRequest(
        {
          localUrl: `http://localhost:${server.port}`,
          host: "localhost",
          port: server.port,
          source: "port",
        },
        {
          id: "req_large",
          method: "GET",
          path: "/large",
        },
        { maxResponseBodyBytes: 8 },
      ),
      /exceeded the 8 byte limit/,
    );
  } finally {
    await server.close();
  }
});

test("cancels a forwarded local request at its deadline", async () => {
  const server = await createTestServer(() => undefined);

  try {
    await assert.rejects(
      forwardGatewayRequest(
        {
          localUrl: `http://localhost:${server.port}`,
          host: "localhost",
          port: server.port,
          source: "port",
        },
        {
          id: "req_timeout",
          method: "GET",
          path: "/slow",
        },
        { signal: AbortSignal.timeout(20) },
      ),
      (error) => error?.name === "TimeoutError",
    );
  } finally {
    await server.close();
  }
});

test("closes the gateway session when the local target stops", async () => {
  const app = await createTestServer();
  const gateway = await createPreviewGatewayTestServer();
  const plan = createPreviewGatewayPlan(
    {
      localUrl: `http://localhost:${app.port}`,
      host: "localhost",
      port: app.port,
      source: "port",
    },
    {
      gatewayUrl: gateway.url,
      name: "watch-check",
    },
  );

  try {
    const preview = runPreviewGateway(plan, {
      pollTimeoutMs: 25,
      localProbeIntervalMs: 20,
      localProbeTimeoutMs: 50,
    });

    await gateway.waitForSession();
    await app.close();

    await Promise.race([
      preview,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("preview did not stop after local target closed")), 1000),
      ),
    ]);

    assert.equal(gateway.deletedSessions.length, 1);
    assert.equal(gateway.deletedSessions[0], "sess_watch");
  } finally {
    await app.close().catch(() => undefined);
    await gateway.close();
  }
});

test("keeps the gateway session alive after one local request fails", async () => {
  let failureReported;
  const app = await createTestServer((req, res) => {
    if (req.url === "/fail") {
      req.socket.destroy();
      return;
    }
    if (req.url === "/ok") failureReported = gateway.responses[0]?.requestId;
    res.end("ok");
  });
  const gateway = await createQueuedPreviewGatewayTestServer(
    [
      { id: "req_fail", method: "GET", path: "/fail" },
      { id: "req_ok", method: "GET", path: "/ok" },
    ],
    { expectedControlAuth: "bearer" },
  );
  const plan = createPreviewGatewayPlan(
    {
      localUrl: `http://localhost:${app.port}`,
      host: "localhost",
      port: app.port,
      source: "port",
    },
    { gatewayUrl: gateway.url, name: "request-isolation" },
  );

  try {
    await runPreviewGateway(plan, {
      // The second request must start after the gateway receives the failure.
      maxConcurrentRequests: 1,
      maxRequests: 2,
      pollTimeoutMs: 10,
      localProbeIntervalMs: 1_000,
    });

    assert.equal(failureReported, "req_fail");
    assert.deepEqual(
      gateway.responses.map(({ requestId, response }) => [requestId, response.status]),
      [
        ["req_fail", 502],
        ["req_ok", 200],
      ],
    );
  } finally {
    await app.close();
    await gateway.close();
  }
});

test("aborts local gateway work after a public cancellation", async () => {
  let markSlowClosed;
  const slowClosed = new Promise((resolve) => {
    markSlowClosed = resolve;
  });
  const app = await createTestServer((req, res) => {
    if (req.url === "/slow") {
      res.once("close", markSlowClosed);
      return;
    }
    res.end("ok");
  });
  const gateway = await createQueuedPreviewGatewayTestServer(
    [
      { id: "req_cancel", method: "GET", path: "/slow" },
      { id: "req_cancel", method: "GET", path: "/slow", cancelled: true },
      { id: "req_ok", method: "GET", path: "/ok" },
    ],
    { pollDelayMs: 20 },
  );
  const plan = createPreviewGatewayPlan(
    {
      localUrl: `http://localhost:${app.port}`,
      host: "localhost",
      port: app.port,
      source: "port",
    },
    { gatewayUrl: gateway.url, name: "request-cancellation" },
  );

  try {
    await runPreviewGateway(plan, {
      maxRequests: 1,
      pollTimeoutMs: 10,
      localProbeIntervalMs: 1_000,
    });
    await Promise.race([
      slowClosed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("cancelled local request remained active")), 500),
      ),
    ]);
    assert.deepEqual(
      gateway.responses.map(({ requestId, response }) => [requestId, response.status]),
      [["req_ok", 200]],
    );
  } finally {
    await app.close();
    await gateway.close();
  }
});

test("watches the local target without sending it requests or closing on a stalled page", async () => {
  // Each liveness check used to GET the app's root: it rendered the page every two seconds,
  // showed up in the app's analytics, and ended the preview when the page took over a second.
  const app = await createWatchedTestServer();
  const gateway = await createPreviewGatewayTestServer();
  const plan = createPreviewGatewayPlan(
    {
      localUrl: `http://localhost:${app.port}`,
      host: "localhost",
      port: app.port,
      source: "port",
    },
    { gatewayUrl: gateway.url, name: "quiet-probe" },
  );

  try {
    const preview = runPreviewGateway(plan, {
      pollTimeoutMs: 25,
      localProbeIntervalMs: 20,
      localProbeTimeoutMs: 50,
    });

    await gateway.waitForSession();
    await Promise.race([
      app.waitForConnections(5),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("the preview stopped watching the local target")), 2000),
      ),
    ]);
    assert.deepEqual(app.requests, []);
    assert.deepEqual(gateway.deletedSessions, []);

    await app.close();
    await Promise.race([
      preview,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("preview did not stop after local target closed")), 1000),
      ),
    ]);
  } finally {
    await app.close().catch(() => undefined);
    await gateway.close();
  }
});

test("falls back to gateway polling while the hosted native relay is unavailable", async () => {
  const app = await createTestServer();
  const gateway = await createPreviewGatewayTestServer();
  const previousRelay = process.env.FARM_PREVIEW_RELAY_URL;
  const previousToken = process.env.FARM_PREVIEW_RELAY_TOKEN;
  process.env.FARM_PREVIEW_RELAY_URL = "ws://127.0.0.1:1/agent";
  process.env.FARM_PREVIEW_RELAY_TOKEN = "do-not-expose-fallback-relay-token";

  try {
    const preview = previewFarm({
      port: app.port,
      gatewayUrl: gateway.url,
      name: "fallback-check",
      timeoutMs: 1000,
    });

    await gateway.waitForSession();
    await app.close();

    const result = await Promise.race([
      preview,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("fallback preview did not stop")), 4000),
      ),
    ]);

    assert.equal(result.session.id, "sess_watch");
    assert.equal("relayToken" in result.plan, false);
    assert.equal("token" in result.session, false);
    assert.ok(!JSON.stringify(result).includes("token_watch"));
    assert.ok(!JSON.stringify(result).includes("do-not-expose-fallback-relay-token"));
    assert.equal(gateway.deletedSessions.length, 1);
  } finally {
    restoreEnv("FARM_PREVIEW_RELAY_URL", previousRelay);
    restoreEnv("FARM_PREVIEW_RELAY_TOKEN", previousToken);
    await app.close().catch(() => undefined);
    await gateway.close();
  }
});

test(
  "falls back after an unexpected native exit even when the grant appears near expiry",
  { skip: !nativeTunnel },
  async () => {
    const app = await createTestServer();
    const gateway = await createPreviewGatewayTestServer({ grantExpiresInMs: 1000 });
    const previousToken = process.env.FARM_PREVIEW_TOKEN;
    process.env.FARM_PREVIEW_TOKEN = "account-token";
    nativeTunnelRuntimeOverride = {
      async startPreviewAgent() {
        return {
          sessionId: "near-expiry-native-session",
          publicUrl: "https://near-expiry.preview.farmjs.dev",
        };
      },
      async stopPreviewAgent() {
        return true;
      },
      async waitPreviewAgentExit() {
        return {};
      },
    };

    try {
      const preview = previewFarm({
        provider: "farm",
        port: app.port,
        gatewayUrl: gateway.url,
        name: "near-expiry",
        timeoutMs: 1000,
      });

      await gateway.waitForSession();
      await app.close();

      const result = await Promise.race([
        preview,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("near-expiry fallback did not stop")), 4000),
        ),
      ]);

      assert.equal(result.session.id, "sess_watch");
      assert.equal(gateway.deletedSessions.length, 1);
    } finally {
      nativeTunnelRuntimeOverride = undefined;
      restoreEnv("FARM_PREVIEW_TOKEN", previousToken);
      await app.close().catch(() => undefined);
      await gateway.close();
    }
  },
);

test("uses query credentials advertised by the polling gateway", async () => {
  const app = await createTestServer((_req, res) => {
    res.statusCode = 201;
    res.end("legacy-ok");
  });
  const gateway = await createQueuedPreviewGatewayTestServer(
    [{ id: "req_legacy", method: "GET", path: "/legacy", headers: {} }],
    { advertisedControlAuth: "query", expectedControlAuth: "query" },
  );
  const plan = createPreviewGatewayPlan(
    {
      localUrl: `http://localhost:${app.port}`,
      host: "localhost",
      port: app.port,
      source: "port",
    },
    { gatewayUrl: gateway.url, name: "legacy-auth" },
  );
  const runtime = {
    fetch,
    async openBrowser() {
      return false;
    },
    async wait() {},
    credentials: {
      async get() {},
      async set() {},
      async delete() {},
    },
    async promptDuration() {},
  };

  try {
    const authorized = await authorizePreviewGatewayPlan(plan, { runtime });
    assert.equal(authorized.controlAuth, "query");
    assert.deepEqual(gateway.configRequests, ["/api/auth/config"]);
    await runPreviewGateway(authorized, {
      maxRequests: 1,
      pollTimeoutMs: 10,
      localProbeIntervalMs: 1_000,
    });
    assert.deepEqual(
      gateway.responses.map(({ requestId, response }) => [requestId, response.status]),
      [["req_legacy", 201]],
    );
    assert.deepEqual(
      new Set(gateway.controlRequests),
      new Set([
        "GET /api/sessions/sess_queue/requests",
        "POST /api/sessions/sess_queue/responses/req_legacy",
        "DELETE /api/sessions/sess_queue",
      ]),
    );
  } finally {
    await app.close();
    await gateway.close();
  }
});

test("runs farm preview dry-run through the managed gateway by default", async () => {
  const server = await createTestServer();

  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        cliBin,
        "preview",
        "--port",
        String(server.port),
        "--name",
        "checkout-test",
        "--gateway",
        "https://preview.farmjs.dev",
        "--expires",
        "2h",
        "--dry-run",
      ],
      {
        env: {
          ...process.env,
          FARM_PREVIEW_PROVIDER: "",
          FARM_PREVIEW_TUNNEL_COMMAND: "",
        },
      },
    );

    assert.match(stdout, /Creating public preview/);
    assert.match(stdout, /Gateway: https:\/\/preview\.farmjs\.dev/);
    assert.match(stdout, new RegExp(`Local:\\s+http://localhost:${server.port}`));
    assert.match(stdout, /checkout-test\.preview\.farmjs\.dev/);
    assert.match(stdout, /Expires: after 2h/);
    assert.match(stdout, /gateway dry run completed/i);
  } finally {
    await server.close();
  }
});

test("runs farm preview dry-run through the CLI", async () => {
  const server = await createTestServer();

  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [cliBin, "preview", "--port", String(server.port), "--name", "checkout-test", "--dry-run"],
      {
        env: {
          ...process.env,
          FARM_PREVIEW_TUNNEL_COMMAND:
            "farm-preview-agent tunnel --url {url} --hostname {hostname}",
        },
      },
    );

    assert.match(stdout, /Creating public preview/);
    assert.match(stdout, new RegExp(`Local:\\s+http://localhost:${server.port}`));
    assert.match(stdout, /farm-preview-agent tunnel/);
    assert.match(stdout, /checkout-test\.preview\.farmjs\.dev/);
    assert.match(stdout, /dry run completed/i);
  } finally {
    await server.close();
  }
});

test("farm preview --no-probe skips the reachability check for an explicit port", async () => {
  // Nothing listens here, so a probe would fail with "No running Farm app was found".
  const { port, close } = await createTestServer();
  await close();

  const { stdout } = await execFileAsync(
    process.execPath,
    [cliBin, "preview", "--port", String(port), "--no-probe", "--dry-run"],
    {
      env: {
        ...process.env,
        FARM_PREVIEW_HOST: "",
        FARM_PREVIEW_TUNNEL_COMMAND: "farm-preview-agent tunnel --url {url}",
      },
    },
  );

  assert.match(stdout, new RegExp(`Local:\\s+http://localhost:${port}`));
  assert.match(stdout, /dry run completed/i);
});

test("farm preview uses FARM_PREVIEW_HOST unless --host is passed", async () => {
  const server = await createTestServer();
  const run = (...args) =>
    execFileAsync(
      process.execPath,
      [cliBin, "preview", "--port", String(server.port), ...args, "--dry-run"],
      {
        env: {
          ...process.env,
          FARM_PREVIEW_HOST: "127.0.0.1",
          FARM_PREVIEW_TUNNEL_COMMAND: "farm-preview-agent tunnel --url {url}",
        },
      },
    );

  try {
    assert.match(
      (await run()).stdout,
      new RegExp(`Local:\\s+http://127\\.0\\.0\\.1:${server.port}`),
    );
    assert.match(
      (await run("--host", "localhost")).stdout,
      new RegExp(`Local:\\s+http://localhost:${server.port}`),
    );
  } finally {
    await server.close();
  }
});

test("local providers reach the app through a proxy that marks preview requests", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "farm-preview-local-proxy-"));
  const resultFile = path.join(dir, "result.json");
  const script = path.join(dir, "tunnel.cjs");
  // A stand-in tunnel: it sends visitor requests to the URL farm preview gave it, including ones
  // that try to forge or strip the marker, opens an HMR-style upgrade, then reports a public URL.
  await fs.writeFile(
    script,
    `const http = require("node:http");
const fs = require("node:fs");
const [url, port] = process.argv.slice(2);
const send = (path, headers = {}) => new Promise((resolve, reject) => {
  const request = http.request(new URL(path, url), { headers }, (response) => {
    let body = "";
    response.on("data", (chunk) => (body += chunk));
    response.on("end", () => resolve(JSON.parse(body)));
  });
  request.on("error", reject);
  request.end();
});
const upgrade = () => new Promise((resolve, reject) => {
  const request = http.request(new URL("/hmr", url), {
    headers: { connection: "Upgrade", upgrade: "websocket", "x-farm-preview": "forged" },
  });
  request.on("upgrade", (_response, socket) => {
    socket.once("data", (data) => { resolve(String(data)); socket.destroy(); });
    socket.write("ping");
  });
  request.on("error", reject);
  request.end();
});
(async () => {
  const result = { url, port, envUrl: process.env.FARM_PREVIEW_LOCAL_URL };
  result.plain = await send("/plain");
  result.forged = await send("/forged", { "x-farm-preview": "forged" });
  result.nominated = await send("/nominated", { connection: "x-farm-preview", "x-farm-preview": "" });
  result.upgrade = await upgrade();
  fs.writeFileSync(process.env.FARM_TEST_RESULT_FILE, JSON.stringify(result));
  process.stdout.write("tunnel ready at https://marked-preview.example.test\\n");
})().catch((error) => { console.error(error); process.exit(1); });
`,
  );
  const app = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        marker: req.headers["x-farm-preview"] ?? null,
        connection: req.headers.connection ?? null,
      }),
    );
  });
  app.on("upgrade", (req, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
    socket.once("data", (data) => socket.end(`marker=${req.headers["x-farm-preview"]};${data}`));
  });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  const appPort = app.address().port;

  const previous = {
    command: process.env.FARM_PREVIEW_TUNNEL_COMMAND,
    resultFile: process.env.FARM_TEST_RESULT_FILE,
  };
  process.env.FARM_PREVIEW_TUNNEL_COMMAND = `${JSON.stringify(process.execPath)} ${JSON.stringify(script)} {url} {port}`;
  process.env.FARM_TEST_RESULT_FILE = resultFile;
  try {
    const preview = await previewFarm({
      root: dir,
      provider: "local",
      url: `http://127.0.0.1:${appPort}`,
      timeoutMs: 10_000,
    });
    assert.equal(preview.publicUrl, "https://marked-preview.example.test");
    const result = JSON.parse(await fs.readFile(resultFile, "utf8"));

    // The tunnel targets the proxy, never the app port directly.
    assert.notEqual(Number(result.port), appPort);
    assert.equal(result.url, `http://127.0.0.1:${result.port}`);
    assert.equal(result.envUrl, result.url);
    assert.equal(preview.plan.target.port, Number(result.port));
    assert.equal(preview.target.port, appPort);

    // Every request carries the marker; a visitor's value is replaced, and naming the marker in
    // Connection cannot get it dropped on the way to the dev server.
    assert.equal(result.plain.marker, "1");
    assert.equal(result.forged.marker, "1");
    assert.equal(result.nominated.marker, "1");
    assert.doesNotMatch(String(result.nominated.connection), /x-farm-preview/);
    assert.equal(result.upgrade, "marker=1;ping");

    // The proxy stops with the tunnel.
    await assert.rejects(fetch(`http://127.0.0.1:${result.port}/`));
  } finally {
    restoreEnv("FARM_PREVIEW_TUNNEL_COMMAND", previous.command);
    restoreEnv("FARM_TEST_RESULT_FILE", previous.resultFile);
    await new Promise((resolve) => app.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function createTestServer(handler) {
  const server = createServer(
    handler ||
      ((_req, res) => {
        res.statusCode = 200;
        res.end("ok");
      }),
  );

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address === "object");

  return {
    port: address.port,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function createWatchedTestServer() {
  const requests = [];
  const waiters = [];
  let connections = 0;
  // Never answers, like a page stuck rendering.
  const server = createServer((req) => {
    requests.push(req.url);
  });
  server.on("connection", () => {
    connections += 1;
    for (const waiter of waiters) if (connections >= waiter.count) waiter.resolve();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");

  return {
    port: address.port,
    requests,
    waitForConnections: (count) =>
      connections >= count
        ? Promise.resolve()
        : new Promise((resolve) => waiters.push({ count, resolve })),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

async function createPreviewGatewayTestServer(options = {}) {
  let resolveSession;
  const sessionReady = new Promise((resolve) => {
    resolveSession = resolve;
  });
  const deletedSessions = [];

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");

    if (req.method === "GET" && url.pathname === "/api/auth/config" && options.grantExpiresInMs) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          enabled: true,
          provider: "github",
          clientId: "test-client",
          defaultSessionTtlMs: 30 * 60_000,
          maxSessionTtlMs: 24 * 60 * 60_000,
        }),
      );
      return;
    }

    if (
      req.method === "POST" &&
      url.pathname === "/api/tunnel/grants" &&
      options.grantExpiresInMs
    ) {
      await readRequestBody(req);
      assert.equal(req.headers.authorization, "Bearer account-token");
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          token: "near-expiry-grant",
          expiresAt: Date.now() + options.grantExpiresInMs,
        }),
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/sessions") {
      await readRequestBody(req);
      resolveSession();
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id: "sess_watch",
          name: "watch-check",
          token: "token_watch",
          publicUrl: "https://watch-check.preview.farmjs.dev",
        }),
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/sessions/sess_watch/requests") {
      await new Promise((resolve) => setTimeout(resolve, 10));
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === "DELETE" && url.pathname === "/api/sessions/sess_watch") {
      deletedSessions.push("sess_watch");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address === "object");

  return {
    url: `http://localhost:${address.port}`,
    deletedSessions,
    waitForSession: () => sessionReady,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function createQueuedPreviewGatewayTestServer(requests, options = {}) {
  const queued = [...requests];
  const responses = [];
  const configRequests = [];
  const controlRequests = [];
  const server = await createTestServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");

    if (
      req.method === "GET" &&
      url.pathname === "/api/auth/config" &&
      options.advertisedControlAuth
    ) {
      configRequests.push(url.pathname);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          enabled: false,
          controlAuth: options.advertisedControlAuth,
          defaultSessionTtlMs: 30 * 60 * 1000,
          maxSessionTtlMs: 30 * 60 * 1000,
        }),
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/sessions") {
      await readRequestBody(req);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id: "sess_queue",
          name: "request-isolation",
          token: "token_queue",
          publicUrl: "https://request-isolation.preview.farmjs.dev",
        }),
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/sessions/sess_queue/requests") {
      assertGatewayControlAuth(req, url, options.expectedControlAuth, "token_queue");
      controlRequests.push(`${req.method} ${url.pathname}`);
      if (options.pollDelayMs)
        await new Promise((resolve) => setTimeout(resolve, options.pollDelayMs));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ requests: queued.length ? [queued.shift()] : [] }));
      return;
    }

    if (req.method === "POST" && url.pathname.startsWith("/api/sessions/sess_queue/responses/")) {
      assertGatewayControlAuth(req, url, options.expectedControlAuth, "token_queue");
      controlRequests.push(`${req.method} ${url.pathname}`);
      responses.push({
        requestId: url.pathname.split("/").pop(),
        response: JSON.parse(await readRequestBody(req)),
      });
      res.end("ok");
      return;
    }

    if (req.method === "DELETE" && url.pathname === "/api/sessions/sess_queue") {
      assertGatewayControlAuth(req, url, options.expectedControlAuth, "token_queue");
      controlRequests.push(`${req.method} ${url.pathname}`);
      res.end("ok");
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  return {
    url: `http://localhost:${server.port}`,
    configRequests,
    controlRequests,
    responses,
    close: server.close,
  };
}

function assertGatewayControlAuth(req, url, expected, token) {
  if (!expected) return;
  if (expected === "query") {
    assert.equal(url.searchParams.get("token"), token);
    assert.equal(req.headers.authorization, undefined);
    return;
  }
  assert.equal(url.searchParams.get("token"), null);
  assert.equal(req.headers.authorization, `Bearer ${token}`);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function restoreEnv(key, previous) {
  if (previous === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = previous;
  }
}

test("terminates the tunnel process when the preview URL times out", async () => {
  const pidFile = path.join(
    await fs.mkdtemp(path.join(os.tmpdir(), "farm-preview-timeout-")),
    "child.pid",
  );
  // A tunnel that starts, prints something that is not a URL, and then hangs.
  const script =
    "require('node:fs').writeFileSync(process.env.FARM_TEST_PID_FILE, String(process.pid));" +
    "process.stdout.write('starting tunnel\\n');" +
    "setInterval(() => {}, 1000);";

  const plan = {
    command: process.execPath,
    args: ["-e", script],
    target: { localUrl: "http://127.0.0.1:3000", host: "127.0.0.1", port: 3000, source: "port" },
    requestedName: "timeout-preview",
    requestedHostname: "timeout-preview.preview.farmjs.dev",
  };

  const previousPidFile = process.env.FARM_TEST_PID_FILE;
  process.env.FARM_TEST_PID_FILE = pidFile;
  try {
    await assert.rejects(runPreviewTunnel(plan, 300), /Timed out waiting for the preview URL/);

    const pid = Number(await fs.readFile(pidFile, "utf8"));
    assert.ok(Number.isInteger(pid) && pid > 0, "the tunnel child should have recorded its pid");

    // The child must not outlive the command that spawned it.
    let alive = true;
    for (let attempt = 0; attempt < 40 && alive; attempt += 1) {
      try {
        process.kill(pid, 0);
        await new Promise((resolve) => setTimeout(resolve, 50));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, "the tunnel process should be terminated after the timeout");
  } finally {
    if (previousPidFile === undefined) delete process.env.FARM_TEST_PID_FILE;
    else process.env.FARM_TEST_PID_FILE = previousPidFile;
  }
});

test("ignores vendor documentation URLs before a built-in tunnel is ready", async () => {
  const script =
    "process.stdout.write('Learn more: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/\\n');" +
    "setTimeout(() => {" +
    "  process.stdout.write('tunnel ready at https://actual-preview.trycloudflare.com\\n');" +
    "}, 50);";

  const plan = {
    command: process.execPath,
    args: ["-e", script],
    provider: "cloudflared",
    target: { localUrl: "http://127.0.0.1:3000", host: "127.0.0.1", port: 3000, source: "port" },
    requestedName: "actual-preview",
    requestedHostname: "actual-preview.preview.farmjs.dev",
  };

  const publicUrl = await runPreviewTunnel(plan, 2_000);
  assert.equal(publicUrl, "https://actual-preview.trycloudflare.com");
});

test(
  "reads tunnel output that arrives after the tunnel process exits",
  // The grandchild reproduction relies on POSIX pipe inheritance; on Windows
  // the noisy-prologue test below covers the same "exit"-before-drain race.
  { skip: process.platform === "win32" },
  async () => {
    // A launcher can exit while the process it started still holds stdout, so
    // the URL lands in output that arrives after the "exit" event.
    const announce =
      "setTimeout(() => process.stdout.write('tunnel ready at https://late-preview.trycloudflare.com\\n'), 100);";
    const script =
      "const { spawn } = require('node:child_process');" +
      `spawn(process.execPath, ['-e', ${JSON.stringify(announce)}], { stdio: ['ignore', 'inherit', 'inherit'] });` +
      "process.exit(0);";

    const plan = {
      command: process.execPath,
      args: ["-e", script],
      target: { localUrl: "http://127.0.0.1:3000", host: "127.0.0.1", port: 3000, source: "port" },
      requestedName: "late-preview",
      requestedHostname: "late-preview.preview.farmjs.dev",
    };

    const publicUrl = await runPreviewTunnel(plan, 10_000);
    assert.equal(publicUrl, "https://late-preview.trycloudflare.com");
  },
);

test("finds the preview URL after a noisy tunnel prologue", async () => {
  // The scan buffer is bounded, so a tunnel that prints a lot before announcing
  // its URL must still be matched - including when the URL lands in a later
  // chunk than the noise.
  const script =
    "for (let i = 0; i < 4000; i += 1) process.stdout.write('warming up the tunnel ' + i + '\\n');" +
    "setTimeout(() => {" +
    "  process.stdout.write('tunnel ready at https://noisy-preview.trycloudflare.com\\n');" +
    "  setInterval(() => {}, 1000).unref();" +
    "}, 50);";

  const plan = {
    command: process.execPath,
    args: ["-e", script],
    target: { localUrl: "http://127.0.0.1:3000", host: "127.0.0.1", port: 3000, source: "port" },
    requestedName: "noisy-preview",
    requestedHostname: "noisy-preview.preview.farmjs.dev",
  };

  const publicUrl = await runPreviewTunnel(plan, 10_000);
  assert.equal(publicUrl, "https://noisy-preview.trycloudflare.com");
});

/** A local target whose port was just released, so nothing accepts connections on it. */
async function closedLocalTarget() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return { localUrl: `http://127.0.0.1:${port}`, host: "127.0.0.1", port, source: "port" };
}

/** A local target that accepts connections until the test ends. */
async function listeningLocalTarget(t) {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  return { localUrl: `http://127.0.0.1:${port}`, host: "127.0.0.1", port, source: "port" };
}
