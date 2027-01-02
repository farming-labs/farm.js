import { makeFunctionReference } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readConvexReactClient } from "../clients.js";

interface ClientMessage {
  type: string;
  baseVersion?: number;
  newVersion?: number;
  modifications?: { type: string; queryId: number }[];
}

/** A Convex deployment as the browser sees it: it accepts every token and runs the page's query. */
class FakeDeployment extends EventTarget {
  static queryRuns = 0;
  static tokens = 0;

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  #version = { querySet: 0, identity: 0, ts: 0 };
  #queryIds: number[] = [];

  constructor() {
    super();
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string): void {
    const message = JSON.parse(data) as ClientMessage;
    if (message.type === "Authenticate") {
      FakeDeployment.tokens += 1;
      this.#answer({ identity: message.baseVersion! + 1 });
    }
    if (message.type === "ModifyQuerySet") {
      for (const change of message.modifications ?? []) {
        if (change.type === "Add") this.#queryIds.push(change.queryId);
      }
      this.#answer({ querySet: message.newVersion! });
    }
  }

  close(): void {
    this.onclose?.();
  }

  // A new identity changes what a query may read, so the server runs every query again.
  #answer(change: Partial<{ querySet: number; identity: number }>): void {
    const startVersion = this.#version;
    this.#version = { ...startVersion, ...change, ts: startVersion.ts + 1 };
    FakeDeployment.queryRuns += this.#queryIds.length;
    const encode = ({ ts, ...version }: typeof startVersion) => {
      const bytes = Buffer.alloc(8);
      bytes.writeBigUInt64LE(BigInt(ts));
      return { ...version, ts: bytes.toString("base64") };
    };
    const data = JSON.stringify({
      type: "Transition",
      startVersion: encode(startVersion),
      endVersion: encode(this.#version),
      modifications: this.#queryIds.map((queryId) => ({
        type: "QueryUpdated",
        queryId,
        value: `run ${FakeDeployment.queryRuns}`,
        logLines: [],
        journal: null,
      })),
      clientClockSkew: 0,
      serverTs: Date.now() * 1e6,
    });
    queueMicrotask(() => this.onmessage?.({ data }));
  }
}

let signed = 0;

function signToken(): string {
  signed += 1;
  const issuedAt = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256" })}.${encode({ sub: "user_1", iat: issuedAt, exp: issuedAt + 45 })}.signature-${signed}`;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("readConvexReactClient", () => {
  it("shares one client per deployment", () => {
    const client = readConvexReactClient("https://shared-owl-1.convex.cloud");
    expect(readConvexReactClient("https://shared-owl-1.convex.cloud")).toBe(client);
    expect(readConvexReactClient("https://other-owl-1.convex.cloud")).not.toBe(client);
  });

  it("keeps the first token until it runs out", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeDeployment);
    const client = readConvexReactClient("https://happy-otter-1.convex.cloud");
    const fetchToken = vi.fn(async () => signToken());
    const onChange = vi.fn();
    const watch = client.watchQuery(makeFunctionReference<"query">("messages:list"));
    watch.onUpdate(() => {});

    client.setAuth(fetchToken, onChange);
    await vi.advanceTimersByTimeAsync(30_000);

    expect({
      tokensFetched: fetchToken.mock.calls.length,
      tokensSent: FakeDeployment.tokens,
      queryRuns: FakeDeployment.queryRuns,
    }).toEqual({ tokensFetched: 1, tokensSent: 1, queryRuns: 1 });
    expect(onChange.mock.calls).toEqual([[true]]);
    expect(watch.localQueryResult()).toBe("run 1");

    // Ten seconds before it runs out.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(fetchToken).toHaveBeenLastCalledWith({ forceRefreshToken: true });
    expect(FakeDeployment.tokens).toBe(2);
    await client.close();
  });
});
