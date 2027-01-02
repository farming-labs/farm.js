// @vitest-environment jsdom
import { Authenticated, ConvexProviderWithAuth, Unauthenticated } from "convex/react";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readTokenAuth, refreshConvexAuth } from "../token-auth.js";

import type { ConvexReactClient } from "convex/react";
import type { Root } from "react-dom/client";

const TOKEN_PATH = "/api/auth/convex/token";

type FetchToken = (args: { forceRefreshToken: boolean }) => Promise<string | null | undefined>;

/** Stands in for the Convex connection: it takes every token it is given. */
class RecordingClient {
  starts = 0;
  fetchToken: FetchToken | undefined;
  #onChange: ((isAuthenticated: boolean) => void) | undefined;

  setAuth(fetchToken: FetchToken, onChange: (isAuthenticated: boolean) => void): void {
    this.starts += 1;
    this.fetchToken = fetchToken;
    this.#onChange = onChange;
    void fetchToken({ forceRefreshToken: false }).then((token) => onChange(Boolean(token)));
  }

  /** What Convex does shortly before a token expires. */
  async refresh(): Promise<string | null | undefined> {
    const token = await this.fetchToken?.({ forceRefreshToken: true });
    if (!token) this.#onChange?.(false);
    return token;
  }

  clearAuth(): void {
    this.fetchToken = undefined;
  }
}

let issued = 0;

function reversed(claims: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(claims).reverse());
}

/** A JWT as auth servers sign it: another one for every request, in base64url. */
function signToken(claims: Record<string, unknown>): string {
  issued += 1;
  const issuedAt = 1_767_000_000 + issued;
  const perToken = { iat: issuedAt, nbf: issuedAt, exp: issuedAt + 900, jti: `token-${issued}` };
  // Two servers need not write the claims in the same order.
  const payload = issued % 2 ? { ...claims, ...perToken } : { ...perToken, ...reversed(claims) };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256" })}.${encode(payload)}.signature-${issued}`;
}

const ada = { sub: "user_1", name: "Ada Łovelace ~~~???", sessionId: "session_1" };
const signedIn = (claims: Record<string, unknown>) => () =>
  Promise.resolve(Response.json({ token: signToken(claims) }));
const signedOut = () => Promise.resolve(new Response("Unauthorized", { status: 401 }));
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const answering = (status: number) => () => Promise.resolve(new Response("", { status }));
const failing = answering(502);

let answer: () => Promise<Response>;
let client: RecordingClient;
let root: Root;

function Draft() {
  const [openedAt] = useState(() => `draft-${++issued}`);
  return createElement("p", null, openedAt);
}

async function open(): Promise<void> {
  await act(async () => {
    root.render(
      createElement(
        ConvexProviderWithAuth,
        {
          client: client as unknown as ConvexReactClient,
          useAuth: readTokenAuth(TOKEN_PATH),
        } as never,
        createElement(Authenticated, null, createElement(Draft)),
        createElement(Unauthenticated, null, "signed out"),
      ),
    );
  });
}

const focusWindow = () => act(async () => void window.dispatchEvent(new Event("focus")));
const readPage = () => document.body.textContent;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => answer()),
  );
  answer = signedIn(ada);
  client = new RecordingClient();
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the browser's Convex auth", () => {
  it("keeps the connection and the page when the window regains focus", async () => {
    await open();
    const draft = readPage();
    expect(draft).toMatch(/^draft-/);

    await focusWindow();
    await focusWindow();

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(readPage()).toBe(draft);
    expect(client.starts).toBe(1);
  });

  it("starts again for another visitor, another session and changed claims", async () => {
    await open();

    for (const [index, claims] of [
      { ...ada, sub: "user_2" },
      { ...ada, sub: "user_2", sessionId: "session_2" },
      { ...ada, sub: "user_2", sessionId: "session_2", organization: "org_1" },
    ].entries()) {
      answer = signedIn(claims);
      await act(async () => refreshConvexAuth());
      expect(client.starts).toBe(index + 2);
    }
  });

  it("compares tokens that are not JWTs as they are", async () => {
    answer = () => Promise.resolve(Response.json({ token: "opaque-1" }));
    await open();
    await focusWindow();
    expect(client.starts).toBe(1);

    answer = () => Promise.resolve(Response.json({ token: "opaque-2" }));
    await focusWindow();
    expect(client.starts).toBe(2);
  });

  it.each([
    ["the connection is down", offline],
    ["the server fails", failing],
    ["the server answers 408", answering(408)],
    ["the server answers 429", answering(429)],
  ])("keeps the visitor signed in while %s", async (_reason, noAnswer) => {
    await open();
    const draft = readPage();

    answer = noAnswer;
    await focusWindow();
    expect(readPage()).toBe(draft);

    answer = signedIn(ada);
    await focusWindow();
    expect(readPage()).toBe(draft);
    expect(client.starts).toBe(1);
  });

  it("signs the visitor out when the server says so", async () => {
    await open();
    answer = signedOut;
    await focusWindow();
    expect(readPage()).toBe("signed out");
  });

  it("shows the signed-out page when the first check gets no answer", async () => {
    answer = offline;
    await open();
    expect(readPage()).toBe("signed out");

    answer = signedIn(ada);
    await focusWindow();
    expect(readPage()).toMatch(/^draft-/);
  });

  it("asks again when Convex needs a new token and nothing answers", async () => {
    await open();
    const draft = readPage();

    vi.useFakeTimers();
    answer = offline;
    const refreshed = client.refresh();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    answer = signedIn(ada);
    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(await refreshed).toMatch(/signature-\d+$/);
    expect(readPage()).toBe(draft);
    expect(client.starts).toBe(1);
  });

  it("keeps the visitor a check found while an older request was waiting", async () => {
    await open();

    let answerOlderRequest!: (response: Response) => void;
    answer = () => new Promise((resolve) => (answerOlderRequest = resolve));
    const refreshed = client.refresh();
    answer = signedIn({ ...ada, sessionId: "session_2" });
    await act(async () => refreshConvexAuth());
    const draft = readPage();
    expect(client.starts).toBe(2);

    await act(async () => {
      answerOlderRequest(new Response("Unauthorized", { status: 401 }));
      await refreshed;
    });
    expect(readPage()).toBe(draft);
    expect(client.starts).toBe(2);
  });

  it("finds the visitor again after Convex gave up on them", async () => {
    await open();

    vi.useFakeTimers();
    answer = failing;
    const refreshed = client.refresh();
    await act(() => vi.advanceTimersByTimeAsync(150_000));
    expect(await refreshed).toBeNull();
    expect(readPage()).toBe("signed out");

    answer = signedIn(ada);
    await focusWindow();
    expect(readPage()).toMatch(/^draft-/);
    expect(client.starts).toBe(2);
  });
});
