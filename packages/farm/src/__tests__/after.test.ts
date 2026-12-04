import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  after,
  _runWithAfterNodeResponse,
  _runWithAfterRequest,
  _withAfterNodeMiddleware,
} from "../after";

describe("after", () => {
  it("rejects calls outside a server request", () => {
    expect(() => after(() => {})).toThrow(
      "after() can only be used while Farm is handling a server request.",
    );
    expect(() => after(null as never)).toThrow("after() expects a callback function.");
  });

  it("waits until a Web Response body has been consumed", async () => {
    let didRun = false;
    let resolveRan!: () => void;
    const ran = new Promise<void>((resolve) => {
      resolveRan = resolve;
    });

    const response = await _runWithAfterRequest(new Request("https://farm.local/products"), () => {
      after(() => {
        didRun = true;
        resolveRan();
      });
      return new Response("products");
    });

    expect(didRun).toBe(false);
    await expect(response.text()).resolves.toBe("products");
    await ran;
    expect(didRun).toBe(true);
  });

  it("runs callbacks in order, supports nesting, and isolates errors", async () => {
    const events: string[] = [];
    const callbackError = new Error("analytics unavailable");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await _runWithAfterRequest(new Request("https://farm.local/checkout"), () => {
      after(async () => {
        events.push("first:start");
        await Promise.resolve();
        events.push("first:end");
        after(() => {
          events.push("nested");
        });
      });
      after(() => {
        events.push("failed");
        throw callbackError;
      });
      after(() => {
        events.push("last");
      });
      return new Response("ok");
    });

    await response.text();
    await vi.waitFor(() => expect(events).toContain("nested"));

    expect(events).toEqual(["first:start", "first:end", "failed", "last", "nested"]);
    expect(errorSpy).toHaveBeenCalledWith("[Farm.js] after() callback failed:", callbackError);
    errorSpy.mockRestore();
  });

  it("continues when the callback error reporter also throws", async () => {
    const events: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("log transport failed");
    });

    const response = await _runWithAfterRequest(new Request("https://farm.local/audit"), () => {
      after(() => {
        events.push("failed");
        throw new Error("audit failed");
      });
      after(() => {
        events.push("continued");
      });
      return new Response("ok");
    });

    await response.text();
    await vi.waitFor(() => expect(events).toContain("continued"));
    expect(events).toEqual(["failed", "continued"]);
    errorSpy.mockRestore();
  });

  it("preserves non-standard platform responses", async () => {
    const platformResponse = Response.error();
    let didRun = false;

    const response = await _runWithAfterRequest(new Request("https://farm.local/proxy"), () => {
      after(() => {
        didRun = true;
      });
      return platformResponse;
    });

    expect(response).toBe(platformResponse);
    await vi.waitFor(() => expect(didRun).toBe(true));
  });

  it("preserves request-local context from the registration site", async () => {
    const requestScope = new AsyncLocalStorage<string>();
    let observed: string | undefined;

    const response = await _runWithAfterRequest(new Request("https://farm.local/account"), () => {
      requestScope.run("account-42", () => {
        after(() => {
          observed = requestScope.getStore();
        });
      });
      return new Response("account");
    });

    await response.text();
    await vi.waitFor(() => expect(observed).toBe("account-42"));
  });

  it("uses adapter completion and waitUntil hooks when provided", async () => {
    let finishResponse!: () => void;
    let lifetime!: Promise<void>;
    let didRun = false;
    const originalResponse = new Response("accepted", { status: 202 });

    const response = await _runWithAfterRequest(
      new Request("https://farm.local/events", { method: "POST" }),
      () => {
        after(() => {
          didRun = true;
        });
        return originalResponse;
      },
      {
        onResponseFinished(callback) {
          finishResponse = callback;
        },
        waitUntil(promise) {
          lifetime = promise;
        },
      },
    );

    expect(response).toBe(originalResponse);
    await response.text();
    expect(didRun).toBe(false);

    finishResponse();
    await lifetime;
    expect(didRun).toBe(true);
  });

  it("runs after() callbacks when the handler throws with a response-finished hook", async () => {
    let lifetime!: Promise<void>;
    let didRun = false;
    const boom = new Error("handler failed");

    await expect(
      _runWithAfterRequest(
        new Request("https://farm.local/events", { method: "POST" }),
        () => {
          after(() => {
            didRun = true;
          });
          throw boom;
        },
        {
          // A spec-compliant adapter only fires this once a response finishes;
          // a thrown handler produced none, so it never fires.
          onResponseFinished() {},
          waitUntil(promise) {
            lifetime = promise;
          },
        },
      ),
    ).rejects.toBe(boom);

    // The after-lifecycle must still run and settle rather than hang forever.
    const outcome = await Promise.race([
      lifetime.then(() => "completed"),
      new Promise((resolve) => setTimeout(() => resolve("hung"), 250)),
    ]);
    expect(outcome).toBe("completed");
    expect(didRun).toBe(true);
  });

  it("uses Node finish and close events as the response boundary", async () => {
    class MockResponse extends EventEmitter {
      writableEnded = false;
    }

    const response = new MockResponse() as unknown as ServerResponse;
    let didRun = false;
    let lifetime!: Promise<void>;

    await _runWithAfterNodeResponse(
      response,
      () => {
        after(() => {
          didRun = true;
        });
      },
      {
        waitUntil(promise) {
          lifetime = promise;
        },
      },
    );

    expect(didRun).toBe(false);
    response.emit("finish");
    await lifetime;
    expect(didRun).toBe(true);
  });

  it("keeps the lifecycle active for downstream Node middleware", async () => {
    class MockResponse extends EventEmitter {
      writableEnded = false;
    }

    const request = {} as IncomingMessage;
    const response = new MockResponse() as unknown as ServerResponse;
    let didRun = false;
    let resolveRan!: () => void;
    const ran = new Promise<void>((resolve) => {
      resolveRan = resolve;
    });

    const middleware = _withAfterNodeMiddleware((_request, _response, next) => {
      next();
    });

    await middleware(request, response, () => {
      after(() => {
        didRun = true;
        resolveRan();
      });
    });

    expect(didRun).toBe(false);
    response.emit("finish");
    await ran;
    expect(didRun).toBe(true);
  });
});

describe("after with a response-finished hook", () => {
  function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  // Every microtask queued so far, including a whole after() queue drain, runs before a timer.
  const drainMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  function runOrder(handler: () => Promise<Response>) {
    let finishResponse!: () => void;
    let lifetime!: Promise<void>;
    const handled = _runWithAfterRequest(
      new Request("https://farm.local/orders", { method: "POST" }),
      handler,
      {
        // The Node server's hook, which fires on the response's finish or close event.
        onResponseFinished(callback) {
          finishResponse = callback;
        },
        waitUntil(promise) {
          lifetime = promise;
        },
      },
    );
    return { finishResponse, handled, lifetime };
  }

  it("keeps after() open when the client disconnects while the handler is still running", async () => {
    const confirmOrder = deferred();
    const events: string[] = [];
    const order = runOrder(async () => {
      after(() => {
        events.push("early");
      });
      await confirmOrder.promise;
      after(() => {
        events.push("receipt");
      });
      events.push("saved");
      return new Response("ok");
    });

    // The client disconnects while the handler waits on I/O.
    order.finishResponse();
    await drainMicrotasks();

    confirmOrder.resolve();
    const response = await order.handled;
    expect(await response.text()).toBe("ok");
    await order.lifetime;
    expect(events).toEqual(["saved", "early", "receipt"]);
  });

  it("runs a throwing handler's callbacks once after the client disconnects", async () => {
    const confirmOrder = deferred();
    const failure = new Error("order failed");
    const events: string[] = [];
    const order = runOrder(async () => {
      after(() => {
        events.push("early");
      });
      await confirmOrder.promise;
      after(() => {
        events.push("cleanup");
      });
      throw failure;
    });

    order.finishResponse();
    await drainMicrotasks();
    confirmOrder.resolve();
    await expect(order.handled).rejects.toBe(failure);
    await order.lifetime;
    order.finishResponse();
    await drainMicrotasks();
    expect(events).toEqual(["early", "cleanup"]);
  });

  it("still rejects after() from detached callback work once the queue has completed", async () => {
    let detached!: Promise<void>;
    const order = runOrder(async () => {
      after(() => {
        detached = drainMicrotasks().then(() => after(() => {}));
      });
      return new Response("ok");
    });

    order.finishResponse();
    await order.lifetime;
    await expect(detached).rejects.toThrow(
      "after() cannot schedule work after the request lifecycle has completed.",
    );
  });

  it("gives a request started after the enclosing queue completed its own queue", async () => {
    const events: string[] = [];
    let subRequest!: Promise<Response>;
    let subLifetime: Promise<void> | undefined;
    const order = runOrder(async () => {
      after(() => {
        // Detached work that sends an in-process request after this queue has completed.
        subRequest = drainMicrotasks().then(() =>
          _runWithAfterRequest(
            new Request("https://farm.local/audit"),
            () => {
              after(() => {
                events.push("audit");
              });
              return new Response("audited");
            },
            {
              waitUntil(promise) {
                subLifetime = promise;
              },
            },
          ),
        );
      });
      return new Response("ok");
    });

    order.finishResponse();
    await order.lifetime;
    const response = await subRequest;
    expect(subLifetime).toBeDefined();
    expect(events).toEqual([]);
    expect(await response.text()).toBe("audited");
    await subLifetime;
    expect(events).toEqual(["audit"]);
  });
});
