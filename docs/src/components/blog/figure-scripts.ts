// Scripted figures for the launch post. They illustrate what happens (services, apps, clients, and
// the requests between them) rather than repeating the code blocks next to them. Each script is a
// pure function of time: the server renders its final frame and the client player replays it.

import { siExpress, siFastify, siHono, siNestjs, siNodedotjs } from "simple-icons";

export type FigureKind =
  | "integration"
  | "agents"
  | "webmcp"
  | "preview"
  | "runtimes"
  | "mcp-code"
  | "webmcp-code"
  | "agents-code"
  | "viby"
  | "agents-flow"
  | "agents-flow-stacked"
  | "agents-deploy"
  | "agents-connect"
  | "agents-site"
  | "agents-observe"
  | "landing-markdown"
  | "landing-strata"
  | "landing-backends"
  | "landing-mobile"
  | "agent-layers"
  | "agent-authorize"
  | "ast-native"
  | "mobile-arch"
  | "agent-scan"
  | "renderer-seams"
  | "checkout-order"
  | "polyroute"
  | "polyroute-languages"
  | "islands-flight"
  | "compiler-click"
  | "durable-refund"
  | "server-fn-tool"
  | "agent-website"
  | "compiler-swap"
  | "one-app"
  | "mcpfs-mount"
  | "mini-readers";
export type IconKey =
  | "stripe"
  | "cloudflare"
  | "eve"
  | "farm"
  | "agent"
  | "phone"
  | "browser"
  | "relay"
  | "chat"
  | "tool"
  | "page"
  | "globe"
  | "react"
  | "sheet"
  | "key";

export interface WireFrame {
  /** 0..1 how much of the connector is drawn. */
  draw: number;
  /** Position of the travelling pulse along the connector, 0..1, when one is in flight. */
  pulse?: number;
  /** 0..1 flash on the endpoint a pulse just reached ("a" is the path start, "b" the end). */
  flashA?: number;
  flashB?: number;
  /** An inactive route stays visible but recedes. */
  dim?: boolean;
}

export type PanelState = "hot" | "on" | "dim";

export interface FigureFrame {
  slots: Record<string, string>;
  wires: Record<string, WireFrame>;
  states?: Record<string, PanelState | undefined>;
}

export interface PanelSpec {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** App panels get a header; code panels put the title in the border; nodes show an icon. */
  title?: string;
  code?: boolean;
  icon?: IconKey;
  label?: string;
  sub?: string;
  /** Workflow step: icon tile, small kicker, title, and a status the player writes on the right. */
  flow?: boolean;
  kicker?: string;
  /** Logos with short names shown as the step's title instead of `label`. */
  badges?: [IconKey, string][];
}

/** Where a figure's panels and connectors sit on a stage of a given size. */
export interface FigureGeometry {
  stage: { w: number; h: number };
  panels: PanelSpec[];
  wires: Record<string, [number, number][]>;
}

export interface FigureSpec {
  /** A single-column layout of the same panels and connectors for phones (the post only). */
  narrow?: FigureGeometry;
  duration: number;
  /** Stage size in figure units; defaults to STAGE. Compact figures fit small landing cards. */
  stage?: { w: number; h: number };
  /** The complete code behind the figure; offered to copy and to screen readers. */
  source?: string;
  /** The figure shows a commented excerpt of `source`, so Copy takes the whole file. */
  excerpt?: boolean;
  label: string;
  panels: PanelSpec[];
  wires: Record<string, [number, number][]>;
  frame: (t: number) => FigureFrame;
}

// Stage coordinates; panels and connectors share this space so they stay aligned at any width.
export const STAGE = { w: 760, h: 400 };

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const prog = (t: number, at: number, d: number) => clamp((t - at) / d);
const ease = (p: number) => 1 - (1 - clamp(p)) ** 3;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const typed = (s: string, t: number, at: number, cps: number) =>
  s.slice(0, Math.max(0, Math.floor((t - at) * cps)));
/** Fades an element in by writing its opacity onto its own opening tag. */
const shown = (html: string, t: number, at: number) =>
  t < at
    ? ""
    : html.replace(/^<span /, `<span style="opacity:${ease(prog(t, at, 0.25)).toFixed(3)}" `);
const spinner = (t: number) => "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[Math.floor(t * 14) % 10];
const PULSE = 0.42;
const caret = '<span class="bf-caret"></span>';
const fade = (html: string, t: number, at: number) =>
  t < at ? "" : `<span style="opacity:${ease(prog(t, at, 0.25)).toFixed(3)}">${html}</span>`;
const hl = (s: string) =>
  esc(s)
    .replace(/("[^"]*"?|`[^`]*`?)/g, '<span class="bf-s">$1</span>')
    .replace(
      /\b(import|export|default|from|const|async|await|return|function|if|throw|new|type)\b/g,
      '<span class="bf-k">$1</span>',
    );
const mark = (n: number, t: number, at: number) =>
  t < at
    ? ""
    : `<span class="bf-mark" style="opacity:${ease(prog(t, at, 0.2)).toFixed(3)}">${n}</span>`;
/** Renders verbatim code lines; `hot` lines get the edit highlight, `marks` add numbered callouts. */
function codeLines(
  lines: string[],
  t: number,
  opts: {
    hot?: (i: number) => boolean;
    marks?: Record<number, [number, number]>;
    typed?: Record<number, [number, number]>;
  } = {},
) {
  return lines
    .map((l, i) => {
      const ty = opts.typed?.[i];
      let html = hl(l);
      if (ty) {
        const [at, cps] = ty;
        const typing = t >= at - 0.3 && t < at + l.length / cps + 0.3;
        html = t < at - 0.3 ? "" : hl(typed(l, t, at, cps)) + (typing ? caret : "");
      }
      const m = opts.marks?.[i];
      if (m) html += mark(m[0], t, m[1]);
      return line(html, opts.hot?.(i) ? "bf-add" : "");
    })
    .join("");
}
const line = (html: string, cls = "") =>
  `<span class="bf-line${cls ? ` ${cls}` : ""}">${html || " "}</span>`;

function wire(
  t: number,
  drawAt: number,
  pulses: [number, boolean?][] = [],
  dim = false,
): WireFrame {
  const out: WireFrame = { draw: ease(prog(t, drawAt, 0.5)), dim };
  for (const [at, forward = true] of pulses) {
    if (t >= at && t < at + PULSE) out.pulse = forward ? (t - at) / PULSE : 1 - (t - at) / PULSE;
    const since = t - (at + PULSE);
    if (since >= 0 && since < 0.35) {
      const k = 1 - since / 0.35;
      if (forward) out.flashB = Math.max(out.flashB ?? 0, k);
      else out.flashA = Math.max(out.flashA ?? 0, k);
    }
  }
  return out;
}

/** A panel is "hot" briefly after a pulse lands on it. */
const hotAfter = (t: number, arrivals: number[]) =>
  arrivals.some((at) => t >= at + PULSE && t < at + PULSE + 0.45);

/* ---------- farm add integration stripe ---------- */

const integration: FigureSpec = {
  duration: 5.2,
  label:
    "farm add integration stripe creates the integration, updates config, and lists its environment",
  panels: [
    { id: "term", title: "Terminal", x: 0, y: 28, w: 450, h: 262, code: true },
    { id: "env", title: "Environment", x: 0, y: 318, w: 450, h: 82 },
    { id: "files", title: "Files", x: 490, y: 28, w: 270, h: 372 },
  ],
  wires: {
    run: [
      [450, 116],
      [490, 116],
    ],
    loop: [
      [330, 28],
      [330, 10],
      [640, 10],
      [640, 28],
    ],
    env: [
      [225, 290],
      [225, 318],
    ],
  },
  frame(t) {
    const cmd = "farm add integration stripe";
    const c0 = 0.35;
    const cDone = c0 + cmd.length / 22;
    const out = [
      ["Added stripe integration as appIntegrations.billing", cDone + 0.25, "bf-hi"],
      ["Created:", cDone + 0.45, "bf-dim"],
      ["  src/lib/integrations/stripe.ts", cDone + 0.6, ""],
      ["  src/lib/integrations.ts", cDone + 0.75, ""],
      ["Updated:", cDone + 0.95, "bf-dim"],
      ["  farm.config.ts", cDone + 1.1, ""],
      ["  package.json", cDone + 1.25, ""],
    ] as const;
    let term = line(
      `<span class="bf-dim">$ </span><span class="bf-hi">${esc(typed(cmd, t, c0, 22))}</span>${t >= c0 - 0.3 && t < cDone + 0.25 ? caret : ""}`,
    );
    for (const [text, at, cls] of out) term += t >= at ? line(fade(esc(text), t, at), cls) : "";

    // A file row lights when the pulse carrying it arrives.
    const files = [
      ["src/", 0, "", 0],
      ["lib/", 1, "", 0],
      ["integrations/", 2, "", 0],
      ["stripe.ts", 3, "A", cDone + 0.6],
      ["integrations.ts", 2, "A", cDone + 0.75],
      ["farm.config.ts", 0, "M", cDone + 1.1],
      ["package.json", 0, "M", cDone + 1.25],
    ] as const;
    const arrive = 0.42;
    const filesHtml = files
      .map(([name, depth, flag, at]) => {
        const shown = !flag || t >= at + arrive;
        const hot = flag && t >= at + arrive && t < at + arrive + 0.5;
        const folder = name.endsWith("/");
        return (
          `<span class="bf-file${hot ? " bf-hot" : ""}" style="padding-left:${depth * 1.1}em;opacity:${shown ? 1 : 0.28}">` +
          `<span class="bf-glyph">${folder ? "▸" : "·"}</span>${esc(name)}` +
          `<span class="bf-flag">${flag && shown ? flag : ""}</span></span>`
        );
      })
      .join("");

    const envAt = cDone + 1.55;
    const env = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]
      .map((key, i) => fade(`<span class="bf-env">${key}</span>`, t, envAt + 0.42 + i * 0.12))
      .join("");

    return {
      slots: { term, files: filesHtml, env },
      wires: {
        run: wire(t, 0.2, [[cDone + 0.6], [cDone + 0.75], [cDone + 1.1], [cDone + 1.25]]),
        loop: wire(t, 0.35, [[cDone + 0.25]]),
        env: wire(t, 0.5, [[envAt]]),
      },
    };
  },
};

/* ---------- one config line picks the runtime; the app's chat talks to it through tools ---------- */

// iMessage-style tail: filled like the bubble, stroked only on its outer curve, tucked over the corner.
const TAIL =
  '<svg class="bf-tail" viewBox="0 0 16 18" aria-hidden="true"><path class="bf-tail-fill" d="M7.5 2C7.5 10 5 14.5.8 17c4.2.6 8.7-.5 11.2-3.4h1.3V2z"/><path class="bf-tail-line" d="M7.5 2C7.5 10 5 14.5.8 17c4.2.6 8.7-.5 11.2-3"/></svg>';

function bubbles(
  t: number,
  at: number,
  ask: string,
  [tool, result]: [string, string],
  answer: string,
): { html: string; toolAt: number; done: number } {
  const toolAt = at + 0.55;
  const done = toolAt + 0.7;
  const words = answer.split(" ");
  const n = Math.floor(Math.max(0, t - done - 0.25) * 14);
  let html =
    t >= at ? shown(`<span class="bf-bubble bf-bubble--you">${esc(ask)}${TAIL}</span>`, t, at) : "";
  if (t >= toolAt) {
    const running = t < done;
    html += shown(
      `<span class="bf-tool"><span class="bf-tool-name">${esc(tool)}</span><span class="bf-tool-state">${running ? spinner(t) : "✓"}</span>${running ? "" : `<span class="bf-tool-result">${esc(result)}</span>`}</span>`,
      t,
      toolAt,
    );
  }
  if (t >= done + 0.15) {
    const body = n === 0 ? `<span class="bf-dim">…</span>` : esc(words.slice(0, n).join(" "));
    html += `<span class="bf-bubble">${body}${TAIL}</span>`;
  }
  return { html, toolAt, done };
}

const agents: FigureSpec = {
  duration: 8.2,
  label:
    "The app's chat runs on Eve, then on Cloudflare Agents after a one-line config change; each runtime answers by calling a tool",
  panels: [
    { id: "eve", x: 0, y: 44, w: 180, h: 120, icon: "eve", label: "Eve", sub: "/eve" },
    {
      id: "cf",
      x: 0,
      y: 236,
      w: 180,
      h: 120,
      icon: "cloudflare",
      label: "Cloudflare Agents",
      sub: "one Worker",
    },
    { id: "chat", x: 260, y: 28, w: 500, h: 372, title: "Your app · /support" },
  ],
  wires: {
    eve: [
      [180, 104],
      [220, 104],
      [220, 214],
      [260, 214],
    ],
    cf: [
      [180, 296],
      [220, 296],
      [220, 214],
      [260, 214],
    ],
  },
  frame(t) {
    const swap = 3.7;
    const onCf = t >= swap;
    const one = bubbles(
      t,
      0.6,
      "Why is checkout failing?",
      ["inspect_route", "500 · missing STRIPE_SECRET_KEY"],
      "The Stripe key isn't set. Add it to .env and restart.",
    );
    const two = bubbles(
      t,
      swap + 0.7,
      "Does my state survive a deploy?",
      ["this.sql", "142 rows"],
      "Yes. Each agent is a Durable Object with its own SQLite storage.",
    );
    const chat = onCf
      ? `<span class="bf-note">Now on Cloudflare Agents</span>${two.html}`
      : `<span class="bf-stack" style="opacity:${(1 - prog(t, swap - 0.3, 0.3)).toFixed(3)}">${one.html}</span>`;
    return {
      slots: {
        chat: `<span class="bf-stack">${chat}</span>`,
        "chat:meta": onCf ? "cfAgent()" : "eve()",
      },
      wires: {
        eve: wire(t, 0.2, [[one.toolAt, false], [one.done - PULSE]], onCf),
        cf: wire(t, 0.3, [[swap - 0.05, false], [two.toolAt, false], [two.done - PULSE]], !onCf),
      },
      states: {
        eve: onCf ? "dim" : t >= one.toolAt && t < one.done + 0.2 ? "hot" : "on",
        cf: onCf ? (t >= two.toolAt && t < two.done + 0.2 ? "hot" : "on") : "dim",
      },
    };
  },
};

/* ---------- WebMCP: the page offers a tool, the browser's agent uses it ---------- */

const PRODUCTS = ["Keyboard", "Desk mat", "USB-C hub", "Keycaps", "Monitor arm", "Wrist rest"];

const webmcp: FigureSpec = {
  duration: 5.8,
  label:
    "The page registers a search tool; the browser's agent calls it and the page filters its products",
  panels: [
    { id: "agent", x: 0, y: 140, w: 180, h: 120, icon: "agent", label: "Browser agent" },
    { id: "page", x: 260, y: 50, w: 500, h: 300, title: "/shop" },
  ],
  wires: {
    call: [
      [180, 200],
      [260, 200],
    ],
    loop: [
      [90, 140],
      [90, 24],
      [620, 24],
      [620, 50],
    ],
  },
  frame(t) {
    const register = 0.8;
    const call = 2.0;
    const result = call + 0.9;
    const filtered = ease(prog(t, result, 0.35));
    const grid = PRODUCTS.map((name) => {
      const hit = /key/i.test(name);
      return `<span class="bf-card${hit && filtered > 0.5 ? " bf-hot" : ""}" style="opacity:${hit ? 1 : (1 - 0.72 * filtered).toFixed(3)}"><span class="bf-ph"></span>${name}</span>`;
    }).join("");
    const tool =
      t >= register
        ? shown(
            `<span class="bf-tool bf-tool--tag"><span class="bf-tool-name">search_products</span><span class="bf-tool-state">registered</span></span>`,
            t,
            register,
          )
        : "";
    const agentBody =
      (t >= call - 0.3
        ? `<span class="bf-mini">${esc(typed('search("key")', t, call - 0.3, 26))}</span>`
        : "") +
      (t >= result + 0.45
        ? shown(`<span class="bf-mini bf-hi">2 results</span>`, t, result + 0.45)
        : "");
    return {
      slots: {
        page: `${tool}<span class="bf-grid">${grid}</span>`,
        agent: agentBody,
        "page:meta": t >= register ? "1 tool" : "",
      },
      wires: {
        call: wire(t, 0.2, [[register, false], [call], [result, false]]),
        loop: wire(t, 0.4, [[register + 0.2]]),
      },
      states: {
        agent:
          hotAfter(t, [register - 0.02]) || (t >= result + 0.4 && t < result + 0.9) ? "hot" : "on",
        page: hotAfter(t, [call]) ? "hot" : undefined,
      },
    };
  },
};

/* ---------- farm preview: the outside world reaches localhost through a public URL ---------- */

const preview: FigureSpec = {
  duration: 6.4,
  label:
    "farm preview gives the local app a public URL; a phone, a teammate, and a Stripe webhook reach localhost through the relay",
  panels: [
    { id: "local", x: 0, y: 150, w: 170, h: 100, icon: "farm", label: "localhost:3000" },
    { id: "relay", x: 220, y: 150, w: 280, h: 100, icon: "relay", label: "Public URL" },
    { id: "phone", x: 560, y: 30, w: 200, h: 100, icon: "phone", label: "Phone" },
    { id: "mate", x: 560, y: 150, w: 200, h: 100, icon: "browser", label: "Teammate" },
    { id: "hook", x: 560, y: 270, w: 200, h: 100, icon: "stripe", label: "Stripe webhook" },
  ],
  wires: {
    tunnel: [
      [170, 200],
      [220, 200],
    ],
    phone: [
      [500, 200],
      [530, 200],
      [530, 80],
      [560, 80],
    ],
    mate: [
      [500, 200],
      [560, 200],
    ],
    hook: [
      [500, 200],
      [530, 200],
      [530, 320],
      [560, 320],
    ],
  },
  frame(t) {
    const open = 0.9;
    const url = "checkout-test.preview.farmjs.dev";
    // Each request comes in from its client, crosses the tunnel to localhost, and the response returns.
    const reqs = [
      ["phone", 1.6, "200"],
      ["mate", 2.5, "200"],
      ["hook", 3.4, "200 · verified"],
    ] as const;
    const slots: Record<string, string> = {
      relay:
        t >= open
          ? shown(`<span class="bf-mini bf-hi">${url}</span>`, t, open)
          : `<span class="bf-mini bf-dim">opening tunnel ${spinner(t)}</span>`,
    };
    const wires: Record<string, WireFrame> = {};
    const states: Record<string, PanelState | undefined> = {};
    const tunnelPulses: [number, boolean?][] = [];
    for (const [id, at, status] of reqs) {
      const cross = at + PULSE;
      const back = cross + PULSE + 0.1;
      const home = back + PULSE;
      tunnelPulses.push([cross, false], [back]);
      wires[id] = wire(t, 0.4, [[at, false], [home]]);
      slots[id] =
        t >= home + PULSE
          ? shown(`<span class="bf-mini bf-hi">${status}</span>`, t, home + PULSE)
          : t >= at
            ? `<span class="bf-mini bf-dim">${spinner(t)}</span>`
            : "";
      states[id] = hotAfter(t, [home]) ? "hot" : undefined;
    }
    wires.tunnel = wire(t, 0.2, tunnelPulses);
    states.local = tunnelPulses.some(
      ([at, fwd]) => fwd === false && t >= at + PULSE && t < at + PULSE + 0.35,
    )
      ? "hot"
      : "on";
    states.relay = t >= open && t < open + 0.45 ? "hot" : undefined;
    return { slots, wires, states };
  },
};

/* ---------- code merged with what it does: the post shows these blocks inside the figures ---------- */

// Code and demo share the stage in equal halves. A figure shows a commented excerpt that fits its
// half; `source` keeps the complete file for Copy and screen readers.
const HALF = 360;
const DEMO_X = 400;
/** Vertical centre of line `i` in a code panel whose top edge is at `top` (0.88em code type). */
const codeY = (top: number, i: number) => top + 29 + i * 19;
const at = (lines: string[], text: string) => lines.findIndex((l) => l.includes(text));

const ROUTE_LINES: string[] = [
  "// src/app/api/projects/route.ts",
  'import { createEndpoint, type EndpointMiddlewareContext } from "@farm.js/core/api";',
  'import { z } from "zod";',
  'import { getSession } from "../../../lib/auth";',
  'import { listProjects } from "../../../lib/projects";',
  "",
  "async function requireProjectAccess({ request }: EndpointMiddlewareContext) {",
  "  const session = await getSession(request);",
  '  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });',
  '  if (!session.scopes.includes("projects:read")) {',
  '    return Response.json({ error: "Forbidden" }, { status: 403 });',
  "  }",
  "  return { userId: session.user.id };",
  "}",
  "",
  "export const GET = createEndpoint(",
  '  "/api/projects",',
  "  {",
  '    method: "GET",',
  '    query: z.object({ status: z.enum(["active", "planned"]).optional() }),',
  "    middleware: [requireProjectAccess],",
  "  },",
  "  async ({ query, context }) => ({",
  "    projects: await listProjects(context.userId, query.status),",
  "  }),",
  ");",
];
const ROUTE_VIEW: string[] = [
  "// src/app/api/projects/route.ts",
  "",
  "async function requireProjectAccess(ctx) {",
  "  // 401 without a session, 403 without the",
  "  // projects:read scope, else { userId }",
  "}",
  "",
  "export const GET = createEndpoint(",
  '  "/api/projects",',
  "  {",
  '    method: "GET",',
  "    query: z.object({",
  '      status: z.enum(["active", "planned"])',
  "        .optional(),",
  "    }),",
  "    middleware: [requireProjectAccess],",
  "  },",
  "  // HTTP requests and MCP calls both land here",
  "  async ({ query, context }) => ({",
  "    projects: await listProjects(",
  "      context.userId,",
  "      query.status,",
  "    ),",
  "  }),",
  ");",
];
const R_MW = at(ROUTE_VIEW, "async function");
const R_HANDLER = at(ROUTE_VIEW, "async ({ query");
const R_H = codeY(0, ROUTE_VIEW.length) - 10;
/** Vertical centre of line `i` in the MCP client log, below its header. */
const logY = (i: number) => 28 + 50 + i * 19;

const mcpCode: FigureSpec = {
  duration: 7.4,
  stage: { w: 760, h: 28 + R_H },
  source: ROUTE_LINES.join("\n"),
  excerpt: true,
  label:
    "An MCP client calls list_projects; the request runs the route's middleware and handler, then the projects come back",
  panels: [
    {
      id: "route",
      x: 0,
      y: 28,
      w: HALF,
      h: R_H,
      code: true,
      title: "route.ts",
    },
    { id: "client", x: DEMO_X, y: 28, w: HALF, h: R_H, title: "MCP client" },
  ],
  wires: {
    call: [
      [DEMO_X, logY(0)],
      [374, logY(0)],
      [374, codeY(28, R_MW)],
      [HALF, codeY(28, R_MW)],
    ],
    back: [
      [HALF, codeY(28, R_HANDLER)],
      [386, codeY(28, R_HANDLER)],
      [386, logY(8)],
      [DEMO_X, logY(8)],
    ],
  },
  frame(t) {
    const call = 0.9;
    const guard = call + PULSE;
    const handler = guard + 1.0;
    const reply = handler + 0.9;
    const middleware = (i: number) => i >= R_MW && i <= R_MW + 3;
    const handlerLines = (i: number) => i >= R_HANDLER && i <= R_HANDLER + 5;
    const route = codeLines(ROUTE_VIEW, t, {
      hot: (i) =>
        (t >= guard && t < handler && middleware(i)) ||
        (t >= handler && t < reply + 0.6 && handlerLines(i)),
      marks: { [R_MW]: [1, guard], [R_HANDLER]: [2, handler] },
    });
    // The client log is formatted like the code beside it: one JSON-RPC exchange, indented.
    const req = "tools/call list_projects";
    const sent = 0.2 + req.length / 40;
    const rows: [number, string][] = [
      [
        0,
        `<span class="bf-dim">→ </span><span class="bf-hi">${esc(typed(req, t, 0.2, 40))}</span>`,
      ],
      [sent, hl("{")],
      [sent, hl('  "status": "active"')],
      [sent, hl("}")],
      [sent, ""],
      [guard + 0.2, `<span class="bf-dim">✓ </span>requireProjectAccess`],
      [handler + 0.1, `<span class="bf-dim">✓ </span>handler`],
      [reply + PULSE, ""],
      [reply + PULSE, `<span class="bf-dim">← </span>200`],
      [reply + PULSE, hl("{")],
      [reply + PULSE, hl('  "projects": [')],
      [reply + PULSE, hl('    { "name": "Launch", "status": "active" }')],
      [reply + PULSE, hl("  ]")],
      [reply + PULSE, hl("}")],
    ];
    const log = rows
      .filter(([from]) => t >= from)
      .map(([from, html]) => (from > 0 && html ? line(fade(html, t, from)) : line(html)))
      .join("");
    return {
      slots: { route, client: log, "client:meta": "/api/mcp" },
      wires: { call: wire(t, 0.2, [[call]]), back: wire(t, 0.3, [[reply]]) },
      states: { client: hotAfter(t, [reply]) ? "hot" : undefined },
    };
  },
};

const WEBMCP_LINES: string[] = [
  "// src/components/projects-agent-tools.ts",
  '"use client";',
  "",
  'import { useEffect } from "react";',
  'import { defineWebMCPTool, registerWebMCPTool } from "@farm.js/webmcp/client";',
  'import { z } from "zod";',
  "",
  'const input = z.object({ status: z.enum(["active", "planned"]).optional() });',
  "const listProjects = defineWebMCPTool({",
  '  name: "list_projects",',
  '  description: "List the signed-in user\'s projects.",',
  "  inputSchema: z.toJSONSchema(input),",
  "  validate: input,",
  "  annotations: { readOnlyHint: true },",
  "  async execute({ status }, { signal }) {",
  '    const query = status ? `?status=${encodeURIComponent(status)}` : "";',
  "    const response = await fetch(`/api/projects${query}`, { signal });",
  "    if (!response.ok) throw new Error(`Project lookup failed: ${response.status}`);",
  "    return response.json();",
  "  },",
  "});",
  "",
  "export function ProjectsAgentTools() {",
  "  useEffect(() => registerWebMCPTool(listProjects), []);",
  "  return null;",
  "}",
];
const WEBMCP_VIEW: string[] = [
  "// src/components/projects-agent-tools.ts",
  '"use client";',
  "",
  "const listProjects = defineWebMCPTool({",
  '  name: "list_projects",',
  '  description: "List the user\'s projects.",',
  "  // + zod input schema and readOnlyHint",
  "  async execute({ status }, { signal }) {",
  "    // fetch /api/projects as the signed-in",
  "    // user; the server still checks access",
  "  },",
  "});",
  "",
  "export function ProjectsAgentTools() {",
  "  // the tool exists only while this is mounted",
  "  useEffect(() =>",
  "    registerWebMCPTool(listProjects), []);",
  "  return null;",
  "}",
];
const PROJECTS: [string, string][] = [
  ["Launch site", "active"],
  ["Docs refresh", "planned"],
  ["Billing", "active"],
];
const W_EXEC = at(WEBMCP_VIEW, "async execute");
const W_REG = at(WEBMCP_VIEW, "registerWebMCPTool(");
const W_H = codeY(0, WEBMCP_VIEW.length) - 10;
const PAGE_H = 170;
// The agent and the page sit in a row under the code, as in the post's original layout.
const W_ROW = 28 + W_H + 32;

const webmcpCode: FigureSpec = {
  duration: 7.6,
  stage: { w: 760, h: W_ROW + PAGE_H },
  source: WEBMCP_LINES.join("\n"),
  excerpt: true,
  label:
    "The component registers list_projects; the browser's agent calls it, execute fetches the projects, and the page shows the active ones",
  panels: [
    {
      id: "code",
      x: 0,
      y: 28,
      w: 760,
      h: W_H,
      code: true,
      title: "src/components/projects-agent-tools.ts",
    },
    { id: "agent", x: 0, y: W_ROW + 30, w: 200, h: 130, icon: "agent", label: "Browser agent" },
    { id: "page", x: 260, y: W_ROW, w: 500, h: PAGE_H, title: "/projects" },
  ],
  wires: {
    register: [
      [690, 28 + W_H],
      [690, W_ROW],
    ],
    execute: [
      [420, W_ROW],
      [420, 28 + W_H],
    ],
    call: [
      [200, W_ROW + 95],
      [260, W_ROW + 95],
    ],
  },
  frame(t) {
    const reg = 0.6;
    const call = 2.0;
    const run = call + PULSE + 0.15;
    const done = run + 1.1;
    const listed = done + PULSE + 0.2;
    const executeLines = (i: number) => i >= W_EXEC && i <= W_EXEC + 3;
    const code = codeLines(WEBMCP_VIEW, t, {
      hot: (i) =>
        (t >= reg - 0.2 && t < reg + 1.2 && (i === W_REG || i === W_REG - 1)) ||
        (t >= run && t < done + 0.3 && executeLines(i)),
      marks: { [W_REG]: [1, reg], [W_EXEC]: [2, run] },
    });
    const filtered = ease(prog(t, listed, 0.35));
    const rows = PROJECTS.map(([name, status]) => {
      const hit = status === "active";
      return `<span class="bf-row${hit && filtered > 0.5 ? " bf-hot" : ""}" style="opacity:${hit ? 1 : (1 - 0.7 * filtered).toFixed(3)}"><span class="bf-dot${hit && filtered > 0.5 ? " bf-dot--on" : ""}"></span>${name}<span class="bf-flag">${status}</span></span>`;
    }).join("");
    const agent =
      (t >= call - 0.4
        ? `<span class="bf-mini">${esc(typed('list_projects("active")', t, call - 0.4, 30))}</span>`
        : "") +
      (t >= listed + PULSE
        ? shown(`<span class="bf-mini bf-hi">2 projects</span>`, t, listed + PULSE)
        : "");
    return {
      slots: { code, page: rows, agent, "page:meta": t >= reg + PULSE ? "1 tool" : "" },
      wires: {
        register: wire(t, 0.2, [[reg]]),
        execute: wire(t, 0.3, [[run - PULSE + 0.1], [done, false]]),
        call: wire(t, 0.4, [[call], [listed, false]]),
      },
      states: {
        page: hotAfter(t, [reg]) ? "hot" : undefined,
        agent:
          (t >= call - 0.4 && t < call + 0.3) || (t >= listed + PULSE && t < listed + PULSE + 0.5)
            ? "hot"
            : "on",
      },
    };
  },
};

const EVE_LINES: string[] = [
  "// farm.config.ts — an Eve app",
  'import { defineConfig } from "@farm.js/core";',
  'import { eve } from "@farm.js/eve";',
  "",
  "export default defineConfig({",
  "  integrations: { agent: eve() },",
  "});",
];
const CF_LINES: string[] = [
  "// farm.config.ts — a Cloudflare Agents app",
  'import { defineConfig } from "@farm.js/core";',
  'import { cfAgent } from "@farm.js/cf-agent";',
  "",
  "export default defineConfig({",
  "  integrations: { agent: cfAgent() },",
  '  deploy: { preset: "cloudflare-module" },',
  "});",
];
const A_LINE = at(CF_LINES, "agent:");
const A_H = 250;

const agentsCode: FigureSpec = {
  duration: 8.8,
  stage: { w: 760, h: 28 + A_H },
  source: `${EVE_LINES.join("\n")}\n\n${CF_LINES.join("\n")}`,
  label:
    "The Eve config runs the chat on Eve; switching to the Cloudflare Agents config runs the same chat on Cloudflare, each answering through a tool",
  panels: [
    { id: "config", x: 0, y: 28, w: HALF, h: A_H, code: true, title: "farm.config.ts" },
    { id: "chat", x: DEMO_X, y: 28, w: HALF, h: A_H, title: "localhost:3000" },
  ],
  wires: {
    run: [
      [HALF, codeY(28, A_LINE)],
      [DEMO_X, codeY(28, A_LINE)],
    ],
    loop: [
      [180, 28],
      [180, 10],
      [DEMO_X + 180, 10],
      [DEMO_X + 180, 28],
    ],
  },
  frame(t) {
    const swap = 4.0;
    const onCf = t >= swap;
    const glitching = t >= swap - 0.35 && t < swap;
    const lines = onCf ? CF_LINES : EVE_LINES;
    const deployLine = at(CF_LINES, "deploy:");
    const noise = (l: string, k: number) =>
      [...l]
        .map((c, j) =>
          c !== " " && (j * 7 + k + Math.floor(t * 24)) % 5 === 0 ? "#*/01_"[(j + k) % 6] : c,
        )
        .join("");
    const shownLines = glitching
      ? EVE_LINES.map((l, i) => (i === 0 || i === 2 || i === A_LINE ? noise(l, i) : l))
      : lines;
    const config = codeLines(shownLines, t, {
      hot: (i) => i === A_LINE || (onCf && i === deployLine && t < swap + 1.4),
      marks: onCf ? { [A_LINE]: [2, swap + 0.3] } : { [A_LINE]: [1, 0.5] },
      typed: onCf ? { [deployLine]: [swap + 0.15, 45] } : undefined,
    });
    const one = bubbles(
      t,
      0.9,
      "Why is checkout failing?",
      ["inspect_route", "500 · no STRIPE_SECRET_KEY"],
      "The Stripe key isn't set. Add it to .env.",
    );
    const two = bubbles(
      t,
      swap + 0.9,
      "Does state survive a deploy?",
      ["this.sql", "142 rows"],
      "Yes. It's a Durable Object with SQLite storage.",
    );
    const chat = onCf
      ? `<span class="bf-note">Now on Cloudflare</span>${two.html}`
      : `<span class="bf-stack" style="opacity:${(1 - prog(t, swap - 0.3, 0.3)).toFixed(3)}">${one.html}</span>`;
    return {
      slots: {
        config,
        chat: `<span class="bf-stack">${chat}</span>`,
        "chat:meta": onCf ? "cfAgent()" : "eve()",
      },
      wires: {
        run: wire(t, 0.2, [[0.6], [swap + 0.35]]),
        loop: wire(t, 0.3, [
          [one.toolAt, false],
          [two.toolAt, false],
        ]),
      },
    };
  },
};

/* ---------- landing: the app's origin routes to each agent runtime ---------- */

const runtimes: FigureSpec = {
  duration: 4.4,
  stage: { w: 448, h: 280 },
  label:
    "Farm.js connects the app's origin to Eve on Vercel at /eve and to Cloudflare Agents on Workers at /agents",
  panels: [
    { id: "app", x: 0, y: 95, w: 132, h: 90, icon: "farm", label: "Your app", sub: "same origin" },
    { id: "eve", x: 288, y: 18, w: 160, h: 96, icon: "eve", label: "Eve", sub: "Vercel" },
    {
      id: "cf",
      x: 288,
      y: 166,
      w: 160,
      h: 96,
      icon: "cloudflare",
      label: "Cloudflare Agents",
      sub: "Workers",
    },
  ],
  wires: {
    eve: [
      [132, 140],
      [210, 140],
      [210, 66],
      [288, 66],
    ],
    cf: [
      [132, 140],
      [210, 140],
      [210, 214],
      [288, 214],
    ],
  },
  frame(t) {
    const toEve = 0.5;
    const toCf = 2.3;
    const route = (path: string, active: boolean) =>
      `<span class="bf-mini${active ? " bf-hi" : " bf-dim"}">${path}</span>`;
    const eveActive = t >= toEve && t < toEve + 2 * PULSE + 0.4;
    const cfActive = t >= toCf && t < toCf + 2 * PULSE + 0.4;
    return {
      slots: { eve: route("/eve/*", eveActive), cf: route("/agents/*", cfActive) },
      wires: {
        eve: wire(t, 0.1, [[toEve], [toEve + PULSE + 0.2, false]]),
        cf: wire(t, 0.2, [[toCf], [toCf + PULSE + 0.2, false]]),
      },
      states: {
        eve: hotAfter(t, [toEve]) ? "hot" : undefined,
        cf: hotAfter(t, [toCf]) ? "hot" : undefined,
        app: hotAfter(t, [toEve + PULSE + 0.2, toCf + PULSE + 0.2]) ? "hot" : undefined,
      },
    };
  },
};

/* ---------- landing: Viby, a vibe coding product built on Farm.js ---------- */

const VIBY_TOOLS: [string, string, string, string][] = [
  ["↳", "READ", "pricing.tsx", ""],
  ["✎", "WRITE", "pricing.tsx", "+84"],
  ["$", "SHELL", "farm build", "✓"],
];
const VIBY_VERSIONS: [string, string][] = [
  ["v1", "scaffold"],
  ["v2", "hero + nav"],
  ["v3", "pricing page"],
];
// Preview wireframe blocks as [left %, top %, width %, height %]; the fourth is the chosen plan.
const VIBY_BLOCKS: [number, number, number, number][] = [
  [0, 0, 100, 10],
  [0, 17, 60, 18],
  [0, 43, 31, 57],
  [34.5, 43, 31, 57],
  [69, 43, 31, 57],
];
const vrow = (html: string, cls = "") =>
  `<span class="bf-vrow${cls ? ` ${cls}` : ""}">${html}</span>`;

const viby: FigureSpec = {
  duration: 5.2,
  stage: { w: 440, h: 300 },
  label:
    "Viby takes a prompt in a durable chat, its tools read, write, and build the workspace, the result is saved as an immutable version, and the sandbox preview is ready",
  panels: [
    { id: "chat", x: 0, y: 0, w: 205, h: 128, title: "Chat" },
    { id: "versions", x: 235, y: 0, w: 205, h: 128, title: "Versions" },
    { id: "workspace", x: 0, y: 158, w: 205, h: 142, title: "Workspace" },
    { id: "preview", x: 235, y: 158, w: 205, h: 142, title: "Preview" },
  ],
  wires: {
    ask: [
      [102, 128],
      [102, 158],
    ],
    save: [
      [205, 240],
      [220, 240],
      [220, 143],
      [300, 143],
      [300, 128],
    ],
    ship: [
      [380, 128],
      [380, 158],
    ],
  },
  frame(t) {
    const ask = "Build a pricing page";
    const a0 = 0.35;
    const aDone = a0 + ask.length / 30;
    const p1 = aDone + 0.3;
    const p2 = p1 + 0.3 + VIBY_TOOLS.length * 0.18 + 0.05;
    const v3 = p2 + 0.35;
    const p3 = v3 + 0.15;
    const ready = p3 + 0.75;
    const chat =
      `<span class="bf-note">You</span>` +
      `<span class="bf-hi bf-vtext">${esc(typed(ask, t, a0, 30))}${t >= a0 - 0.2 && t < aDone + 0.2 ? caret : ""}</span>` +
      (t > aDone + 0.25
        ? `<span class="bf-note bf-vgap">Viby</span><span class="bf-vtext">${
            t < ready
              ? `Generating${".".repeat(1 + (Math.floor(t * 6) % 3))}`
              : "Done. Saved as v3."
          }</span>`
        : "");
    const workspace = VIBY_TOOLS.map(([icon, kind, file, result], i) => {
      const at = p1 + 0.3 + i * 0.18;
      if (t < at) return "";
      return vrow(
        `<span class="bf-dim">${icon}</span><span class="bf-dim">${kind}</span><span class="bf-hi">${esc(file)}</span><span class="bf-r">${result}</span>`,
        t < at + 0.25 ? "bf-von" : "",
      ).replace("<span ", `<span style="opacity:${ease(prog(t, at, 0.2)).toFixed(3)}" `);
    }).join("");
    const versions = VIBY_VERSIONS.map(([v, name], i) => {
      if (i === 2 && t < v3) return "";
      const row = vrow(
        `<span class="bf-dim">${v}</span><span${i === 2 ? ' class="bf-hi"' : ""}>${name}</span><span class="bf-r">⌁</span>`,
        i === 2 && t < v3 + 0.5 ? "bf-von" : "",
      );
      return i === 2
        ? row.replace("<span ", `<span style="opacity:${ease(prog(t, v3, 0.25)).toFixed(3)}" `)
        : row;
    }).join("");
    const preview = `<span class="bf-vprev">${VIBY_BLOCKS.map(([x, y, w, h], i) => {
      const k = ease(prog(t, p3 + 0.35 + i * 0.1, 0.3));
      return `<span class="bf-vblock${i === 3 ? " bf-vblock--on" : ""}" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%;opacity:${k.toFixed(3)}"></span>`;
    }).join("")}</span>`;
    return {
      slots: {
        chat,
        "chat:meta": "durable",
        workspace,
        "workspace:meta": "tools",
        versions,
        "versions:meta": "immutable",
        preview,
        "preview:meta": t >= ready ? "ready ✓" : "sandbox",
      },
      wires: {
        ask: wire(t, 0.2, [[aDone + 0.3]]),
        save: wire(t, 0.3, [[p2]]),
        ship: wire(t, 0.4, [[p3]]),
      },
      states: {
        chat: t >= a0 && t < aDone + 0.3 ? "hot" : undefined,
        preview: t >= ready && t < ready + 0.6 ? "hot" : undefined,
      },
    };
  },
};

/* ---------- agents page: one visual system for every illustration ----------
 * Pills (icon tile, kicker, title, status) and list cards (header + rows) only; one step rhythm;
 * active items brighten their border slightly (agents.css), never fill. */

const BEAT = 0.8; // one step per beat across every agents-page figure
const HOLD = 2.6; // rest on the finished state before the loop restarts

/** A step's status: waiting dot, spinning ring, or a check circle. */
const step = (t: number, start: number, done: number) =>
  t >= done
    ? '<span class="bf-st bf-st--ok">✓</span>'
    : t >= start
      ? '<span class="bf-st bf-st--run"></span>'
      : '<span class="bf-st"></span>';
const busy = (t: number, start: number, done: number) =>
  t >= start && t < done ? "hot" : undefined;

/** Path-only line icons for rows inside a slot (slot HTML allows span, svg, and path). */
const glyph = (...paths: string[]) =>
  `<span class="bf-item-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths
    .map((d) => `<path d="${d}"/>`)
    .join("")}</svg></span>`;
const G = {
  bot: glyph(
    "M12 8V4H8",
    "M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "M2 14h2",
    "M20 14h2",
    "M15 13v2",
    "M9 13v2",
  ),
  server: glyph(
    "M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z",
    "M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z",
    "M6 6h.01",
    "M6 18h.01",
  ),
  file: glyph(
    "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z",
    "M14 2v4a2 2 0 0 0 2 2h4",
    "M16 13H8",
    "M16 17H8",
  ),
  search: glyph("M11 3a8 8 0 1 0 0 16a8 8 0 1 0 0-16z", "m21 21-4.3-4.3"),
  model: glyph("M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"),
  swap: glyph("m16 3 4 4-4 4", "M20 7H4", "m8 21-4-4 4-4", "M4 17h16"),
  cloud: glyph("M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"),
  card: glyph(
    "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
    "M2 10h20",
  ),
  database: glyph(
    "M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0",
    "M3 5v14a9 3 0 0 0 18 0V5",
    "M3 12a9 3 0 0 0 18 0",
  ),
  layers: glyph(
    "m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z",
    "m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65",
    "m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65",
  ),
  wrench: glyph(
    "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
  ),
};
type GlyphKey = keyof typeof G;

/** One list row: icon tile, name over detail, optional right-hand meta, status. */
const row = (icon: GlyphKey, name: string, sub: string, meta: string, status: string, cls = "") =>
  `<span class="bf-item${cls ? ` ${cls}` : ""}">${G[icon]}<span class="bf-item-text"><span class="bf-item-name">${name}</span><span class="bf-item-sub">${sub}</span></span>${meta ? `<span class="bf-item-meta">${meta}</span>` : ""}<span class="bf-item-state">${status}</span></span>`;

// Hero, wide screens: the original diagram (your app -> Farm.js -> agents, MCP, your site).
const FORK: [string, IconKey, string, string, number][] = [
  ["agents", "agent", "Agents", "Eve, Cloudflare", 0],
  ["mcp", "tool", "MCP", "Tools you choose", 230],
  ["site", "page", "Your site", "Markdown, WebMCP", 460],
];
/** The runtimes Farm.js integrates today, shown as their marks (the same ones as the launch film). */
const AGENT_BADGES: [IconKey, string][] = [
  ["eve", "Eve"],
  ["cloudflare", "Cloudflare"],
];
const forkFrame = (t: number): FigureFrame => {
  const reached = BEAT;
  const routed = reached + PULSE + BEAT;
  const fan = FORK.map((_, i) => routed + i * 0.35);
  const slots: Record<string, string> = { app: "", farm: "" };
  const states: Record<string, PanelState | undefined> = {
    app: busy(t, 0.2, reached),
    farm: busy(t, reached + PULSE, routed),
  };
  const wires: Record<string, WireFrame> = { in: wire(t, 0.1, [[reached]]) };
  FORK.forEach(([id], i) => {
    slots[id] = "";
    states[id] = busy(t, fan[i] + PULSE, fan[i] + PULSE + BEAT);
    wires[id] = wire(t, 0.2 + i * 0.1, [[fan[i]]]);
  });
  return { slots, wires, states };
};
const forkDuration = BEAT + PULSE + BEAT + 2 * 0.35 + PULSE + BEAT + HOLD;

const agentsFlow: FigureSpec = {
  duration: forkDuration,
  stage: { w: 660, h: 250 },
  label:
    "Your app sends every request through Farm.js, which routes it on the same origin to your agents, your MCP tools, and your agent-readable site",
  panels: [
    {
      id: "app",
      x: 230,
      y: 0,
      w: 200,
      h: 48,
      flow: true,
      icon: "browser",
      kicker: "Your app",
      label: "your-app.com",
    },
    {
      id: "farm",
      x: 210,
      y: 96,
      w: 240,
      h: 56,
      flow: true,
      icon: "farm",
      kicker: "Farm.js",
      label: "Routes it all",
    },
    ...FORK.map(([id, icon, kicker, label, x]) => ({
      id,
      x,
      y: 200,
      w: 200,
      h: 50,
      flow: true,
      icon,
      kicker,
      label,
      badges: id === "agents" ? AGENT_BADGES : undefined,
    })),
  ],
  wires: {
    in: [
      [330, 48],
      [330, 96],
    ],
    agents: [
      [330, 152],
      [330, 176],
      [100, 176],
      [100, 200],
    ],
    mcp: [
      [330, 152],
      [330, 200],
    ],
    site: [
      [330, 152],
      [330, 176],
      [560, 176],
      [560, 200],
    ],
  },
  frame: forkFrame,
};

// Hero, narrow screens: the same diagram stacked so the type stays legible on a phone.
const agentsFlowStacked: FigureSpec = {
  duration: forkDuration,
  stage: { w: 400, h: 368 },
  label: agentsFlow.label,
  panels: [
    {
      id: "app",
      x: 50,
      y: 0,
      w: 300,
      h: 48,
      flow: true,
      icon: "browser",
      kicker: "Your app",
      label: "your-app.com",
    },
    {
      id: "farm",
      x: 50,
      y: 84,
      w: 300,
      h: 56,
      flow: true,
      icon: "farm",
      kicker: "Farm.js",
      label: "Routes it all",
    },
    ...FORK.map(([id, icon, kicker, label], i) => ({
      id,
      x: 90,
      y: 176 + i * 66,
      w: 310,
      h: 50,
      flow: true,
      icon,
      kicker,
      label,
      badges: id === "agents" ? AGENT_BADGES : undefined,
    })),
  ],
  wires: {
    in: [
      [200, 48],
      [200, 84],
    ],
    ...Object.fromEntries(
      FORK.map(([id], i) => [
        id,
        [
          [70, 140],
          [70, 201 + i * 66],
          [90, 201 + i * 66],
        ],
      ]),
    ),
  },
  frame: forkFrame,
};

// 06.2 cards: the same size, the same parts, the same rhythm.
const CARD = { w: 520, h: 240 };

const DEPLOYED: [GlyphKey, string, string, string][] = [
  ["bot", "support-agent", "Eve on Vercel", "42 ms"],
  ["bot", "billing-agent", "Cloudflare Worker", "31 ms"],
  ["server", "mcp-server", "3 tools", "18 ms"],
  ["bot", "docs-agent", "Eve on Vercel", "57 ms"],
];
const agentsDeploy: FigureSpec = {
  duration: 1 + 3 * BEAT + HOLD,
  stage: CARD,
  label:
    "Your deployed agents and MCP server in one list with latency and status; a new agent finishes deploying and goes live",
  panels: [{ id: "list", x: 0, y: 0, ...CARD, title: "Deployments" }],
  wires: {},
  frame(t) {
    const start = 1;
    const live = start + 3 * BEAT;
    const rows = DEPLOYED.map(([icon, name, where, ms], i) => {
      const coming = i === 3 && t < live;
      const status = coming
        ? '<span class="bf-st bf-st--run"></span>'
        : '<span class="bf-st bf-st--live"></span>';
      return row(
        icon,
        name,
        where,
        coming ? "Deploying" : ms,
        status,
        i === 3 && t >= start && t < live ? "bf-von" : "",
      );
    }).join("");
    return {
      slots: { list: rows, "list:meta": t >= live ? "4 live" : "3 live" },
      wires: {},
      states: {},
    };
  },
};

// Clients connect to one gateway tool; Farm.js fans each call out to the MCP servers behind it.
const MCP_CLIENTS: [string, IconKey, string][] = [
  ["chat", "chat", "Chat app"],
  ["ide", "browser", "IDE agent"],
  ["own", "agent", "Your agent"],
];
const MCP_SERVERS: [string, string][] = [
  ["api", "Your API"],
  ["docs", "Docs search"],
  ["tickets", "Tickets"],
];
const LANE = (i: number) => 20 + i * 78; // top of each client / server pill
const agentsConnect: FigureSpec = {
  duration: 0.6 + 2 * 0.3 + PULSE + BEAT + 2 * 0.3 + PULSE + BEAT + HOLD,
  stage: CARD,
  label:
    "Three compatible clients connect to one gateway tool, which orchestrates the MCP servers behind it on each client's behalf",
  panels: [
    ...MCP_CLIENTS.map(([id, icon, label], i) => ({
      id,
      x: 0,
      y: LANE(i),
      w: 150,
      h: 44,
      flow: true,
      icon,
      kicker: "Client",
      label,
    })),
    {
      id: "gateway",
      x: 185,
      y: 86,
      w: 150,
      h: 68,
      flow: true,
      icon: "tool" as IconKey,
      kicker: "Gateway",
      label: "One tool",
    },
    ...MCP_SERVERS.map(([id, label], i) => ({
      id,
      x: 370,
      y: LANE(i),
      w: 150,
      h: 44,
      flow: true,
      icon: "page" as IconKey,
      kicker: "MCP server",
      label,
    })),
  ],
  wires: {
    ...Object.fromEntries(
      MCP_CLIENTS.map(([id], i): [string, [number, number][]] => [
        id,
        i === 1
          ? [
              [150, 120],
              [185, 120],
            ]
          : [
              [150, LANE(i) + 22],
              [167, LANE(i) + 22],
              [167, 120],
              [185, 120],
            ],
      ]),
    ),
    ...Object.fromEntries(
      MCP_SERVERS.map(([id], i): [string, [number, number][]] => [
        id,
        i === 1
          ? [
              [335, 120],
              [370, 120],
            ]
          : [
              [335, 120],
              [352, 120],
              [352, LANE(i) + 22],
              [370, LANE(i) + 22],
            ],
      ]),
    ),
  },
  frame(t) {
    const sent = MCP_CLIENTS.map((_, i) => 0.6 + i * 0.3);
    const gatewayStart = sent[2] + PULSE;
    const fanned = MCP_SERVERS.map((_, i) => gatewayStart + BEAT + i * 0.3);
    const answered = fanned.map((at) => at + PULSE + BEAT * 0.75);
    const gatewayDone = answered[2];
    const slots: Record<string, string> = {
      gateway: step(t, gatewayStart, gatewayDone),
    };
    const states: Record<string, PanelState | undefined> = {
      gateway: busy(t, gatewayStart, gatewayDone),
    };
    const wires: Record<string, WireFrame> = {};
    MCP_CLIENTS.forEach(([id], i) => {
      slots[id] = step(t, sent[i] - BEAT * 0.5, gatewayDone);
      wires[id] = wire(t, 0.1 + i * 0.05, [[sent[i]]]);
    });
    MCP_SERVERS.forEach(([id], i) => {
      slots[id] = step(t, fanned[i] + PULSE, answered[i]);
      states[id] = busy(t, fanned[i] + PULSE, answered[i]);
      wires[id] = wire(t, 0.25 + i * 0.05, [[fanned[i]]]);
    });
    return { slots, wires, states };
  },
};

const agentsSite: FigureSpec = {
  duration: 0.6 + PULSE + BEAT + PULSE + 4 * 0.3 + HOLD,
  stage: CARD,
  label:
    "An agent asks your site for /pricing as Markdown and receives the same content a person reads",
  panels: [
    {
      id: "agent",
      x: 0,
      y: 0,
      w: 230,
      h: 48,
      flow: true,
      icon: "agent",
      kicker: "Agent",
      label: "GET /pricing",
    },
    {
      id: "site",
      x: 290,
      y: 0,
      w: 230,
      h: 48,
      flow: true,
      icon: "page",
      kicker: "Your site",
      label: "text/markdown",
    },
    { id: "doc", x: 0, y: 96, w: 520, h: 144, title: "pricing.md" },
  ],
  wires: {
    req: [
      [230, 24],
      [290, 24],
    ],
    res: [
      [405, 48],
      [405, 96],
    ],
  },
  frame(t) {
    const asked = 0.6;
    const served = asked + PULSE + BEAT;
    const arrived = served + PULSE;
    const doc = [
      '<span class="bf-hi"># Pricing</span>',
      "- Hobby: free",
      "- Pro: $20 / month",
      "- Team: $50 / month",
    ]
      .map(
        (html, i) =>
          `<span class="bf-line" style="opacity:${ease(prog(t, arrived + i * 0.3, 0.3)).toFixed(3)}">${html}</span>`,
      )
      .join("");
    return {
      slots: {
        agent: step(t, 0.2, arrived),
        site: step(t, asked + PULSE, served),
        doc,
        "doc:meta": t >= arrived ? "200 OK" : "",
      },
      wires: {
        req: wire(t, 0.1, [[asked]]),
        res: wire(t, 0.2, [[served]]),
      },
      states: {
        agent: busy(t, 0.2, asked),
        site: busy(t, asked + PULSE, served),
      },
    };
  },
};

const TRACE: [GlyphKey, string, string, string, number][] = [
  ["swap", "request", "POST /eve", "streaming", 120],
  ["model", "model", "plan the reply", "2 tool calls", 640],
  ["search", "search_docs", 'q: "refunds"', "3 matches", 140],
  ["file", "list_projects", 'status: "active"', "2 rows", 90],
];
const agentsObserve: FigureSpec = {
  duration: 0.4 + TRACE.length * BEAT + HOLD,
  stage: CARD,
  label:
    "One agent run traced end to end: the request, the model, and each tool call with its result and duration",
  panels: [{ id: "run", x: 0, y: 0, ...CARD, title: "Run · support" }],
  wires: {},
  frame(t) {
    let done = 0;
    const rows = TRACE.map(([icon, name, args, result, ms], i) => {
      const start = 0.4 + i * BEAT;
      const end = start + BEAT * 0.75;
      const finished = t >= end;
      if (finished) done++;
      return row(
        icon,
        name,
        esc(finished ? `${args} → ${result}` : args),
        finished ? `${ms} ms` : "",
        step(t, start, end),
        t >= start && !finished ? "bf-von" : t < start ? "bf-item--wait" : "",
      );
    }).join("");
    return {
      slots: { run: rows, "run:meta": `${done} / ${TRACE.length}` },
      wires: {},
      states: {},
    };
  },
};

/* ---------- landing: Markdown mirrors and native rendering, in the agents-page visual system ---------- */

// One route answers a browser with HTML and an agent with Markdown, like the launch film's
// "readable by agents" scene.
const MIRROR_MD: [string, string][] = [
  ["bf-dim", "GET /pricing.md"],
  ["bf-hi", "# Pricing"],
  ["", "- Hobby: free"],
  ["", "- Pro: $20 / month"],
  ["", "- Team: $50 / month"],
];
const landingMarkdown: FigureSpec = {
  duration: 0.9 + PULSE + BEAT + PULSE + MIRROR_MD.length * 0.3 + HOLD,
  stage: { w: 440, h: 300 },
  label:
    "One route, /pricing, answers a browser with the HTML page and an agent with the same page as Markdown",
  panels: [
    {
      id: "route",
      x: 120,
      y: 0,
      w: 200,
      h: 48,
      flow: true,
      icon: "page",
      kicker: "One route",
      label: "/pricing",
    },
    { id: "browser", x: 0, y: 88, w: 205, h: 212, title: "Browser" },
    { id: "agent", x: 235, y: 88, w: 205, h: 212, title: "Agent" },
  ],
  wires: {
    html: [
      [190, 48],
      [190, 68],
      [102, 68],
      [102, 88],
    ],
    md: [
      [250, 48],
      [250, 68],
      [337, 68],
      [337, 88],
    ],
  },
  frame(t) {
    const html = 0.9;
    const md = html + BEAT;
    const page = html + PULSE;
    const mdAt = md + PULSE;
    const blocks = VIBY_BLOCKS.map(([x, y, w, h], i) => {
      const k = ease(prog(t, page + i * 0.12, 0.3));
      return `<span class="bf-vblock${i === 3 ? " bf-vblock--on" : ""}" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%;opacity:${k.toFixed(3)}"></span>`;
    }).join("");
    const lines = MIRROR_MD.map(
      ([cls, text], i) =>
        `<span class="bf-line${cls ? ` ${cls}` : ""}" style="opacity:${ease(prog(t, mdAt + i * 0.3, 0.3)).toFixed(3)}">${esc(text)}</span>`,
    ).join("");
    return {
      slots: {
        route: step(t, 0.3, html),
        browser: `<span class="bf-vprev">${blocks}</span>`,
        "browser:meta": t >= page ? "text/html" : "",
        agent: lines,
        "agent:meta": t >= mdAt ? "text/markdown" : "",
      },
      wires: {
        html: wire(t, 0.1, [[html]]),
        md: wire(t, 0.2, [[md]]),
      },
      states: {
        route: busy(t, 0.3, html),
        browser: busy(t, page, page + 0.6),
        agent: busy(t, mdAt, mdAt + MIRROR_MD.length * 0.3),
      },
    };
  },
};

// Native rendering, as a tool-call run: each eligibility check runs, then the region goes to Strata.
const BOUNDARY_CHECKS: [GlyphKey, string, string, string][] = [
  ["search", "Host-only tree", "no client boundary inside", "pass"],
  ["file", "Client code", "hooks and browser APIs", "none"],
  ["swap", "Events or refs", "handlers and refs", "none"],
  ["model", "Size gate", "large enough to pay off", "pass"],
  ["server", "Render", "Strata, Rust-native", "native"],
];
const landingStrata: FigureSpec = {
  duration: 0.4 + BOUNDARY_CHECKS.length * BEAT + HOLD,
  stage: { w: 440, h: 300 },
  label:
    "Farm.js scans a large Server Component region; once every check passes, it renders the region with Strata's Rust-native renderer",
  panels: [{ id: "scan", x: 0, y: 0, w: 440, h: 300, title: "Boundary scan · <article>" }],
  wires: {},
  frame(t) {
    let done = 0;
    const rows = BOUNDARY_CHECKS.map(([icon, name, sub, result], i) => {
      const start = 0.4 + i * BEAT;
      const end = start + BEAT * 0.75;
      const finished = t >= end;
      if (finished) done++;
      const last = i === BOUNDARY_CHECKS.length - 1;
      return row(
        icon,
        name,
        esc(sub),
        finished ? result : "",
        step(t, start, end),
        t >= start && (!finished || last) ? "bf-von" : t < start ? "bf-item--wait" : "",
      );
    }).join("");
    return {
      slots: { scan: rows, "scan:meta": `${done} / ${BOUNDARY_CHECKS.length}` },
      wires: {},
      states: {},
    };
  },
};

/* ---------- blog: what 105 developer sites send an agent that asks for Markdown ---------- */

// The measured share per category from the November 16, 2026 scans, in the post's order. These are
// the published numbers; change them only with a rerun of benchmarks/agent-readiness.
const SCAN_ROWS: [GlyphKey, string, string, string][] = [
  ["model", "AI companies", "9 of 11 docs pages", "82%"],
  ["cloud", "Hosting", "6 of 8 docs pages", "75%"],
  ["database", "Databases and backends", "12 of 17 docs pages", "71%"],
  ["card", "Auth, payments, SaaS", "14 of 20 docs pages", "70%"],
  ["layers", "Frameworks and UI", "10 of 26 docs pages", "38%"],
  ["wrench", "Build tools and runtimes", "5 of 23 docs pages", "22%"],
];
const agentScan: FigureSpec = {
  duration: 0.4 + SCAN_ROWS.length * BEAT + HOLD,
  // Six rows need the extra height on phones, where type stops shrinking with the stage.
  stage: { w: 440, h: 370 },
  label:
    "Share of docs pages that answer Accept: text/markdown with Markdown, by category: AI companies 82%, hosting 75%, databases 71%, SaaS 70%, frameworks 38%, build tools 22%",
  panels: [{ id: "scan", x: 0, y: 0, w: 440, h: 370, title: "Accept: text/markdown · 105 sites" }],
  wires: {},
  frame(t) {
    let done = 0;
    const rows = SCAN_ROWS.map(([icon, name, sub, share], i) => {
      const start = 0.4 + i * BEAT;
      const end = start + BEAT * 0.75;
      const finished = t >= end;
      if (finished) done++;
      return row(
        icon,
        name,
        esc(sub),
        finished ? share : "",
        step(t, start, end),
        t >= start && !finished ? "bf-von" : t < start ? "bf-item--wait" : "",
      );
    }).join("");
    return {
      slots: { scan: rows, "scan:meta": `${done} / ${SCAN_ROWS.length}` },
      wires: {},
      states: {},
    };
  },
};

/* ---------- landing 02.9: one API route, the backend you already have behind it ---------- */

/** A filled brand mark in the same tile as the line glyphs. */
const markGlyph = (path: string) =>
  `<span class="bf-item-icon"><svg viewBox="0 0 24 24" fill="currentColor"><path d="${path}"/></svg></span>`;
// Elysia's mark is a fox in shades of gray (docs/public/assets/elysia.svg in elysiajs/documentation,
// MIT), and simple-icons does not carry it. Each layer keeps its shade, scaled from the tile's
// background (#0d0d0d) for black to its icon color (#cfcfcf) for white. The layers stay opaque so
// they cover each other as in the original; the row's opacity still dims the whole mark.
const ELYSIA_LAYERS: [fill: string, path: string, evenOdd?: true][] = [
  [
    "#343434",
    "M424.4 470.8C478.1 423.9 512 354.9 512 278C512 136.6 397.4 22 256 22C114.6 22 0 136.6 0 278C0 352.7 32 419.9 82.9 466.6L83.2 465L419.1 355L424.4 470.8Z",
    true,
  ],
  [
    "#a8a8a8",
    "M189.9 52.7L144.5 46L151.3 43.9C155.4 42.6 159.2 40.7 162.7 38.1L163.7 37.3C167.8 34.1 171.1 30 173.3 25.3C174.4 22.8 175.2 20.1 175.7 17.3L176.2 14.2C176.7 10.7 176.7 7.3 176.1 3.8C175.8 2.4 177.3 1.2 178.6 1.8L180.5 2.6C182.8 3.5 185.1 4.7 187.2 6L195 10.6C205.2 16.8 214.2 24.9 221.5 34.4L226.6 41.2C228.5 43.7 230.8 46 233.3 47.9C236.1 49.9 239.2 51.6 242.4 52.7L246 54L227.3 54.7C214.8 55.2 202.3 54.6 189.9 52.7Z",
  ],
  [
    "#a8a8a8",
    "M178.3 93L191.8 68.4C191.9 68.1 191.9 67.9 191.8 67.6L187.2 57.9C184.3 51.9 178.2 48 171.5 48L170.2 48C161.4 47.7 152.7 46.4 144.2 44.2L142.5 43.7C135.5 41.9 128.7 39.4 122.3 36.1L119.4 34.7C115.2 32.6 111.1 30 107.3 27.1L103.6 24.1C102.4 23.2 100.8 23.5 100 24.6C97.4 28.1 95.7 32.3 95.2 36.7L94.6 42.7C94.2 45.9 94.1 49.1 94.4 52.4L96.1 71.2C97.3 85.2 102.2 98.6 110.1 110.2L111.8 112.6C114.3 116.2 117.1 119.5 120.3 122.4C120.8 122.8 121.3 123 121.9 123.1C145 125.2 167.2 113.3 178.3 93Z",
  ],
  [
    "#c1c1c1",
    "M127.4 123.5L143.4 116.6C150.4 113.6 152.6 104.6 147.7 98.7C143.7 93.8 136.6 93.1 131.7 96.9L127.9 99.9C127 100.6 126.1 101.4 125.4 102.3L116.3 113.3C115 114.8 115.1 117.1 116.5 118.5L119.3 121.7C119.8 122.2 120.3 122.7 120.9 123C122.8 124.3 125.3 124.5 127.4 123.5Z",
  ],
  [
    "#959595",
    "M148 44.8L147.5 45L149 45.5C155.3 47.5 161.9 48.7 168.5 49C168.8 49 169.2 49 169.5 48.9L172.5 48L174 47.5L164.4 45.4C163.2 45.1 162 44.6 161 43.7C160.2 43.1 160.2 41.9 161 41.3L162.4 40.1C164.1 38.7 165.5 37 166.4 35C160.9 39.4 154.7 42.7 148 44.8Z",
  ],
  [
    "#cfcfcf",
    "M202.8 219.4L72.3 452.7C71.6 453.9 70.1 454.1 69.1 453.1L66.5 450.5L55.5 438L48.5 428.9C41.8 420.3 35.9 411.2 30.7 401.6L29.7 399.8C24.3 389.6 19.7 379 16 368L12.5 357.5C7.2 338.4 6 318.4 8.9 298.7L9.1 297.9C10.4 289.3 12.4 280.9 15.2 272.6L21 255.5L25.3 246.4C32.1 232.2 41.3 219.5 52.7 208.7L58.2 203.5C69.6 192.7 83.4 184.8 98.5 180.5C95 181.5 91.4 182.2 87.7 182.6L80.5 183.5L75 184L69 185L63 185.6L59 186L56.1 186.2C55.2 186.2 54.8 185.1 55.5 184.5L55.5 184.5L59.5 182.6C72.5 176.4 83.2 166.2 90 153.5L94.4 146.6C99.8 138.3 106.8 131.3 115.1 126L116.8 124.9C119.9 123 123.2 121.4 126.7 120.2L142.4 114.6C145.3 113.6 147.7 111.4 148.9 108.6L149.1 108C149.7 106.7 149.9 105.3 149.8 103.8C149.6 101.7 148.6 99.7 147 98.2L144.3 95.7C144.1 95.6 143.9 95.4 143.8 95.2L126 71.5L111.8 51.9C109 48.1 107.4 43.5 107.1 38.7C107.1 37.9 107.8 37.4 108.5 37.7L123.9 45.1C137.2 51.5 152.3 52.8 166.5 48.9C169.8 48 173.2 47.3 176.6 47L183.7 46.3C201.4 44.4 219.3 45.9 236.5 50.6L238 51L254.8 57C275.9 64.6 292.6 81.1 300.5 102L304 115.7C305 119.6 306.4 123.3 308.2 126.8C312.3 135.1 318.5 142.3 326.1 147.6L335.1 153.9C339 156.6 343.2 159.1 347.5 161.2L367.3 171.1C368.2 171.6 368.4 172.7 367.8 173.5C362.4 180.7 355.1 186.4 346.9 190L335.4 195C330.8 197 326.1 198.7 321.3 199.9L312.8 202.2C301 205.4 288.8 207 276.5 207H256.3C252.1 207 248 206.2 244.1 204.7C228.6 198.6 210.9 204.9 202.8 219.4Z",
  ],
  [
    "#5b5b5b",
    "M271.2 135.3L280 135.4C281.2 135.4 281.5 133.7 280.3 133.4C278.4 132.8 276.6 132 274.9 131.2L268 127.6C263.4 125.2 259 122.3 254.9 119L253.6 117.8C250.5 115.3 247.8 112.4 245.3 109.3L243.8 107.3C243.2 106.6 242.1 107 242.2 107.9C243.2 123.2 255.8 135.1 271.2 135.3Z",
  ],
  [
    "#a8a8a8",
    "M82.2 456.4L231.3 323.4C245.4 310.9 257.6 296.4 267.6 280.5L268.5 279C273.4 269.2 275.5 258.2 274.5 247.3L273.2 232.3C272.4 223 268.6 214.3 262.4 207.4C262.1 207.1 261.8 207 261.5 206.9L237.5 202C220.1 196.8 201.7 196 183.9 199.8L183 200L169.1 203.3C128.4 212.8 92.6 236.7 68.2 270.6L67.6 271.4C60.9 280.8 55.2 290.8 50.6 301.4L49.8 303.2C38.2 329.9 34.2 359.2 38.5 388L39.9 397.4C41.3 407.1 44.2 416.5 48.5 425.3C52.5 433.4 57.6 440.9 63.7 447.5L71.3 455.8C74.2 459 79 459.2 82.2 456.4Z",
  ],
  [
    "#555555",
    "M212.7 278.9L212.3 279.1C199.7 286.3 192.9 299.9 193.6 314.4C193.8 318.5 197.9 322.3 201.9 321.1L209.2 319.1C218.6 316.4 227.4 311.7 234.8 305.3L256 287L262.3 282.3C298.9 255.3 344.8 244.1 389.8 251.4C391.1 251.6 391.2 253.6 389.8 253.9L384.5 255L382.1 255.8C377.2 257.6 372.9 260.8 369.8 265C369.2 265.8 370 266.9 370.9 266.6L372.7 266.1C382.5 263 392.8 261.9 403 262.7L407 263C428.8 264 449.1 274.6 462.3 292.1L467.2 298.7C481.8 318.1 488 342.5 484.3 366.5L482.4 379.1C479.8 396.2 473.6 412.5 464.2 427L463.5 428L453 442L441.5 455L431 465.1C421.3 474.3 410.8 482.6 399.6 489.7L396 492L389.2 495.3C387.4 496.1 386 493.7 387.5 492.5L397 483.5L399 481.4C404.2 475.9 408 469.1 410 461.7L410.9 458.3C411.3 456.8 411.5 455.2 411.5 453.6C411.5 444.9 405.4 437.3 396.8 435.6C391.6 434.6 386.1 436 381.9 439.4L372.5 447L355.9 460.6C345 469.5 333.2 477.2 320.7 483.7L303.5 492.5L274.5 503.5L268.4 505.2C257.8 508 247 510.1 236.1 511.2L228 512H202L167.5 508.3L148.8 504.2C139 502.1 129.5 498.7 120.5 494.1C113.2 490.4 106.3 485.9 99.9 480.7L85.5 469C68 455.6 57 435.4 55.4 413.5L54.5 402L55.5 385.8C57.1 360.6 66.8 336.6 83.1 317.3C89.7 309.5 97.2 302.5 105.6 296.7L108.7 294.5C121.5 285.6 135.7 279 150.8 275L160.9 272.3C174.1 268.8 188 268.4 201.3 271.2L211.9 273.4C214.5 274 215.1 277.5 212.7 278.9Z",
  ],
];
const elysiaGlyph = `<span class="bf-item-icon"><svg viewBox="0 0 512 512">${ELYSIA_LAYERS.map(
  ([fill, path, evenOdd]) =>
    `<path fill="${fill}"${evenOdd ? ' fill-rule="evenodd"' : ""} d="${path}"/>`,
).join("")}</svg></span>`;
const BACKEND_MARKS = {
  hono: markGlyph(siHono.path),
  elysia: elysiaGlyph,
  express: markGlyph(siExpress.path),
  fastify: markGlyph(siFastify.path),
  nest: markGlyph(siNestjs.path),
  node: markGlyph(siNodedotjs.path),
  swap: G.swap,
};
type BackendSide = "fetch" | "node";
const BACKENDS: Record<BackendSide, [keyof typeof BACKEND_MARKS, string, string][]> = {
  fetch: [
    ["hono", "Hono", "app.fetch"],
    ["elysia", "Elysia", "app.fetch"],
    // The last row of each side is the catch-all: anything with the same calling convention.
    // A fetch handler is a web standard with no mark of its own, so that row keeps a line glyph.
    ["swap", "Any fetch app", "(request) =&gt; Response"],
  ],
  node: [
    ["express", "Express", "app"],
    ["fastify", "Fastify", "server.emit"],
    ["nest", "NestJS", "getInstance()"],
    ["node", "Any Node app", "(req, res) listener"],
  ],
};
// Requests alternate between the two helpers until every mounted app has answered once.
const BACKEND_REQUESTS: [BackendSide, number][] = [
  ["fetch", 0],
  ["node", 0],
  ["fetch", 1],
  ["node", 1],
  ["node", 2],
  ["fetch", 2],
  ["node", 3],
];
const BACKEND_GAP = 0.62;
const BACKEND_START = 0.9;
const BACKEND_RUN = 0.5;
const landingBackends: FigureSpec = {
  duration:
    BACKEND_START + (BACKEND_REQUESTS.length - 1) * BACKEND_GAP + PULSE + BACKEND_RUN + HOLD,
  stage: { w: 440, h: 336 },
  label:
    "Requests to one Farm.js API route reach the app mounted behind it: any app with a fetch handler, such as Hono or Elysia, through mountFetchHandler, and any Node.js app, such as Express, Fastify, or NestJS, through mountNodeHandler",
  panels: [
    {
      id: "route",
      x: 110,
      y: 0,
      w: 220,
      h: 44,
      flow: true,
      icon: "farm",
      kicker: "One API route",
      label: "/api/[...path]",
    },
    { id: "fetch", x: 0, y: 76, w: 205, h: 260, title: "Fetch" },
    { id: "node", x: 235, y: 76, w: 205, h: 260, title: "Node" },
  ],
  wires: {
    fetch: [
      [190, 44],
      [190, 60],
      [102, 60],
      [102, 76],
    ],
    node: [
      [250, 44],
      [250, 60],
      [337, 60],
      [337, 76],
    ],
  },
  frame(t) {
    const sent = BACKEND_REQUESTS.map((_, i) => BACKEND_START + i * BACKEND_GAP);
    const landed = sent.map((at) => at + PULSE);
    const answered = landed.map((at) => at + BACKEND_RUN);
    const side = (name: BackendSide) =>
      BACKENDS[name]
        .map(([mark, label, sub], index) => {
          const request = BACKEND_REQUESTS.findIndex(([s, i]) => s === name && i === index);
          const arrive = landed[request];
          const done = answered[request];
          const status = step(t, arrive, done);
          const cls = t >= arrive && t < done ? "bf-von" : t < arrive ? "bf-item--wait" : "";
          return `<span class="bf-item${cls ? ` ${cls}` : ""}">${BACKEND_MARKS[mark]}<span class="bf-item-text"><span class="bf-item-name">${label}</span><span class="bf-item-sub">${sub}</span></span>${t >= done ? '<span class="bf-item-meta">200</span>' : ""}<span class="bf-item-state">${status}</span></span>`;
        })
        .join("");
    const pulses = (name: BackendSide) =>
      sent.filter((_, i) => BACKEND_REQUESTS[i][0] === name).map((at): [number] => [at]);
    const hot = (name: BackendSide) =>
      BACKEND_REQUESTS.some(([s], i) => s === name && t >= landed[i] && t < answered[i])
        ? ("hot" as const)
        : undefined;
    return {
      slots: {
        route: step(t, sent[0], answered[answered.length - 1]),
        fetch: side("fetch"),
        "fetch:meta": "mountFetchHandler",
        node: side("node"),
        "node:meta": "mountNodeHandler",
      },
      wires: {
        fetch: wire(t, 0.1, pulses("fetch")),
        node: wire(t, 0.2, pulses("node")),
      },
      states: {
        route: busy(t, sent[0], landed[landed.length - 1]),
        fetch: hot("fetch"),
        node: hot("node"),
      },
    };
  },
};

/* ---------- landing 02.10: the same pages, on the phone, in a native frame ---------- */

type MobileScreen = {
  id: string;
  icon: IconKey;
  kicker: string;
  route: string;
  kind: string;
  tab: number;
};
const MOBILE_SCREENS: MobileScreen[] = [
  { id: "web", icon: "globe", kicker: "Web screen", route: "/notes", kind: "WebView", tab: 0 },
  {
    id: "native",
    icon: "phone",
    kicker: "Native screen",
    route: "/notes/[id]",
    kind: "Native views",
    tab: 0,
  },
  { id: "rn", icon: "react", kicker: "React Native", route: "/map", kind: "React Native", tab: 1 },
  { id: "modal", icon: "sheet", kicker: "Modal sheet", route: "/notes/new", kind: "Sheet", tab: 0 },
];
const MOBILE_LANE = (i: number) => i * 92; // top of each route pill
const MOBILE_HUB = 176; // where the four connectors meet the phone
// The route pills are as wide as their text needs; with the phone they sit centred on the stage.
// Below its 13px cap the card's type scales with the card, so on any phone a pill must hold its
// icon, its longest kicker ("Native screen") and its check: about 153 units.
const MOBILE_PILL_X = 8;
const MOBILE_PILL_W = 164;
const MOBILE_PHONE_X = 212;
const MOBILE_PHONE_W = 220;
const MOBILE_H = 340;
const MOBILE_JOIN_X = (MOBILE_PILL_X + MOBILE_PILL_W + MOBILE_PHONE_X) / 2;
const MOBILE_START = 0.6;
const MOBILE_STEP = 1.5;
/** Rectangles (x, y, w, h in % of the screen) that sketch each screen's content. */
const SCREEN_BLOCKS: Record<string, [number, number, number, number][]> = {
  web: [
    [6, 3, 88, 13],
    [6, 19, 88, 13],
    [6, 35, 88, 13],
    [6, 51, 88, 13],
  ],
  native: [
    [16, 3, 50, 7],
    [6, 14, 88, 3],
    [6, 20, 80, 3],
    [6, 26, 86, 3],
    [6, 32, 52, 3],
    [6, 40, 88, 30],
  ],
  rn: [[0, 0, 100, 84]],
  modal: [],
};
const block = ([x, y, w, h]: [number, number, number, number], opacity: number, cls = "", dx = 0) =>
  `<span class="bf-vblock${cls ? ` ${cls}` : ""}" style="left:${(x + dx).toFixed(2)}%;top:${y}%;width:${w}%;height:${h}%;opacity:${opacity.toFixed(3)}"></span>`;
/** A back chevron in a pushed screen's header. */
const backChevron = (opacity: number, dx: number) =>
  `<span class="bf-vback" style="left:${(4 + dx).toFixed(2)}%;opacity:${opacity.toFixed(3)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></span>`;
const road = ([x, y, w, h]: [number, number, number, number], opacity: number) =>
  `<span class="bf-vroad" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%;opacity:${opacity.toFixed(3)}"></span>`;
const lerp = (from: number, to: number, amount: number) => from + (to - from) * amount;
/** One screen, drawn as a layer that can slide (x, in % of its width) and fade as a unit. */
const layer = (content: string, x: number, opacity: number, cls = "") =>
  `<span class="bf-vlayer${cls}" style="transform:translateX(${x.toFixed(2)}%);opacity:${clamp(opacity).toFixed(3)}">${content}</span>`;
/** A screen's content, `since` seconds after it opened (its own small entrance plays inside). */
function screenContent(id: string, since: number) {
  const content = SCREEN_BLOCKS[id];
  if (id === "native") {
    return backChevron(1, 0) + content.map((rect) => block(rect, 1)).join("");
  }
  let html = content
    .map((rect, i) => block(rect, (id === "modal" ? 0.35 : 1) * ease(prog(since, i * 0.08, 0.3))))
    .join("");
  if (id === "rn") {
    // Two streets cross the map, then a pin drops onto it.
    const streets = ease(prog(since, 0.15, 0.3));
    html += road([0, 56, 100, 1.2], streets) + road([30, 0, 1.8, 84], streets);
    const drop = ease(prog(since, 0.4, 0.35));
    html += `<span class="bf-vpin" style="left:50%;top:${(26 + 8 * drop).toFixed(2)}%;opacity:${drop.toFixed(3)}"></span>`;
  }
  return html;
}
/** The native frame's tab bar: two tabs and a highlight at `at` (0 is the first tab). */
const tabBar = (at: number, opacity: number) =>
  [0, 1].map((tab) => block([8 + tab * 46, 89, 38, 8], opacity)).join("") +
  block([8 + at * 46, 89, 38, 8], opacity, "bf-vblock--tab");
/** The new-note sheet: risen `since` seconds after opening, then lowered by `away` (0 to 1). */
function sheet(since: number, away: number) {
  const top = 100 - 72 * ease(prog(since, 0.05, 0.55)) * (1 - away);
  const form = (
    [
      [8, 13, 46, 6],
      [8, 25, 84, 12],
      [8, 42, 84, 30],
    ] as [number, number, number, number][]
  )
    .map((rect, i) => block(rect, ease(prog(since, 0.45 + i * 0.08, 0.3))))
    .join("");
  const save = block([8, 79, 38, 10], ease(prog(since, 0.7, 0.3)), "bf-vblock--tab");
  return `<span class="bf-vblock bf-vsheet" style="left:0%;top:${top.toFixed(2)}%;width:100%;height:72%"><span class="bf-vgrip"></span>${form}${save}</span>`;
}
const landingMobile: FigureSpec = {
  duration: MOBILE_START + (MOBILE_SCREENS.length - 1) * MOBILE_STEP + PULSE + 0.9 + HOLD,
  stage: { w: 440, h: MOBILE_H },
  label:
    "Four routes of one Farm.js app open on a phone inside a native frame with tabs: a web screen, a natively drawn screen, a React Native screen, and a modal sheet",
  panels: [
    ...MOBILE_SCREENS.map((screen, i) => ({
      id: screen.id,
      x: MOBILE_PILL_X,
      y: MOBILE_LANE(i) + 16,
      w: MOBILE_PILL_W,
      h: 44,
      flow: true,
      icon: screen.icon,
      kicker: screen.kicker,
      label: screen.route,
    })),
    { id: "phone", x: MOBILE_PHONE_X, y: 0, w: MOBILE_PHONE_W, h: MOBILE_H, title: "Phone" },
  ],
  wires: Object.fromEntries(
    MOBILE_SCREENS.map((screen, i): [string, [number, number][]] => {
      const y = MOBILE_LANE(i) + 38;
      return [
        `to-${screen.id}`,
        [
          [MOBILE_PILL_X + MOBILE_PILL_W, y],
          [MOBILE_JOIN_X, y],
          [MOBILE_JOIN_X, MOBILE_HUB],
          [MOBILE_PHONE_X, MOBILE_HUB],
        ],
      ];
    }),
  ),
  frame(t) {
    const tapped = MOBILE_SCREENS.map((_, i) => MOBILE_START + i * MOBILE_STEP);
    const opened = tapped.map((at) => at + PULSE);
    // The screen on the phone: the last one whose pulse has landed.
    let current = -1;
    opened.forEach((at, i) => {
      if (t >= at) current = i;
    });
    const screen = MOBILE_SCREENS[current];
    const since = current >= 0 ? t - opened[current] : 0;
    // How far the change to the current screen has come; the outgoing screen leaves on the same
    // clock, so no transition is ever cut halfway.
    const change = ease(prog(since, 0, 0.45));
    const last = MOBILE_SCREENS[MOBILE_SCREENS.length - 1];
    let phone = "";
    if (screen) {
      const previous = MOBILE_SCREENS[current - 1];
      if (previous && change < 1) {
        // A push moves the screen underneath a third of the way left, as a native stack does;
        // anything else crossfades.
        const pushed = screen.id === "native";
        phone += layer(
          screenContent(previous.id, 9),
          pushed ? -30 * change : 0,
          pushed ? 1 - 0.65 * change : 1 - change,
        );
      }
      const pushed = screen.id === "native";
      const modal = screen.id === "modal";
      if (modal && previous) {
        // A modal is presented over the screen it was opened from, which stays and dims.
        phone = layer(screenContent(previous.id, 9), 0, lerp(1, 0.35, change));
        phone += tabBar(previous.tab, lerp(1, 0.35, change));
        phone += sheet(since, 0);
      } else {
        phone += layer(
          screenContent(screen.id, since),
          pushed ? 100 * (1 - change) : 0,
          pushed ? 1 : ease(prog(since, 0, 0.25)),
          pushed && change < 1 ? " bf-vlayer--edge" : "",
        );
        // The native frame's tab bar; its highlight slides to the current tab.
        const fromTab = previous ? previous.tab : screen.tab;
        phone += tabBar(lerp(fromTab, screen.tab, ease(prog(since, 0, 0.35))), 1);
      }
    } else {
      // The loop opens where it ended: the sheet slides back down and the screen under it clears,
      // so restarting never jumps.
      const away = ease(prog(t, 0, 0.45));
      const clear = 1 - ease(prog(t, 0.25, 0.3));
      const under = MOBILE_SCREENS[MOBILE_SCREENS.length - 2];
      phone += layer(screenContent(under.id, 9), 0, lerp(0.35, 1, away) * clear);
      phone += tabBar(under.tab, lerp(0.35, 1, away) * clear);
      if (away < 1) phone += sheet(9, away);
    }
    // The header types the route as its screen opens; at the restart it fades with the sheet.
    const route = screen ? screen.route : last.route;
    const typing = screen && since < 0.05 + route.length / 28 + 0.2;
    const meta = screen
      ? `${esc(typed(route, since, 0.05, 28))}${typing ? caret : ""}`
      : `<span style="opacity:${(1 - ease(prog(t, 0, 0.3))).toFixed(3)}">${esc(route)}</span>`;
    const slots: Record<string, string> = {
      phone: `<span class="bf-vprev bf-vphone">${phone}</span>`,
      "phone:meta": meta,
    };
    const states: Record<string, PanelState | undefined> = {
      phone: current >= 0 && since < 0.6 ? "hot" : undefined,
    };
    const wires: Record<string, WireFrame> = {};
    MOBILE_SCREENS.forEach((s, i) => {
      slots[s.id] = step(t, tapped[i], opened[i] + 0.3);
      states[s.id] = busy(t, tapped[i], opened[i] + 0.3);
      wires[`to-${s.id}`] = wire(t, 0.1 + i * 0.08, [[tapped[i]]], current >= 0 && current !== i);
    });
    return { slots, wires, states };
  },
};

/* ---------- phone layouts: the same panels and connectors in one column (post figures only) ---------- */
// Stages are 360 units wide, so type renders near its desktop size on a phone instead of shrinking.

integration.narrow = {
  stage: { w: 360, h: 642 },
  panels: [
    { id: "term", title: "Terminal", x: 0, y: 28, w: 340, h: 230, code: true },
    { id: "env", title: "Environment", x: 0, y: 282, w: 340, h: 82 },
    { id: "files", title: "Files", x: 0, y: 392, w: 340, h: 250 },
  ],
  wires: {
    run: [
      [340, 120],
      [352, 120],
      [352, 517],
      [340, 517],
    ],
    env: [
      [170, 258],
      [170, 282],
    ],
  },
};

preview.narrow = {
  stage: { w: 360, h: 380 },
  panels: [
    { id: "local", x: 95, y: 0, w: 170, h: 90, icon: "farm", label: "localhost:3000" },
    { id: "relay", x: 0, y: 130, w: 360, h: 100, icon: "relay", label: "Public URL" },
    { id: "phone", x: 0, y: 280, w: 110, h: 100, icon: "phone", label: "Phone" },
    { id: "mate", x: 125, y: 280, w: 110, h: 100, icon: "browser", label: "Teammate" },
    { id: "hook", x: 250, y: 280, w: 110, h: 100, icon: "stripe", label: "Webhook" },
  ],
  wires: {
    tunnel: [
      [180, 90],
      [180, 130],
    ],
    phone: [
      [180, 230],
      [180, 255],
      [55, 255],
      [55, 280],
    ],
    mate: [
      [180, 230],
      [180, 280],
    ],
    hook: [
      [180, 230],
      [180, 255],
      [305, 255],
      [305, 280],
    ],
  },
};

const R_CLIENT_Y = 28 + R_H + 40;
mcpCode.narrow = {
  stage: { w: 360, h: R_CLIENT_Y + 320 },
  panels: [
    { id: "route", x: 0, y: 28, w: 360, h: R_H, code: true, title: "route.ts" },
    { id: "client", x: 0, y: R_CLIENT_Y, w: 360, h: 320, title: "MCP client" },
  ],
  wires: {
    call: [
      [60, R_CLIENT_Y],
      [60, 28 + R_H],
    ],
    back: [
      [300, 28 + R_H],
      [300, R_CLIENT_Y],
    ],
  },
};

const W_PAGE_Y = 28 + W_H + 32;
const W_AGENT_Y = W_PAGE_Y + PAGE_H + 36;
webmcpCode.narrow = {
  stage: { w: 360, h: W_AGENT_Y + 120 },
  panels: [
    { id: "code", x: 0, y: 28, w: 360, h: W_H, code: true, title: "projects-agent-tools.ts" },
    { id: "page", x: 0, y: W_PAGE_Y, w: 360, h: PAGE_H, title: "/projects" },
    { id: "agent", x: 90, y: W_AGENT_Y, w: 180, h: 120, icon: "agent", label: "Browser agent" },
  ],
  wires: {
    register: [
      [300, 28 + W_H],
      [300, W_PAGE_Y],
    ],
    execute: [
      [100, W_PAGE_Y],
      [100, 28 + W_H],
    ],
    call: [
      [180, W_AGENT_Y],
      [180, W_PAGE_Y + PAGE_H],
    ],
  },
};

agentsCode.narrow = {
  stage: { w: 360, h: 28 + 200 + 36 + A_H },
  panels: [
    { id: "config", x: 0, y: 28, w: 360, h: 200, code: true, title: "farm.config.ts" },
    { id: "chat", x: 0, y: 28 + 200 + 36, w: 360, h: A_H, title: "localhost:3000" },
  ],
  wires: {
    run: [
      [180, 228],
      [180, 264],
    ],
  },
};

/* ---------- agent-native post: the four layers, and who a tool call runs as ---------- */

// One request, both halves of the answer: what an agent can read, and what it can call. Lines
// stream in as each pulse lands, so the card shows the exchange rather than a list of features.
const READ_LINES: [string, string][] = [
  ["bf-dim", "200 text/markdown"],
  ["bf-hi", "# Pricing"],
  ["", "- Hobby: free"],
  ["", "- Pro: $20 / month"],
];
const ACT_LINES: [string, string][] = [
  ["bf-dim", "tools/list -> 2 tools"],
  ["bf-hi", "create_project"],
  ["", 'name: "Invoice redesign"'],
  ["bf-dim", "201 project-3"],
];
const agentLayers: FigureSpec = {
  duration: 0.5 + BEAT * 0.6 + PULSE + 4 * 0.3 + 0.6 + HOLD,
  stage: { w: 440, h: 258 },
  label:
    "One origin answers an agent twice: the page as Markdown it can read, and a typed tool it can call",
  panels: [
    {
      id: "agent",
      x: 120,
      y: 0,
      w: 200,
      h: 48,
      flow: true,
      icon: "agent",
      kicker: "Agent",
      label: "acme.test",
    },
    { id: "read", x: 0, y: 96, w: 205, h: 162, title: "Reads" },
    { id: "act", x: 235, y: 96, w: 205, h: 162, title: "Calls" },
  ],
  wires: {
    read: [
      [170, 48],
      [170, 72],
      [102, 72],
      [102, 96],
    ],
    act: [
      [270, 48],
      [270, 72],
      [337, 72],
      [337, 96],
    ],
  },
  frame(t) {
    const asked = 0.5;
    const acted = asked + BEAT * 0.6;
    const readAt = asked + PULSE;
    const actAt = acted + PULSE;
    const stream = (lines: [string, string][], at: number) =>
      lines
        .map(
          ([cls, text], i) =>
            `<span class="bf-line${cls ? ` ${cls}` : ""}" style="opacity:${ease(
              prog(t, at + i * 0.3, 0.3),
            ).toFixed(3)}">${esc(text)}</span>`,
        )
        .join("");
    const settled = actAt + ACT_LINES.length * 0.3;
    return {
      slots: {
        agent: step(t, 0.2, settled),
        read: stream(READ_LINES, readAt),
        "read:meta": t >= readAt ? "/pricing.md" : "",
        act: stream(ACT_LINES, actAt),
        "act:meta": t >= actAt ? "/api/mcp" : "",
      },
      wires: {
        read: wire(t, 0.1, [[asked]]),
        act: wire(t, 0.2, [[acted]]),
      },
      states: {
        agent: busy(t, 0.2, acted),
        read: busy(t, readAt, readAt + READ_LINES.length * 0.3),
        act: busy(t, actAt, settled),
      },
    };
  },
};

// The same tools/call, from two callers, through the one pipeline the HTTP route already had.
// The reader never reaches the handler: its catalog does not contain the tool.
const CALL_STEPS: [GlyphKey, string, string][] = [
  ["swap", "authorize", "per-caller catalog"],
  ["server", "middleware", "the route's own"],
  ["file", "schema", "the route's zod"],
  ["model", "handler", "creates the project"],
];
const READER_RESULTS = ["not found", "", "", ""];
const WRITER_RESULTS = ["2 tools", "demo-writer", "valid", "project-3"];
const agentAuthorize: FigureSpec = {
  duration: 0.6 + PULSE + CALL_STEPS.length * BEAT + HOLD,
  label:
    "One tools/call for create_project: the reader is refused at authorization, and the writer runs the route's own middleware, schema, and handler",
  panels: [
    {
      id: "call",
      x: 205,
      y: 0,
      w: 350,
      h: 48,
      flow: true,
      icon: "tool",
      kicker: "tools/call",
      label: "create_project",
    },
    { id: "reader", x: 0, y: 112, w: 365, h: 288, title: "Bearer demo-reader" },
    { id: "writer", x: 395, y: 112, w: 365, h: 288, title: "Bearer demo-writer" },
  ],
  wires: {
    read: [
      [330, 48],
      [330, 80],
      [182, 80],
      [182, 112],
    ],
    write: [
      [430, 48],
      [430, 80],
      [577, 80],
      [577, 112],
    ],
  },
  frame(t) {
    const sent = 0.6;
    const begin = sent + PULSE;
    // The reader is stopped by the first step, so only that row ever runs.
    const rows = (results: string[], stops: boolean) =>
      CALL_STEPS.map(([icon, name, sub], i) => {
        const start = begin + i * BEAT;
        const end = start + BEAT * 0.75;
        const blocked = stops && i > 0;
        const finished = t >= end;
        const last = i === CALL_STEPS.length - 1;
        if (blocked)
          return row(icon, name, esc(sub), "", '<span class="bf-st"></span>', "bf-item--wait");
        const status = stops
          ? t >= end
            ? '<span class="bf-st bf-st--no">✕</span>'
            : step(t, start, end)
          : step(t, start, end);
        return row(
          icon,
          name,
          esc(sub),
          finished ? results[i] : "",
          status,
          t >= start && (!finished || last) ? "bf-von" : t < start ? "bf-item--wait" : "",
        );
      }).join("");
    const settled = begin + CALL_STEPS.length * BEAT;
    return {
      slots: {
        call: step(t, 0.2, settled),
        reader: rows(READER_RESULTS, true),
        "reader:meta": t >= begin + BEAT * 0.75 ? "refused" : "",
        writer: rows(WRITER_RESULTS, false),
        "writer:meta": t >= settled ? "created" : "",
      },
      wires: {
        read: wire(t, 0.1, [[sent]]),
        write: wire(t, 0.2, [[sent]]),
      },
      states: {
        call: busy(t, 0.2, sent),
        reader: busy(t, begin, begin + BEAT * 0.75),
        writer: busy(t, begin, settled),
      },
    };
  },
};

/* ---------- the mobile analyzer: which tier a screen gets ---------- */

// Each row maps a web element to its native view, or flags one that cannot port.
// The rows fade in as the pulse lands, so a reader watches the analyzer sort the page.
const AST_PORTS: [string, string][] = [
  ["div", "View"],
  ["img", "Image"],
  ["input", "TextInput"],
  ["ul", "List"],
];
const AST_BLOCKS = ["canvas", "iframe", "window", "arbitrary CSS"];
const astRow = (a: string, b: string | null, t: number, at: number) =>
  t < at
    ? ""
    : `<span style="display:flex;justify-content:space-between;gap:0.6em;opacity:${ease(
        prog(t, at, 0.3),
      ).toFixed(2)}"><span>${a}</span><span style="color:${b ? "#8fb8a0" : "#9a9a9a"}">${
        b ? `&rarr; ${b}` : "&#x2715;"
      }</span></span>`;
const AST = { fork: 1.15, merge: 3.0, out: 3.9 };

const astNative: FigureSpec = {
  duration: 6.1,
  stage: { w: 760, h: 408 },
  label:
    "The analyzer maps each element to a native view, flags what it cannot, and picks a tier per screen: native if it needs no JavaScript, react-native if it needs the device, web if anything blocks",
  panels: [
    { id: "page", x: 16, y: 24, w: 158, h: 96, title: "page.tsx" },
    { id: "analyze", x: 16, y: 156, w: 158, h: 96, title: "Analyze" },
    { id: "ports", x: 197, y: 16, w: 194, h: 168, title: "Maps to native" },
    { id: "blocks", x: 197, y: 224, w: 194, h: 168, title: "Cannot port" },
    { id: "decide", x: 414, y: 144, w: 122, h: 120, title: "Decide" },
    { id: "native", x: 559, y: 12, w: 186, h: 120, title: "native" },
    { id: "rn", x: 559, y: 144, w: 186, h: 120, title: "react-native" },
    { id: "web", x: 559, y: 276, w: 186, h: 120, title: "web" },
  ],
  wires: {
    pa: [
      [95, 120],
      [95, 156],
    ],
    ap: [
      [174, 204],
      [185, 204],
      [185, 100],
      [197, 100],
    ],
    ab: [
      [174, 204],
      [185, 204],
      [185, 308],
      [197, 308],
    ],
    pd: [
      [391, 100],
      [402, 100],
      [402, 204],
      [414, 204],
    ],
    bd: [
      [391, 308],
      [402, 308],
      [402, 204],
      [414, 204],
    ],
    dn: [
      [536, 204],
      [547, 204],
      [547, 72],
      [559, 72],
    ],
    dr: [
      [536, 204],
      [559, 204],
    ],
    dw: [
      [536, 204],
      [547, 204],
      [547, 336],
      [559, 336],
    ],
  },
  frame: (t) => {
    const arrive = AST.fork + PULSE;
    const hot = (at: number): PanelState | undefined =>
      t >= at + PULSE && t < at + PULSE + 0.5 ? "hot" : undefined;
    const examining = t >= arrive && t < AST.merge ? ("hot" as PanelState) : undefined;
    return {
      slots: {
        page: "your web page",
        analyze: "Oxc &rarr; AST",
        ports: AST_PORTS.map(([a, b], i) => astRow(a, b, t, arrive + i * 0.22)).join(""),
        blocks: AST_BLOCKS.map((a, i) => astRow(a, null, t, arrive + i * 0.22)).join(""),
        decide: "needs JS? blocked?",
        native: "server-rendered, no&nbsp;JS",
        rn: "runs on the device",
        web: "a WebView",
      },
      wires: {
        pa: wire(t, 0.1, [[0.35]]),
        ap: wire(t, AST.fork - 0.3, [[AST.fork]]),
        ab: wire(t, AST.fork - 0.3, [[AST.fork]]),
        pd: wire(t, AST.merge - 0.3, [[AST.merge]]),
        bd: wire(t, AST.merge - 0.3, [[AST.merge]]),
        dn: wire(t, AST.out - 0.2, [[AST.out]]),
        dr: wire(t, AST.out - 0.2, [[AST.out + 0.12]]),
        dw: wire(t, AST.out - 0.2, [[AST.out + 0.24]]),
      },
      states: {
        page: hot(0),
        analyze: hot(0.35),
        ports: examining,
        blocks: examining,
        decide: hot(AST.merge),
        native: hot(AST.out),
        rn: hot(AST.out + 0.12),
        web: hot(AST.out + 0.24),
      },
    };
  },
};

// A runtime companion to ast-native: how a screen actually runs on the device. The navigator picks
// one of three screen kinds by route; a web screen is a WebView that reaches the one backend over
// the origin-scoped bridge; the device-capability channel is drawn but ships nothing yet.
const MA = { tap: 0.3, fork: 1.2, web: 2.2, back: 2.9, srv: 3.7, fn: 4.5, ret: 5.3 };
/** A body line that fades in once t passes `at`; each is its own block so lines stack. */
const maSub = (s: string, t: number, at: number, color = "#c6c6c6") =>
  t < at
    ? ""
    : `<span style="display:block;opacity:${ease(prog(t, at, 0.3)).toFixed(
        2,
      )};color:${color}">${s}</span>`;

const mobileArch: FigureSpec = {
  duration: 7,
  stage: { w: 760, h: 560 },
  label:
    "A screen on the device: the native navigator picks one of four screen kinds by route, and every kind is served by your one backend — a web screen through the origin-scoped bridge, a server screen by fetching the page's rendered tree, and a React Native screen by calling the server functions it imports",
  panels: [
    { id: "tap", x: 16, y: 88, w: 212, h: 96, title: "A tap" },
    { id: "nav", x: 16, y: 220, w: 212, h: 120, title: "Navigator" },
    { id: "web", x: 251, y: 16, w: 248, h: 120, title: "Web screen" },
    { id: "srv", x: 251, y: 152, w: 248, h: 120, title: "Server screen" },
    { id: "native", x: 251, y: 288, w: 248, h: 120, title: "React Native" },
    { id: "plat", x: 251, y: 424, w: 248, h: 120, title: "page.kt · page.swift" },
    { id: "bridge", x: 522, y: 16, w: 222, h: 144, title: "__farmBridge" },
    { id: "server", x: 522, y: 180, w: 222, h: 228, title: "mobile.server" },
  ],
  wires: {
    tn: [
      [122, 184],
      [122, 220],
    ],
    nw: [
      [228, 280],
      [239, 280],
      [239, 76],
      [251, 76],
    ],
    ns: [
      [228, 280],
      [239, 280],
      [239, 212],
      [251, 212],
    ],
    nn: [
      [228, 280],
      [239, 280],
      [239, 348],
      [251, 348],
    ],
    np: [
      [228, 280],
      [239, 280],
      [239, 484],
      [251, 484],
    ],
    wb: [
      [499, 76],
      [522, 76],
    ],
    bs: [
      [633, 160],
      [633, 180],
    ],
    sv: [
      [499, 212],
      [522, 212],
    ],
    fn: [
      [499, 348],
      [522, 348],
    ],
  },
  frame: (t) => {
    const hot = (a: number, b: number): PanelState | undefined =>
      t >= a && t < b ? "hot" : undefined;
    const dim = (at: number): PanelState | undefined => (t >= at ? "dim" : undefined);
    return {
      slots: {
        tap: maSub("Link · navigateTo", t, 0),
        nav:
          maSub("routes &rarr; one screen", t, MA.tap) +
          maSub("farm-routes.json", t, MA.tap + 0.15, "#7a7a7a"),
        web: maSub("a WebView", t, MA.fork) + maSub("ships today", t, MA.fork + 0.15, "#8fb8a0"),
        srv:
          maSub("server-rendered views", t, MA.fork + 0.12) +
          maSub("Android views · UIKit", t, MA.fork + 0.27, "#8fb8a0"),
        native:
          maSub("Hermes · JSI · modules", t, MA.fork + 0.24) +
          maSub("Android today", t, MA.fork + 0.39, "#c9a77a"),
        plat:
          maSub("fully native", t, MA.fork + 0.36) +
          maSub("placeholder &mdash; not built", t, MA.fork + 0.51, "#9a9a9a"),
        bridge:
          maSub("origin-scoped", t, MA.web) +
          maSub("nav · call", t, MA.web + 0.15, "#7a7a7a") +
          maSub("opt-in modules", t, MA.web + 0.3, "#7a7a7a"),
        server:
          maSub("SSR · auth · data", t, MA.back) +
          maSub("the rendered tree", t, MA.srv, "#8fb8a0") +
          maSub("api/__farm/native/fn", t, MA.fn, "#7a7a7a"),
      },
      wires: {
        tn: wire(t, 0.05, [[MA.tap]]),
        nw: wire(t, MA.fork - 0.3, [[MA.fork]]),
        ns: wire(t, MA.fork - 0.3, [[MA.fork + 0.12]]),
        nn: wire(t, MA.fork - 0.3, [[MA.fork + 0.24]]),
        np: wire(t, MA.fork - 0.3, [[MA.fork + 0.36]]),
        wb: wire(t, MA.web - 0.3, [[MA.web]]),
        bs: wire(t, MA.back - 0.3, [[MA.back], [MA.ret, false]]),
        sv: wire(t, MA.srv - 0.3, [[MA.srv]]),
        fn: wire(t, MA.fn - 0.3, [[MA.fn]]),
      },
      states: {
        tap: hot(0, MA.tap + PULSE),
        nav: hot(MA.tap + PULSE, MA.fork + PULSE),
        web: hot(MA.web - 0.1, MA.back + PULSE),
        srv: hot(MA.srv - 0.1, MA.srv + PULSE + 0.45),
        native: hot(MA.fn - 0.1, MA.fn + PULSE + 0.45),
        plat: dim(MA.fork + 0.36 + PULSE),
        bridge: hot(MA.web + PULSE, MA.back + PULSE),
        server: hot(MA.back, MA.ret + PULSE),
      },
    };
  },
};

// What a renderer gives Farm.js: three modules, each read for its named exports. Core sends one route
// tree through each in turn: the Vite module compiles it, the server module renders it to HTML, and
// the client module hydrates that HTML in the browser.
const RS = { fork: 0.6, build: 1.3, server: 2, html: 2.7, client: 3.4, dom: 4.1 };

const rendererSeams: FigureSpec = {
  duration: 5.2,
  label:
    "A renderer is three modules: Farm.js compiles routes with the renderer's Vite module, renders them to HTML with its server module, and hydrates that HTML in the browser with its client module",
  panels: [
    { id: "farm", x: 16, y: 140, w: 200, h: 120, title: "@farm.js/core" },
    { id: "vite", x: 262, y: 16, w: 228, h: 112, title: "leaf/vite" },
    { id: "server", x: 262, y: 144, w: 228, h: 112, title: "leaf/server" },
    { id: "client", x: 262, y: 272, w: 228, h: 112, title: "leaf/client" },
    { id: "bundle", x: 536, y: 16, w: 208, h: 112, title: "Build" },
    { id: "html", x: 536, y: 144, w: 208, h: 112, title: "Response" },
    { id: "dom", x: 536, y: 272, w: 208, h: 112, title: "Browser" },
  ],
  wires: {
    fv: [
      [216, 200],
      [239, 200],
      [239, 72],
      [262, 72],
    ],
    fs: [
      [216, 200],
      [262, 200],
    ],
    fc: [
      [216, 200],
      [239, 200],
      [239, 328],
      [262, 328],
    ],
    vb: [
      [490, 72],
      [536, 72],
    ],
    sh: [
      [490, 200],
      [536, 200],
    ],
    cd: [
      [490, 328],
      [536, 328],
    ],
  },
  frame: (t) => {
    const hot = (a: number, b: number): PanelState | undefined =>
      t >= a && t < b ? "hot" : undefined;
    return {
      slots: {
        farm:
          maSub("file routes &rarr; one tree", t, 0) +
          maSub("build · SSR · routing", t, 0.15, "#7a7a7a"),
        vite:
          maSub("createFarmRendererPlugin", t, RS.fork) +
          maSub("JSX &rarr; leaf runtime", t, RS.fork + 0.15, "#7a7a7a"),
        server:
          maSub("createElement · Fragment", t, RS.server) +
          maSub("renderToString", t, RS.server + 0.15, "#7a7a7a"),
        client:
          maSub("createRoot · hydrateRoot", t, RS.client) +
          maSub("no default export", t, RS.client + 0.15, "#7a7a7a"),
        bundle:
          maSub("client + SSR graphs", t, RS.build) +
          maSub("compiled against leaf", t, RS.build + 0.15, "#8fb8a0"),
        html:
          maSub("one HTML response", t, RS.html) +
          maSub("rendered by leaf", t, RS.html + 0.15, "#8fb8a0"),
        dom:
          maSub("hydrated in place", t, RS.dom) +
          maSub("no React installed", t, RS.dom + 0.15, "#8fb8a0"),
      },
      wires: {
        fv: wire(t, RS.fork - 0.3, [[RS.fork]]),
        fs: wire(t, RS.fork - 0.3, [[RS.server - PULSE]]),
        fc: wire(t, RS.fork - 0.3, [[RS.client - PULSE]]),
        vb: wire(t, RS.build - 0.3, [[RS.build]]),
        sh: wire(t, RS.html - 0.3, [[RS.html]]),
        cd: wire(t, RS.dom - 0.3, [[RS.dom]]),
      },
      states: {
        farm: hot(0, RS.fork + PULSE),
        vite: hot(RS.fork + PULSE, RS.build + PULSE),
        bundle: hot(RS.build + PULSE, RS.build + PULSE + 0.45),
        server: hot(RS.server, RS.html + PULSE),
        html: hot(RS.html + PULSE, RS.html + PULSE + 0.45),
        client: hot(RS.client, RS.dom + PULSE),
        dom: hot(RS.dom + PULSE, RS.dom + PULSE + 0.45),
      },
    };
  },
};

/* ---------- 0.2 release: the post's running example and what is new around it ---------- */

const GREEN = "#8fb8a0";
const GREY = "#7a7a7a";
const AMBER = "#c9a77a";
const during = (t: number, a: number, b: number): PanelState | undefined =>
  t >= a && t < b ? "hot" : undefined;
/** A status line that reads one way until `at`, then fades in its settled wording. */
const until = (t: number, shownAt: number, at: number, before: string, after: string) =>
  t < at ? maSub(before, t, shownAt, AMBER) : maSub(after, t, at, GREEN);

// One order for three canvas bags. TypeScript prices it, Rust packs it, the checkout run waits for
// the payment event that names this order, and the refund run waits for a person.
const CO = { quote: 0.4, pack: 1.3, wait: 2.2, pay: 3.2, paid: 3.9, refund: 4.9, ask: 5.6 };
const CO_ANSWER = 6.5;

const checkoutOrder: FigureSpec = {
  duration: 7.6,
  label:
    "One order for three canvas bags: a TypeScript route prices it at $36.00, a Rust route packs it into one box, the checkout run waits until the payment event for this order arrives, and the refund run pauses until a person approves it",
  panels: [
    { id: "order", x: 16, y: 144, w: 200, h: 112, title: "bag-order-123" },
    { id: "quote", x: 262, y: 16, w: 228, h: 112, title: "quote · route.ts" },
    { id: "payment", x: 262, y: 144, w: 228, h: 112, title: "payment.succeeded" },
    { id: "person", x: 262, y: 272, w: 228, h: 112, title: "A person" },
    { id: "packing", x: 536, y: 16, w: 208, h: 112, title: "packing · route.rs" },
    { id: "checkout", x: 536, y: 144, w: 208, h: 112, title: "checkout run" },
    { id: "refund", x: 536, y: 272, w: 208, h: 112, title: "refund run" },
  ],
  wires: {
    oq: [
      [216, 200],
      [239, 200],
      [239, 72],
      [262, 72],
    ],
    op: [
      [216, 200],
      [262, 200],
    ],
    qp: [
      [490, 72],
      [536, 72],
    ],
    pc: [
      [640, 128],
      [640, 144],
    ],
    ec: [
      [490, 200],
      [536, 200],
    ],
    cr: [
      [640, 256],
      [640, 272],
    ],
    ar: [
      [490, 328],
      [536, 328],
    ],
  },
  frame: (t) => {
    const at = (beat: number) => beat + PULSE;
    return {
      slots: {
        order: maSub("3 canvas bags", t, 0) + maSub("$12 each", t, 0.15, GREY),
        quote:
          maSub("TypeScript · zod", t, at(CO.quote)) +
          maSub("3 &times; $12 = $36.00", t, at(CO.quote) + 0.3, GREEN),
        packing:
          maSub("Rust · WebAssembly", t, at(CO.pack)) +
          maSub("4 per box &rarr; 1 box", t, at(CO.pack) + 0.3, GREEN),
        checkout:
          maSub("waits for its payment", t, at(CO.wait)) +
          until(t, at(CO.wait) + 0.3, at(CO.paid), "waiting · up to 1h", "resumed · paid 3600"),
        payment:
          maSub("orderId bag-order-123", t, at(CO.pay)) +
          maSub("amount 3600", t, at(CO.pay) + 0.15, GREY),
        refund:
          maSub("asks approve-refund", t, at(CO.refund)) +
          until(
            t,
            at(CO.refund) + 0.3,
            at(CO_ANSWER),
            "waiting for a person",
            "refunded bag-order-123",
          ),
        person: maSub("approve-refund?", t, at(CO.ask)) + maSub("approved", t, CO_ANSWER, GREEN),
      },
      wires: {
        oq: wire(t, CO.quote - 0.3, [[CO.quote]]),
        qp: wire(t, CO.pack - 0.3, [[CO.pack]]),
        pc: wire(t, CO.wait - 0.3, [[CO.wait]]),
        op: wire(t, CO.pay - 0.3, [[CO.pay]]),
        ec: wire(t, CO.paid - 0.3, [[CO.paid]]),
        cr: wire(t, CO.refund - 0.3, [[CO.refund]]),
        ar: wire(t, CO.ask - 0.3, [[CO.ask, false], [CO_ANSWER]]),
      },
      states: {
        order: during(t, 0, at(CO.quote)) ?? during(t, CO.pay - 0.1, at(CO.pay)),
        quote: during(t, at(CO.quote), at(CO.pack)),
        packing: during(t, at(CO.pack), at(CO.wait)),
        payment: during(t, at(CO.pay), at(CO.paid)),
        checkout: during(t, at(CO.paid), at(CO.paid) + 0.45),
        person: during(t, at(CO.ask), at(CO_ANSWER)),
        refund: during(t, at(CO_ANSWER), at(CO_ANSWER) + 0.45),
      },
    };
  },
};

// The Rust route in two passes. At build time Polyroute compiles route.rs to WebAssembly and hands
// Farm.js a Fetch handler beside the TypeScript route. At request time Farm.js matches the URL and runs
// its middleware before the Rust handler answers.
const PR = { compile: 0.3, adapt: 1.1, mount: 1.9, req: 2.8, run: 3.6, back: 4.5 };

const polyroute: FigureSpec = {
  duration: 6.2,
  stage: { w: 760, h: 288 },
  label:
    "At build time Polyroute compiles route.rs to WebAssembly and gives Farm.js a Fetch handler beside the TypeScript route; at request time Farm.js matches the URL and runs its middleware, then the Rust handler answers with one box for three bags",
  panels: [
    { id: "files", x: 16, y: 16, w: 200, h: 112, title: "src/app/api/examples" },
    { id: "compile", x: 262, y: 16, w: 228, h: 112, title: "polyroute() · build" },
    { id: "adapter", x: 536, y: 16, w: 208, h: 112, title: "Fetch handler" },
    { id: "request", x: 16, y: 160, w: 200, h: 112, title: "Request" },
    { id: "server", x: 262, y: 160, w: 228, h: 112, title: "Farm.js server" },
    { id: "handler", x: 536, y: 160, w: 208, h: 112, title: "route.rs on V8" },
  ],
  wires: {
    fc: [
      [216, 72],
      [262, 72],
    ],
    ca: [
      [490, 72],
      [536, 72],
    ],
    ah: [
      [640, 128],
      [640, 160],
    ],
    rs: [
      [216, 216],
      [262, 216],
    ],
    sh: [
      [490, 216],
      [536, 216],
    ],
  },
  frame: (t) => {
    const at = (beat: number) => beat + PULSE;
    return {
      slots: {
        files: maSub("quote/route.ts", t, 0) + maSub("packing/route.rs", t, 0.15, AMBER),
        compile:
          maSub("route.rs &rarr; WebAssembly", t, at(PR.compile)) +
          maSub("wasm32-wasip2", t, at(PR.compile) + 0.15, GREY),
        adapter:
          maSub("mounted beside route.ts", t, at(PR.adapt)) +
          maSub("same URL rules", t, at(PR.adapt) + 0.15, GREY),
        request:
          maSub("GET &hellip;/packing", t, PR.req - 0.3) +
          until(t, PR.req - 0.15, at(PR.back), "?quantity=3", "200 &middot; boxes: 1"),
        server:
          maSub("matches the file route", t, at(PR.req)) +
          maSub("runs your middleware", t, at(PR.req) + 0.15, GREY),
        handler:
          maSub("Node &middot; V8 WebAssembly", t, at(PR.mount)) +
          maSub("3 bags &rarr; 1 box", t, at(PR.run), GREEN),
      },
      wires: {
        fc: wire(t, PR.compile - 0.2, [[PR.compile]]),
        ca: wire(t, PR.adapt - 0.3, [[PR.adapt]]),
        ah: wire(t, PR.mount - 0.3, [[PR.mount]]),
        rs: wire(t, PR.req - 0.3, [[PR.req], [PR.back + 0.5, false]]),
        sh: wire(t, PR.run - 0.3, [[PR.run], [PR.back, false]]),
      },
      states: {
        files: during(t, 0, at(PR.compile)),
        compile: during(t, at(PR.compile), at(PR.adapt)),
        adapter: during(t, at(PR.adapt), at(PR.mount)),
        server: during(t, at(PR.req), at(PR.run)) ?? during(t, at(PR.back), PR.back + 0.5),
        handler: during(t, at(PR.run), at(PR.back)),
        request: during(t, PR.back + 0.5 + PULSE, PR.back + 0.5 + PULSE + 0.45),
      },
    };
  },
};

// Rust and Go beside TypeScript: one compile step, one router, and a Go handler answering.
const polyrouteLanguages: FigureSpec = {
  duration: 6.2,
  stage: { w: 760, h: 288 },
  label:
    "At build time Polyroute compiles route.rs with cargo and route.go with componentize-go into WebAssembly binaries, which ship in the server output with a JavaScript Fetch handler beside the TypeScript route; at request time Farm.js matches the URL and runs its middleware, then V8 runs the Go route's WebAssembly in the same Node process and it answers with the slug",
  panels: [
    { id: "files", x: 16, y: 16, w: 200, h: 112, title: "src/app/api" },
    { id: "compile", x: 262, y: 16, w: 228, h: 112, title: "polyroute() · build" },
    { id: "adapter", x: 536, y: 16, w: 208, h: 112, title: "Server output" },
    { id: "request", x: 16, y: 160, w: 200, h: 112, title: "Request" },
    { id: "server", x: 262, y: 160, w: 228, h: 112, title: "Farm.js server" },
    { id: "handler", x: 536, y: 160, w: 208, h: 112, title: "route.go on V8" },
  ],
  wires: {
    fc: [
      [216, 72],
      [262, 72],
    ],
    ca: [
      [490, 72],
      [536, 72],
    ],
    ah: [
      [640, 128],
      [640, 160],
    ],
    rs: [
      [216, 216],
      [262, 216],
    ],
    sh: [
      [490, 216],
      [536, 216],
    ],
  },
  frame: (t) => {
    const at = (beat: number) => beat + PULSE;
    return {
      slots: {
        files:
          maSub("hello/route.ts", t, 0) +
          maSub("primes/route.rs", t, 0.15, AMBER) +
          maSub("slug/route.go", t, 0.3, AMBER),
        compile:
          maSub("cargo &rarr; .wasm", t, at(PR.compile)) +
          maSub("componentize-go &rarr; .wasm", t, at(PR.compile) + 0.15),
        adapter:
          maSub("polyroute/&lt;hash&gt;/*.wasm", t, at(PR.adapt), AMBER) +
          maSub("JS Fetch handler", t, at(PR.adapt) + 0.15, GREY),
        request:
          maSub("GET /api/slug", t, PR.req - 0.3) +
          until(t, PR.req - 0.15, at(PR.back), "?text=Hello Farm.js", "200 &middot; hello-farm-js"),
        server:
          maSub("matches the file route", t, at(PR.req)) +
          maSub("runs your middleware", t, at(PR.req) + 0.15, GREY),
        handler:
          maSub("V8 runs the .wasm", t, at(PR.mount)) +
          maSub("&rarr; hello-farm-js", t, at(PR.run), GREEN),
      },
      wires: {
        fc: wire(t, PR.compile - 0.2, [[PR.compile]]),
        ca: wire(t, PR.adapt - 0.3, [[PR.adapt]]),
        ah: wire(t, PR.mount - 0.3, [[PR.mount]]),
        rs: wire(t, PR.req - 0.3, [[PR.req], [PR.back + 0.5, false]]),
        sh: wire(t, PR.run - 0.3, [[PR.run], [PR.back, false]]),
      },
      states: {
        files: during(t, 0, at(PR.compile)),
        compile: during(t, at(PR.compile), at(PR.adapt)),
        adapter: during(t, at(PR.adapt), at(PR.mount)),
        server: during(t, at(PR.req), at(PR.run)) ?? during(t, at(PR.back), PR.back + 0.5),
        handler: during(t, at(PR.run), at(PR.back)),
        request: during(t, PR.back + 0.5 + PULSE, PR.back + 0.5 + PULSE + 0.45),
      },
    };
  },
};

// The same page under each server-components engine. Both send the crop list as HTML and hydrate
// the counter. Islands then sends the counter's code; Flight sends the whole list again inside its
// payload, in the same document, so the list's data crosses twice.
const CROPS = ["Tomatoes", "Basil", "Kale"];
const ISL = { html: 0.5, code: 1.9, hydrate: 2.6 };
const FLT = { html: 0.7, payload: 2.1, hydrate: 3.0 };

/** A page row: its text on the left, what carried it on the right. */
const pageRow = (name: string, tag: string, tagColor: string, t: number, at: number) =>
  t < at
    ? ""
    : `<span style="display:flex;justify-content:space-between;gap:1em;opacity:${ease(
        prog(t, at, 0.3),
      ).toFixed(2)}"><span>${name}</span><span style="color:${tagColor}">${tag}</span></span>`;

const islandsFlight: FigureSpec = {
  duration: 4.4,
  stage: { w: 760, h: 232 },
  label:
    "The same page under each engine: islands sends the crop list once, as HTML, then the counter's code; React Flight sends the same HTML, then the list again inside a Flight payload in the same document, so its data crosses twice",
  panels: [
    {
      id: "server",
      x: 280,
      y: 0,
      w: 200,
      h: 48,
      flow: true,
      icon: "page",
      kicker: "Server page",
      label: "/crops",
    },
    { id: "islands", x: 0, y: 96, w: 360, h: 136, title: "Islands" },
    { id: "flight", x: 400, y: 96, w: 360, h: 136, title: "React Flight" },
  ],
  wires: {
    isl: [
      [340, 48],
      [340, 72],
      [180, 72],
      [180, 96],
    ],
    flt: [
      [420, 48],
      [420, 72],
      [580, 72],
      [580, 96],
    ],
  },
  frame: (t) => {
    const at = (beat: number) => beat + PULSE;
    const lane = (
      html: number,
      after: number,
      crop: string,
      cropColor: string,
      counter: string,
      hydrate: number,
    ) =>
      CROPS.map((name, i) =>
        pageRow(name, t < after ? "HTML" : crop, t < after ? GREY : cropColor, t, html + i * 0.12),
      ).join("") +
      pageRow(
        "Count: 4",
        t < hydrate ? "HTML" : counter,
        t < hydrate ? GREY : GREEN,
        t,
        html + CROPS.length * 0.12,
      );
    return {
      slots: {
        server: step(t, 0.2, at(FLT.payload)),
        islands: lane(at(ISL.html), at(ISL.code), "HTML", GREY, "hydrated", at(ISL.hydrate)),
        "islands:meta": t < at(ISL.code) ? "" : "+ Counter code · list sent once",
        flight: lane(
          at(FLT.html),
          at(FLT.payload),
          "HTML + payload",
          AMBER,
          "hydrated",
          at(FLT.hydrate),
        ),
        "flight:meta": t < at(FLT.payload) ? "" : "+ Flight payload · list sent twice",
      },
      wires: {
        isl: wire(t, 0.1, [[ISL.html], [ISL.code]]),
        flt: wire(t, 0.2, [[FLT.html], [FLT.payload]]),
      },
      states: {
        server: during(t, 0.2, at(FLT.html)),
        islands: during(t, at(ISL.code), at(ISL.hydrate) + 0.45),
        flight: during(t, at(FLT.payload), at(FLT.hydrate) + 0.45),
      },
    };
  },
};

// One click on a compiled counter. The build proves which text node shows `count`; the click still
// goes through React, and the update patches that node. Code the compiler cannot prove keeps
// ordinary React reconciliation.
const CC = { prove: 0.3, report: 1.0, click: 2.0, run: 2.7, patch: 3.4, fallback: 4.4 };

const compilerClick: FigureSpec = {
  duration: 5.6,
  label:
    "At build time the compiler proves which text node shows count and records the component in its report; on a click React runs the handler and the update patches that one text node, while code it cannot prove keeps ordinary React reconciliation",
  panels: [
    { id: "counter", x: 16, y: 144, w: 200, h: 112, title: "Counter" },
    { id: "build", x: 262, y: 16, w: 228, h: 112, title: "At build time" },
    { id: "click", x: 262, y: 144, w: 228, h: 112, title: "On a click" },
    { id: "unproven", x: 262, y: 272, w: 228, h: 112, title: "Anything unproven" },
    { id: "report", x: 536, y: 16, w: 208, h: 112, title: "react-compiler.json" },
    { id: "patch", x: 536, y: 144, w: 208, h: 112, title: "The update" },
    { id: "react", x: 536, y: 272, w: 208, h: 112, title: "React" },
  ],
  wires: {
    cc: [
      [216, 200],
      [262, 200],
    ],
    bc: [
      [376, 128],
      [376, 144],
    ],
    br: [
      [490, 72],
      [536, 72],
    ],
    cp: [
      [490, 200],
      [536, 200],
    ],
    cu: [
      [376, 256],
      [376, 272],
    ],
    ur: [
      [490, 328],
      [536, 328],
    ],
  },
  frame: (t) => {
    const at = (beat: number) => beat + PULSE;
    const patched = at(CC.patch);
    return {
      slots: {
        counter:
          (t < patched
            ? maSub("Count: 4", t, 0)
            : maSub(`Count: <span style="color:${GREEN}">5</span>`, t, patched)) +
          maSub("one click", t, CC.click - 0.3, GREY),
        build:
          maSub("count &rarr; one text node", t, CC.prove) +
          maSub("binding proven", t, CC.prove + 0.3, GREEN),
        report:
          maSub("Counter · compiled", t, at(CC.report)) +
          maSub("production build", t, at(CC.report) + 0.15, GREY),
        click:
          maSub("React runs the handler", t, at(CC.click)) +
          maSub("count 4 &rarr; 5", t, at(CC.click) + 0.3, GREY),
        patch:
          maSub("patches the binding", t, patched) +
          maSub("one text node changes", t, patched + 0.15, GREEN),
        unproven:
          maSub("behavior it can't prove", t, at(CC.fallback)) +
          maSub("falls back safely", t, at(CC.fallback) + 0.15, GREY),
        react:
          maSub("ordinary reconciliation", t, at(CC.fallback) + 0.5) +
          maSub("handles the update", t, at(CC.fallback) + 0.65, GREY),
      },
      wires: {
        br: wire(t, CC.report - 0.3, [[CC.report]]),
        bc: wire(t, CC.prove + 0.4, [[CC.run]]),
        cc: wire(t, CC.click - 0.3, [[CC.click]]),
        cp: wire(t, CC.patch - 0.3, [[CC.patch]]),
        cu: wire(t, CC.fallback - 0.3, [[CC.fallback]], true),
        ur: wire(t, CC.fallback + 0.2, [[CC.fallback + 0.5]], true),
      },
      states: {
        build: during(t, CC.prove, at(CC.report)) ?? during(t, CC.run, at(CC.run)),
        report: during(t, at(CC.report), at(CC.report) + 0.45),
        counter: during(t, CC.click - 0.3, at(CC.click)) ?? during(t, patched, patched + 0.45),
        click: during(t, at(CC.click), at(CC.patch)),
        patch: during(t, patched, patched + 0.45),
        unproven: t >= at(CC.fallback) ? "dim" : undefined,
        react: t >= at(CC.fallback) + 0.5 ? "dim" : undefined,
      },
    };
  },
};

/* ---------- durable agents post: a refund run that outlives its deploy ---------- */

// The post's opening story. A refund run on v12 saves its order lookup and pauses for approval. A
// deploy replaces v12 before the reviewer answers the next day, and the answer resumes the run on
// v13, which replays the saved lookup instead of loading the order again and finishes the refund.
const DA = {
  start: 0.2,
  loaded: 0.8,
  ask: 1.3,
  surface: 2.0,
  deploy: 2.7,
  live: 3.4,
  answer: 4.3,
  resume: 5.0,
  replay: 5.5,
  done: 6.9,
};
const tone = (text: string, color: string) => `<span style="color:${color}">${text}</span>`;

const durableRefund: FigureSpec = {
  duration: DA.done + PULSE + 0.5,
  stage: { w: 760, h: 288 },
  label:
    "A refund run on app v12 saves its order lookup to run storage and pauses, and the request waits in Approvals. A deploy replaces v12 with v13. The next day a reviewer approves, Infra sends a signed callback, and v13 resumes the run: it replays the saved lookup and refunds the order",
  panels: [
    { id: "v12", x: 16, y: 16, w: 212, h: 112, title: "App v12" },
    { id: "store", x: 268, y: 16, w: 220, h: 112, title: "Run storage" },
    { id: "approvals", x: 528, y: 16, w: 216, h: 112, title: "Approvals" },
    { id: "deploy", x: 16, y: 160, w: 212, h: 112, title: "Deploy" },
    { id: "v13", x: 268, y: 160, w: 220, h: 112, title: "App v13" },
    { id: "callback", x: 528, y: 160, w: 216, h: 112, title: "Infra callback" },
  ],
  wires: {
    save: [
      [228, 72],
      [268, 72],
    ],
    ask: [
      [488, 72],
      [528, 72],
    ],
    stop: [
      [122, 160],
      [122, 128],
    ],
    ship: [
      [228, 216],
      [268, 216],
    ],
    answer: [
      [636, 128],
      [636, 160],
    ],
    resume: [
      [528, 216],
      [488, 216],
    ],
    replay: [
      [378, 128],
      [378, 160],
    ],
  },
  frame: (t) => {
    const at = (beat: number) => beat + PULSE;
    const live = at(DA.live);
    const answered = at(DA.resume);
    const stored = hotAfter(t, [DA.loaded, DA.ask, DA.done]);
    return {
      slots: {
        v12:
          pageRow(
            "load-order",
            t < DA.loaded ? spinner(t) : "$36.00",
            t < DA.loaded ? GREY : GREEN,
            t,
            DA.start,
          ) +
          pageRow("approve-refund", "waiting", AMBER, t, DA.ask) +
          maSub("process exited", t, live, GREY),
        "v12:meta":
          t < DA.start
            ? ""
            : t < DA.ask
              ? "running"
              : t < live
                ? tone("interrupted", AMBER)
                : tone("exited", GREY),
        store:
          pageRow("load-order", "saved", GREEN, t, at(DA.loaded)) +
          pageRow(
            "approve-refund",
            t < answered ? "pending" : "answered",
            t < answered ? AMBER : GREEN,
            t,
            at(DA.ask),
          ) +
          pageRow("refund-order", "saved", GREEN, t, at(DA.done)),
        "store:meta": t < at(DA.loaded) ? "" : "run_7f3",
        approvals:
          maSub("Refund $36.00", t, at(DA.surface), "#ededed") +
          maSub("bag-order-123", t, at(DA.surface) + 0.15, GREY) +
          until(t, at(DA.surface) + 0.3, DA.answer, "waiting", "approved &middot; Maya"),
        "approvals:meta": t < at(DA.surface) ? "" : t < DA.answer ? "Thu 16:40" : "Fri 09:12",
        deploy:
          maSub("git push", t, DA.deploy, GREY) +
          until(t, DA.deploy + 0.15, DA.live, `building ${spinner(t)}`, "v13 is live") +
          maSub("replaces v12", t, DA.live + 0.15, GREY),
        "deploy:meta": "",
        v13:
          pageRow("load-order", "replayed", GREY, t, at(DA.replay)) +
          pageRow("approve-refund", "approved", GREEN, t, at(DA.replay) + 0.2) +
          pageRow(
            "refund-order",
            t < DA.done ? spinner(t) : "refunded",
            t < DA.done ? GREY : GREEN,
            t,
            at(DA.replay) + 0.45,
          ),
        "v13:meta":
          t < live
            ? ""
            : t < answered
              ? "ready"
              : t < at(DA.done)
                ? "resumed"
                : tone("completed", GREEN),
        callback:
          maSub("resume run_7f3", t, at(DA.answer)) +
          maSub('{"approved": true}', t, at(DA.answer) + 0.15, GREY) +
          maSub("signature verified", t, at(DA.answer) + 0.3, GREEN),
        "callback:meta": t < at(DA.answer) ? "" : "signed",
      },
      wires: {
        save: wire(t, 0.4, [[DA.loaded], [DA.ask]]),
        ask: wire(t, DA.surface - 0.4, [[DA.surface]]),
        stop: wire(t, DA.live - 0.4, [[DA.live]]),
        ship: wire(t, DA.live - 0.35, [[DA.live]]),
        answer: wire(t, DA.answer - 0.4, [[DA.answer]]),
        resume: wire(t, DA.resume - 0.4, [[DA.resume]]),
        replay: wire(t, DA.replay - 0.4, [[DA.replay], [DA.done, false]]),
      },
      states: {
        v12: t >= live ? "dim" : during(t, DA.start, at(DA.ask)),
        store: stored ? "hot" : during(t, DA.replay, at(DA.replay)),
        approvals:
          during(t, at(DA.surface), at(DA.surface) + 0.6) ??
          during(t, DA.answer - 0.2, DA.answer + 0.4),
        deploy: during(t, DA.deploy, live),
        callback: during(t, at(DA.answer), answered),
        v13: t < live ? "dim" : during(t, answered, at(DA.done)),
      },
    };
  },
};

// One server function, two callers. The ticket form calls openTicket through the action transport
// and an MCP client calls it as open_ticket. Both runs pass the same schema, middleware and handler,
// and only the agent's call shows up in Farm.js Infra as a tool call.
const SF = { form: 0.2, submit: 0.9, saved: 1.6, agent: 2.3, call: 2.9, done: 3.6 };

const serverFnTool: FigureSpec = {
  duration: SF.done + PULSE + 0.6,
  stage: { w: 760, h: 288 },
  label:
    "A ticket form and an MCP client both call the openTicket server function. Each call passes the same input schema, the withAccount middleware, which reads the form's cookie or the agent's token, and the handler. The form's call opens T-101, the agent's call opens T-102, and Farm.js Infra records the agent's call as an open_ticket tool call",
  panels: [
    { id: "form", x: 16, y: 16, w: 212, h: 112, title: "Ticket form" },
    { id: "agent", x: 16, y: 160, w: 212, h: 112, title: "MCP client" },
    { id: "fn", x: 268, y: 16, w: 220, h: 256, title: "openTicket" },
    { id: "tickets", x: 528, y: 16, w: 216, h: 112, title: "Tickets" },
    { id: "infra", x: 528, y: 160, w: 216, h: 112, title: "Farm.js Infra" },
  ],
  wires: {
    submit: [
      [228, 72],
      [268, 72],
    ],
    call: [
      [228, 216],
      [268, 216],
    ],
    save: [
      [488, 72],
      [528, 72],
    ],
    report: [
      [488, 216],
      [528, 216],
    ],
  },
  frame: (t) => {
    const at = (beat: number) => beat + PULSE;
    const agentRun = t >= at(SF.call);
    const handled = agentRun ? t >= SF.done : t >= SF.saved;
    return {
      slots: {
        form:
          maSub("ada@example.com", t, SF.form) +
          maSub("Refund for order 123", t, SF.form + 0.15, GREY) +
          until(t, SF.submit, at(SF.saved), "sending", "T-101 opened"),
        "form:meta": t < SF.form ? "" : "browser",
        agent:
          maSub("tools/call open_ticket", t, SF.agent) +
          maSub("grace@example.com", t, SF.agent + 0.15, GREY) +
          until(t, SF.call, at(SF.done), "sending", "T-102 opened"),
        "agent:meta": t < SF.agent ? "" : "bearer token",
        fn:
          pageRow("caller", agentRun ? "MCP" : "form", GREY, t, at(SF.submit)) +
          pageRow("input schema", "valid", GREEN, t, at(SF.submit) + 0.15) +
          pageRow("withAccount", agentRun ? "token" : "cookie", GREEN, t, at(SF.submit) + 0.3) +
          pageRow(
            "handler",
            handled ? (agentRun ? "T-102" : "T-101") : spinner(t),
            handled ? GREEN : GREY,
            t,
            at(SF.submit) + 0.45,
          ) +
          maSub("one pipeline for both", t, at(SF.done), GREY),
        "fn:meta": t < at(SF.submit) ? "" : "server function",
        tickets:
          pageRow("T-101", "form", GREY, t, at(SF.saved)) +
          pageRow("T-102", "MCP", GREY, t, at(SF.done)),
        "tickets:meta": "",
        infra:
          maSub("open_ticket", t, at(SF.done)) +
          maSub("success", t, at(SF.done) + 0.15, GREEN) +
          maSub("arguments &middot; result", t, at(SF.done) + 0.3, GREY),
        "infra:meta": t < at(SF.done) ? "" : "tool call",
      },
      wires: {
        submit: wire(t, 0.4, [[SF.submit], [SF.saved, false]]),
        call: wire(t, SF.call - 0.4, [[SF.call], [SF.done, false]]),
        save: wire(t, SF.saved - 0.4, [[SF.saved], [SF.done]]),
        report: wire(t, SF.done - 0.4, [[SF.done]]),
      },
      states: {
        form: during(t, SF.submit, at(SF.saved)),
        agent: t < SF.agent ? "dim" : during(t, SF.call, at(SF.done)),
        fn: hotAfter(t, [SF.submit, SF.call]) ? "hot" : undefined,
        tickets: hotAfter(t, [SF.saved, SF.done]) ? "hot" : undefined,
        infra: t < at(SF.done) ? "dim" : hotAfter(t, [SF.done]) ? "hot" : undefined,
      },
    };
  },
};

// The post's title as a ladder: the agent on the left and the website on the right are wired into
// the same three rungs. Maya's approval resumes the refund run, whose refund step calls refundOrder
// as maya through the build's /api/agent. Her later click on the order page reaches the same
// function as maya through the same build at /, and the function's own check refuses a second refund.
const AW_RUNGS: [string, IconKey, string, string][] = [
  ["fn", "tool", "Same function", "refundOrder"],
  ["auth", "key", "Same auth", "withCaller"],
  ["deploy", "farm", "One deploy", ".farm/.output"],
];
const AW_SIDES = {
  agent: {
    start: 0.3,
    rows: [
      ["refund step", "refunded", GREEN],
      ["caller", "maya", GREEN],
      ["served at", "/api/agent", "#c6c6c6"],
    ],
  },
  page: {
    start: 2.9,
    rows: [
      ["Refund button", "already refunded", AMBER],
      ["caller", "maya", GREEN],
      ["served at", "/", "#c6c6c6"],
    ],
  },
} as const;
type AwSide = keyof typeof AW_SIDES;
const AW_STAGE = { w: 760, h: 272 };
const AW_SIDE_W = 196;
const AW_PILL = { x: 246, w: 268, h: 56 };
const awRungY = (i: number) => 72 + i * 80;
/** When a caller's call leaves for rung i, when the rung answers, and when the answer lands. */
const awBeats = (side: AwSide, i: number) => {
  const out = AW_SIDES[side].start + 0.4 + i * 0.3;
  const back = out + PULSE + 0.15;
  return { out, back, landed: back + PULSE };
};
const AW_END = awBeats("page", AW_RUNGS.length - 1).landed;

/** A label over a value, pinned to its rung's height and set against the side facing the rungs. */
const awRow = (side: AwSide, i: number, t: number) => {
  const [name, value, color] = AW_SIDES[side].rows[i];
  const { out, landed } = awBeats(side, i);
  const answer =
    t >= landed
      ? fade(value, t, landed)
      : t >= out
        ? `<span style="color:${GREY}">${spinner(t)}</span>`
        : "";
  return `<span style="position:absolute;left:1.2em;right:1.2em;top:${((awRungY(i) / AW_STAGE.h) * 100).toFixed(2)}%;transform:translateY(-50%);display:flex;flex-direction:column;gap:0.2em;align-items:${side === "agent" ? "flex-end" : "flex-start"};white-space:nowrap"><span style="color:#6e6e6e;font-size:0.68em;letter-spacing:0.08em;text-transform:uppercase">${name}</span><span style="color:${color};min-height:1.6em">${answer}</span></span>`;
};

const agentWebsite: FigureSpec = {
  duration: AW_END + 0.6,
  stage: AW_STAGE,
  label:
    "An agent and a website wired into the same three things in one app. Maya approves the refund run, its refund step calls the refundOrder server function, withCaller reads maya, and the build serves the call at /api/agent, so the order is refunded. When Maya then clicks Refund on the order page, the same refundOrder answers already refunded, withCaller again reads maya, and the same build serves the page at /",
  panels: [
    { id: "agent", x: 0, y: 0, w: AW_SIDE_W, h: AW_STAGE.h, title: "Agent" },
    ...AW_RUNGS.map(([id, icon, kicker, label], i) => ({
      id,
      x: AW_PILL.x,
      y: awRungY(i) - AW_PILL.h / 2,
      w: AW_PILL.w,
      h: AW_PILL.h,
      flow: true,
      icon,
      kicker,
      label,
    })),
    { id: "page", x: AW_STAGE.w - AW_SIDE_W, y: 0, w: AW_SIDE_W, h: AW_STAGE.h, title: "Website" },
  ],
  wires: Object.fromEntries(
    AW_RUNGS.flatMap(([id], i): [string, [number, number][]][] => [
      [
        `agent-${id}`,
        [
          [AW_SIDE_W, awRungY(i)],
          [AW_PILL.x, awRungY(i)],
        ],
      ],
      [
        `page-${id}`,
        [
          [AW_STAGE.w - AW_SIDE_W, awRungY(i)],
          [AW_PILL.x + AW_PILL.w, awRungY(i)],
        ],
      ],
    ]),
  ),
  frame: (t) => {
    const slots: Record<string, string> = {
      agent: AW_RUNGS.map((_, i) => awRow("agent", i, t)).join(""),
      "agent:meta": fade("refund run", t, AW_SIDES.agent.start),
      page: AW_RUNGS.map((_, i) => awRow("page", i, t)).join(""),
      "page:meta": fade("order page", t, AW_SIDES.page.start),
    };
    const wires: Record<string, WireFrame> = {};
    const states: Record<string, PanelState | undefined> = {
      agent: busy(t, AW_SIDES.agent.start, awBeats("agent", AW_RUNGS.length - 1).landed),
      page:
        t < AW_SIDES.page.start - 0.3
          ? "dim"
          : busy(t, AW_SIDES.page.start, awBeats("page", AW_RUNGS.length - 1).landed),
    };
    AW_RUNGS.forEach(([id], i) => {
      const agent = awBeats("agent", i);
      const page = awBeats("page", i);
      const reached = [agent.out + PULSE, page.out + PULSE];
      slots[id] =
        `<span style="color:#8a8a8a;font-size:0.72em;white-space:nowrap">${fade("agent", t, reached[0])}${fade(" &middot; website", t, reached[1])}</span>`;
      states[id] = hotAfter(t, [agent.out, page.out]) ? "hot" : undefined;
      wires[`agent-${id}`] = wire(t, 0.1 + i * 0.08, [[agent.out], [agent.back, false]]);
      wires[`page-${id}`] = wire(t, AW_SIDES.page.start - 0.3 + i * 0.08, [
        [page.out],
        [page.back, false],
      ]);
    });
    return { slots, wires, states };
  },
};

/* ---------- compilers post: one swap, four builds ---------- */

// The post's swap row as a race: one click swaps rows 2 and 999 in four builds of the same table,
// and each bar grows at the same rate until that build's main thread is done. The numbers are the
// post's medians (benchmarks/react-optimizer, results/latest.json); the moved rows are the row nodes
// each build reinserted.
const CS_BUILDS: [
  id: string,
  icon: IconKey,
  kicker: string,
  label: string,
  ms: number,
  moved: number,
][] = [
  ["react", "react", "No compiler", "React", 86.8, 997],
  ["rc", "react", "Memoizes renders", "React Compiler", 86.5, 997],
  ["million", "tool", "Compiles blocks", "Million.js auto", 86.2, 997],
  ["farm", "farm", "Owns the rows", "Farm.js compiler", 11.4, 2],
];
const CS_STAGE = { w: 760, h: 272 };
const CS_LIST_W = 196;
const CS_PILL = { x: 246, w: 514, h: 52 };
const csRungY = (i: number) => 40 + i * 64;
const CS_CLICK = 0.5;
const CS_START = CS_CLICK + PULSE;
/** Seconds of animation per millisecond of main-thread time, so the slowest bar fills in 2.6 s. */
const CS_RATE = 2.6 / Math.max(...CS_BUILDS.map(([, , , , ms]) => ms));
const csDone = (ms: number) => CS_START + ms * CS_RATE;
const CS_END = csDone(Math.max(...CS_BUILDS.map(([, , , , ms]) => ms)));

const csRow = (label: string, color: string) =>
  `<span style="display:flex;justify-content:space-between;color:${color}"><span>${label}</span></span>`;

const compilerSwap: FigureSpec = {
  duration: CS_END + 0.9,
  stage: CS_STAGE,
  label: `One click swaps rows 2 and 999 of a 1,000-row keyed table, built four ways from the same source. Main-thread time from the click to the painted frame, median: ${CS_BUILDS.map(([, , , label, ms, moved]) => `${label} ${ms} ms with ${moved} rows reinserted`).join("; ")}`,
  panels: [
    { id: "list", x: 0, y: 0, w: CS_LIST_W, h: CS_STAGE.h, title: "Swap rows" },
    ...CS_BUILDS.map(([id, icon, kicker, label], i) => ({
      id,
      x: CS_PILL.x,
      y: csRungY(i) - CS_PILL.h / 2,
      w: CS_PILL.w,
      h: CS_PILL.h,
      flow: true,
      icon,
      kicker,
      label,
    })),
  ],
  wires: Object.fromEntries(
    CS_BUILDS.map(([id], i): [string, [number, number][]] => [
      id,
      [
        [CS_LIST_W, CS_STAGE.h / 2],
        [CS_LIST_W + 24, CS_STAGE.h / 2],
        [CS_LIST_W + 24, csRungY(i)],
        [CS_PILL.x, csRungY(i)],
      ],
    ]),
  ),
  frame: (t) => {
    const swapped = t >= CS_START;
    const rows = [
      ["row 1", "#929292"],
      [swapped ? "row 999" : "row 2", swapped ? GREEN : "#c6c6c6"],
      ["&#8942;", "#6e6e6e"],
      ["row 998", "#929292"],
      [swapped ? "row 2" : "row 999", swapped ? GREEN : "#c6c6c6"],
    ];
    const slots: Record<string, string> = {
      list: `<span style="display:flex;flex-direction:column;gap:0.55em;padding-top:0.4em">${rows
        .map(([label, color]) => csRow(label, color))
        .join("")}</span>`,
      "list:meta": fade("1,000 rows", t, 0.1),
    };
    const wires: Record<string, WireFrame> = {};
    const states: Record<string, PanelState | undefined> = {
      list: during(t, CS_CLICK - 0.2, CS_START),
    };
    for (const [id, , , , ms, moved] of CS_BUILDS) {
      const done = csDone(ms);
      const fill = t < CS_START ? 0 : Math.min(1, (t - CS_START) / (done - CS_START));
      const value =
        t >= done
          ? fade(`${ms} ms &middot; ${moved} moved`, t, done)
          : t >= CS_START
            ? `<span style="color:${GREY}">${spinner(t)}</span>`
            : "";
      const bar = id === "farm" ? GREEN : "#8a8a8a";
      slots[id] =
        `<span style="display:flex;align-items:center;gap:0.8em;font-size:0.78em;white-space:nowrap"><span style="position:relative;display:inline-block;width:5.5em;height:0.42em;background:rgba(255,255,255,0.08)"><span style="position:absolute;left:0;top:0;bottom:0;width:${(fill * (ms / Math.max(...CS_BUILDS.map(([, , , , v]) => v))) * 100).toFixed(2)}%;background:${bar}"></span></span><span style="display:inline-block;width:10.5em;color:${id === "farm" && t >= done ? GREEN : "#c6c6c6"}">${value}</span></span>`;
      states[id] = busy(t, CS_START, done);
      wires[id] = wire(t, 0.1, [[CS_CLICK]]);
    }
    return { slots, wires, states };
  },
};

/* ---------- why-farmjs post: every caller, one app, any host ---------- */

// The pitch as one picture. A person's Refund button, an agent's refund_order tool call, and a
// phone's native screen each reach the same app: its routes, server functions, auth check, and
// agents. That one build then deploys to the host the team already uses.
const OA_CALLERS: [id: string, icon: IconKey, kicker: string, label: string][] = [
  ["person", "browser", "Person", "Refund button"],
  ["agent", "agent", "Agent", "refund_order"],
  ["phone", "phone", "Phone", "Native screen"],
];
// The four first-class targets, then three of Nitro's presets.
const OA_HOSTS: [host: string, kind: "target" | "preset"][] = [
  ["Vercel", "target"],
  ["Cloudflare", "target"],
  ["Netlify", "target"],
  ["Node", "target"],
  ["Bun", "preset"],
  ["Deno Deploy", "preset"],
  ["AWS Lambda", "preset"],
];
const OA_STAGE = { w: 760, h: 272 };
const OA_PILL = { w: 220, h: 56 };
const OA_APP = { x: 260, w: 260 };
const OA_DEPLOY = { x: 560, w: 200 };
const oaRungY = (i: number) => 56 + i * 80;
/** When caller i's call leaves, when the app answers, and when the answer lands. */
const oaBeats = (i: number) => {
  const out = 0.3 + i * 0.8;
  const back = out + PULSE + 0.15;
  return { out, arrive: out + PULSE, back, landed: back + PULSE };
};
const OA_BUILD = oaBeats(OA_CALLERS.length - 1).landed + 0.3;
const OA_END = OA_BUILD + PULSE + 0.15 * OA_HOSTS.length;

const oneApp: FigureSpec = {
  duration: OA_END + 0.6,
  stage: OA_STAGE,
  label:
    "A person clicks Refund in the browser, an agent calls the refund_order tool, and a phone opens a native screen. All three reach the same app: its routes in src/app, the refundOrder server function, the withCaller auth check, the MCP tools at /api/mcp, the agents in src/agents with their runs at /api/agent, web and native screens, and a Markdown version of every page. That one build then deploys to a first-class target, Vercel, Cloudflare, Netlify, or Node, or through a Nitro preset to Bun, Deno Deploy, or AWS Lambda",
  panels: [
    ...OA_CALLERS.map(([id, icon, kicker, label], i) => ({
      id,
      x: 0,
      y: oaRungY(i) - OA_PILL.h / 2,
      w: OA_PILL.w,
      h: OA_PILL.h,
      flow: true,
      icon,
      kicker,
      label,
    })),
    { id: "app", x: OA_APP.x, y: 0, w: OA_APP.w, h: OA_STAGE.h, title: "Your app" },
    { id: "deploy", x: OA_DEPLOY.x, y: 0, w: OA_DEPLOY.w, h: OA_STAGE.h, title: "Deploy" },
  ],
  wires: {
    ...Object.fromEntries(
      OA_CALLERS.map(([id], i): [string, [number, number][]] => [
        id,
        [
          [OA_PILL.w, oaRungY(i)],
          [OA_APP.x, oaRungY(i)],
        ],
      ]),
    ),
    build: [
      [OA_APP.x + OA_APP.w, OA_STAGE.h / 2],
      [OA_DEPLOY.x, OA_STAGE.h / 2],
    ],
  },
  frame: (t) => {
    const slots: Record<string, string> = {};
    const wires: Record<string, WireFrame> = {};
    const states: Record<string, PanelState | undefined> = {};
    OA_CALLERS.forEach(([id], i) => {
      const { out, back, landed } = oaBeats(i);
      slots[id] = step(t, out, landed);
      states[id] = t < out - 0.3 ? "dim" : busy(t, out, landed);
      wires[id] = wire(t, Math.max(0.05, out - 0.3), [[out], [back, false]]);
    });
    const [person, agent, phone] = OA_CALLERS.map((_, i) => oaBeats(i).arrive);
    slots.app =
      pageRow("routes", "src/app", GREY, t, person) +
      pageRow("functions", "refundOrder", GREEN, t, person + 0.15) +
      pageRow("auth", "withCaller", GREEN, t, person + 0.3) +
      pageRow("tools", "/api/mcp", GREEN, t, agent) +
      pageRow("agents", "src/agents", GREEN, t, agent + 0.15) +
      pageRow("agent runs", "/api/agent", GREEN, t, agent + 0.3) +
      pageRow("screens", "web &middot; native", GREEN, t, phone) +
      pageRow("markdown", "every page", GREEN, t, phone + 0.15);
    slots["app:meta"] = fade("one codebase", t, person);
    states.app = hotAfter(
      t,
      OA_CALLERS.map((_, i) => oaBeats(i).out),
    )
      ? "hot"
      : undefined;
    const built = OA_BUILD + PULSE;
    slots.deploy = OA_HOSTS.map(([host, kind], i) =>
      pageRow(host, kind, kind === "target" ? GREEN : GREY, t, built + i * 0.15),
    ).join("");
    slots["deploy:meta"] = fade("one build", t, built);
    states.deploy = t < OA_BUILD - 0.3 ? "dim" : hotAfter(t, [OA_BUILD]) ? "hot" : undefined;
    wires.build = wire(t, OA_BUILD - 0.3, [[OA_BUILD]]);
    return { slots, wires, states };
  },
};

const MF_CALLERS: readonly [string, IconKey, string, string][] = [
  ["cli", "tool", "0-RTT local", "farm mcp"],
  ["mount", "page", "projection", "./tools/<name>"],
  ["fuse", "agent", "Linux FUSE", "mcpfs-fusefs"],
];

const MF_ENDPOINTS: readonly [string, string][] = [
  ["/mcp", "default"],
  ["/api/mcp", "@farm.js/mcp"],
  ["createEndpoint", "routes"],
  ["createServerFn", "actions"],
  ["defineTool", "standalone"],
  ["defineSkill", "skill://"],
];

const mcpfsMount: FigureSpec = {
  duration: OA_END + 0.6,
  stage: OA_STAGE,
  label:
    "An agent uses farm mcp on macOS, Windows, or Linux, runs projected tool shims, or mounts with mcpfs-fusefs on Linux. All three share a local catalog cache with 0-RTT search and --help, SHA-256 verified skill:// files, and a TTL resource cache invalidated on tool calls, backed by one Farm.js Streamable HTTP MCP endpoint serving default /mcp pages, API routes, server functions, standalone tools, resources, prompts, and skills.",
  panels: [
    ...MF_CALLERS.map(([id, icon, kicker, label], i) => ({
      id,
      x: 0,
      y: oaRungY(i) - OA_PILL.h / 2,
      w: OA_PILL.w,
      h: OA_PILL.h,
      flow: true,
      icon,
      kicker,
      label,
    })),
    { id: "cache", x: OA_APP.x, y: 0, w: OA_APP.w, h: OA_STAGE.h, title: "Local projection" },
    { id: "server", x: OA_DEPLOY.x, y: 0, w: OA_DEPLOY.w, h: OA_STAGE.h, title: "Farm.js MCP" },
  ],
  wires: {
    ...Object.fromEntries(
      MF_CALLERS.map(([id], i): [string, [number, number][]] => [
        id,
        [
          [OA_PILL.w, oaRungY(i)],
          [OA_APP.x, oaRungY(i)],
        ],
      ]),
    ),
    sync: [
      [OA_APP.x + OA_APP.w, OA_STAGE.h / 2],
      [OA_DEPLOY.x, OA_STAGE.h / 2],
    ],
  },
  frame: (t) => {
    const slots: Record<string, string> = {};
    const wires: Record<string, WireFrame> = {};
    const states: Record<string, PanelState | undefined> = {};
    MF_CALLERS.forEach(([id], i) => {
      const { out, back, landed } = oaBeats(i);
      slots[id] = step(t, out, landed);
      states[id] = t < out - 0.3 ? "dim" : busy(t, out, landed);
      wires[id] = wire(t, Math.max(0.05, out - 0.3), [[out], [back, false]]);
    });
    const [cli, mount, fuse] = MF_CALLERS.map((_, i) => oaBeats(i).arrive);
    slots.cache =
      pageRow("search", "0-RTT local", GREEN, t, cli) +
      pageRow("--help", "embedded", GREEN, t, cli + 0.15) +
      pageRow("tools/", "flag shims", GREEN, t, mount) +
      pageRow("skills/", "SHA-256", GREEN, t, mount + 0.15) +
      pageRow("resources/", "TTL cache", GREEN, t, fuse) +
      pageRow("ETag", "drift check", GREY, t, fuse + 0.15);
    slots["cache:meta"] = fade("no raw tokens", t, cli);
    states.cache = hotAfter(
      t,
      MF_CALLERS.map((_, i) => oaBeats(i).out),
    )
      ? "hot"
      : undefined;
    const synced = OA_BUILD + PULSE;
    slots.server = MF_ENDPOINTS.map(([name, kind], i) =>
      pageRow(name, kind, kind === "default" ? GREY : GREEN, t, synced + i * 0.15),
    ).join("");
    slots["server:meta"] = fade("Streamable HTTP", t, synced);
    states.server = t < OA_BUILD - 0.3 ? "dim" : hotAfter(t, [OA_BUILD]) ? "hot" : undefined;
    wires.sync = wire(t, OA_BUILD - 0.3, [[OA_BUILD]]);
    return { slots, wires, states };
  },
};

/* ---------- Farm.js Mini post: one page file, every reader ---------- */

// The post's title as a request log. Mini renders the page file once, before the server listens.
// Then four readers ask in turn, each for its own format, and the page doesn't run again.
const MR_EXPORTS: [role: string, name: string][] = [
  ["Title and date", "metadata"],
  ["For agents", "markdown"],
  ["For people", "Page()"],
];
const MR_READERS: {
  id: string;
  icon: IconKey;
  kicker: string;
  label: string;
  format: string;
  url: string;
}[] = [
  {
    id: "person",
    icon: "browser",
    kicker: "Person",
    label: "Opens the guide",
    format: "HTML",
    url: "/docs/start",
  },
  {
    id: "search",
    icon: "globe",
    kicker: "Search engine",
    label: "Crawls the site",
    format: "Sitemap",
    url: "/sitemap.xml",
  },
  {
    id: "agent",
    icon: "agent",
    kicker: "Agent",
    label: "Asks for Markdown",
    format: "Markdown",
    url: "/docs/start.md",
  },
  {
    id: "client",
    icon: "tool",
    kicker: "MCP client",
    label: "Calls read_page",
    format: "MCP",
    url: "/mcp",
  },
];
const MR_STAGE = { w: 760, h: 272 };
const MR_PAGE_W = 180;
const MR_MINI = { x: 232, w: 256 };
const MR_PILL = { x: 540, w: 220, h: 48 };
const mrReaderY = (i: number) => 68 + i * 60;
/** The middle of the space under a panel's header, where the page meets Mini. */
const MR_MIDDLE = mrReaderY(1.5);
const MR_RENDER = 0.9;
const MR_RENDERED = MR_RENDER + PULSE;
/** When reader i's request leaves, when Mini answers, and when the answer lands. */
const mrBeats = (i: number) => {
  const out = 2.2 + i * 0.7;
  const back = out + PULSE + 0.1;
  return { out, back, landed: back + PULSE };
};
const MR_END = mrBeats(MR_READERS.length - 1).landed;

/** A label over a value at stage height `y`, with an optional status on the right. */
const mrRow = (y: number, name: string, value: string, t: number, at: number, status = "") =>
  t < at
    ? ""
    : `<span style="position:absolute;left:1.2em;right:1.2em;top:${((y / MR_STAGE.h) * 100).toFixed(2)}%;transform:translateY(-50%);display:flex;align-items:center;justify-content:space-between;white-space:nowrap;opacity:${ease(prog(t, at, 0.3)).toFixed(2)}"><span style="display:flex;flex-direction:column;gap:0.2em"><span style="color:#6e6e6e;font-size:0.68em;letter-spacing:0.08em;text-transform:uppercase">${name}</span><span style="color:#c6c6c6">${value}</span></span>${status}</span>`;

const miniReaders: FigureSpec = {
  duration: MR_END + 0.6,
  stage: MR_STAGE,
  label:
    "One page file exports metadata, markdown, and the page itself. Farm.js Mini renders it once, before the server listens. Then a person opens /docs/start and gets HTML, a search engine reads /sitemap.xml, an agent reads the Markdown at /docs/start.md, and an MCP client calls read_page at /mcp. Every request gets a 200 and the page doesn't run again",
  panels: [
    { id: "page", x: 0, y: 0, w: MR_PAGE_W, h: MR_STAGE.h, title: "Your page" },
    { id: "mini", x: MR_MINI.x, y: 0, w: MR_MINI.w, h: MR_STAGE.h, title: "Farm.js Mini" },
    ...MR_READERS.map(({ id, icon, kicker, label }, i) => ({
      id,
      x: MR_PILL.x,
      y: mrReaderY(i) - MR_PILL.h / 2,
      w: MR_PILL.w,
      h: MR_PILL.h,
      flow: true,
      icon,
      kicker,
      label,
    })),
  ],
  wires: {
    render: [
      [MR_PAGE_W, MR_MIDDLE],
      [MR_MINI.x, MR_MIDDLE],
    ],
    ...Object.fromEntries(
      MR_READERS.map(({ id }, i): [string, [number, number][]] => [
        id,
        [
          [MR_PILL.x, mrReaderY(i)],
          [MR_MINI.x + MR_MINI.w, mrReaderY(i)],
        ],
      ]),
    ),
  },
  frame: (t) => {
    const slots: Record<string, string> = {
      page: MR_EXPORTS.map(([role, name], i) =>
        mrRow(MR_MIDDLE + (i - 1) * 60, role, name, t, 0.2 + i * 0.15),
      ).join(""),
      "page:meta": fade("start.ts", t, 0.2),
      mini: MR_READERS.map(({ format, url }, i) => {
        const answered = mrBeats(i).back;
        const status = `<span style="color:${GREEN}">${fade("200", t, answered)}</span>`;
        return mrRow(mrReaderY(i), format, url, t, MR_RENDERED + i * 0.12, status);
      }).join(""),
      "mini:meta": fade("rendered once", t, MR_RENDERED),
    };
    const wires: Record<string, WireFrame> = { render: wire(t, 0.35, [[MR_RENDER]]) };
    const states: Record<string, PanelState | undefined> = {
      page: busy(t, 0.2, MR_RENDERED),
      mini: hotAfter(t, [MR_RENDER, ...MR_READERS.map((_, i) => mrBeats(i).out)])
        ? "hot"
        : undefined,
    };
    MR_READERS.forEach(({ id }, i) => {
      const { out, back, landed } = mrBeats(i);
      slots[id] = step(t, out, landed);
      states[id] = t < out - 0.3 ? "dim" : busy(t, out, landed);
      wires[id] = wire(t, out - 0.3, [[out], [back, false]]);
    });
    return { slots, wires, states };
  },
};

export const FIGURES: Record<FigureKind, FigureSpec> = {
  integration,
  agents,
  webmcp,
  preview,
  runtimes,
  "mcp-code": mcpCode,
  "webmcp-code": webmcpCode,
  "agents-code": agentsCode,
  viby,
  "agents-flow": agentsFlow,
  "agents-flow-stacked": agentsFlowStacked,
  "agents-deploy": agentsDeploy,
  "agents-connect": agentsConnect,
  "agents-site": agentsSite,
  "agents-observe": agentsObserve,
  "landing-markdown": landingMarkdown,
  "landing-strata": landingStrata,
  "landing-backends": landingBackends,
  "landing-mobile": landingMobile,
  "agent-layers": agentLayers,
  "agent-authorize": agentAuthorize,
  "ast-native": astNative,
  "mobile-arch": mobileArch,
  "agent-scan": agentScan,
  "renderer-seams": rendererSeams,
  "checkout-order": checkoutOrder,
  polyroute,
  "polyroute-languages": polyrouteLanguages,
  "islands-flight": islandsFlight,
  "compiler-click": compilerClick,
  "durable-refund": durableRefund,
  "server-fn-tool": serverFnTool,
  "agent-website": agentWebsite,
  "compiler-swap": compilerSwap,
  "one-app": oneApp,
  "mcpfs-mount": mcpfsMount,
  "mini-readers": miniReaders,
};

// Build above request, in the order they happen; the rail is the build mounting the Go handler.
polyrouteLanguages.narrow = {
  stage: { w: 360, h: 696 },
  panels: [
    { id: "files", x: 0, y: 0, w: 340, h: 104, title: "src/app/api" },
    { id: "compile", x: 0, y: 132, w: 340, h: 88, title: "polyroute() · build" },
    { id: "adapter", x: 0, y: 248, w: 340, h: 88, title: "Server output" },
    { id: "request", x: 0, y: 376, w: 340, h: 88, title: "Request" },
    { id: "server", x: 0, y: 492, w: 340, h: 88, title: "Farm.js server" },
    { id: "handler", x: 0, y: 608, w: 340, h: 88, title: "route.go on V8" },
  ],
  wires: {
    fc: [
      [170, 104],
      [170, 132],
    ],
    ca: [
      [170, 220],
      [170, 248],
    ],
    ah: [
      [340, 292],
      [352, 292],
      [352, 652],
      [340, 652],
    ],
    rs: [
      [170, 464],
      [170, 492],
    ],
    sh: [
      [170, 580],
      [170, 608],
    ],
  },
};

// The two callers stack, so a phone reads the refused run above the one that completes.
agentAuthorize.narrow = {
  stage: { w: 360, h: 660 },
  panels: [
    {
      id: "call",
      x: 10,
      y: 0,
      w: 340,
      h: 48,
      flow: true,
      icon: "tool",
      kicker: "tools/call",
      label: "create_project",
    },
    { id: "reader", x: 10, y: 96, w: 340, h: 250, title: "Bearer demo-reader" },
    { id: "writer", x: 10, y: 382, w: 340, h: 250, title: "Bearer demo-writer" },
  ],
  wires: {
    read: [
      [180, 48],
      [180, 96],
    ],
    write: [
      [180, 346],
      [180, 382],
    ],
  },
};

/** SVG path with rounded elbows through the given stage points. */
export function roundPath(points: [number, number][], radius = 12): string {
  let d = `M${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    const la = Math.hypot(x1 - x0, y1 - y0);
    const lb = Math.hypot(x2 - x1, y2 - y1);
    const a = Math.min(radius, la / 2);
    const b = Math.min(radius, lb / 2);
    d += ` L${x1 - ((x1 - x0) / la) * a} ${y1 - ((y1 - y0) / la) * a}`;
    d += ` Q${x1} ${y1} ${x1 + ((x2 - x1) / lb) * b} ${y1 + ((y2 - y1) / lb) * b}`;
  }
  const [lx, ly] = points[points.length - 1];
  return `${d} L${lx} ${ly}`;
}
