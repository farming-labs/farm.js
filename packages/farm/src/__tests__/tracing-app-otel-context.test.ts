// @vitest-environment node

import {
  context,
  ROOT_CONTEXT,
  trace,
  type Context,
  type ContextManager,
} from "@opentelemetry/api";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it } from "vitest";
import { getFarmTraceContext, hasActiveFarmTracing } from "../tracing";

/** The smallest synchronous context manager: enough for a span made active in a callback. */
class StackContextManager implements ContextManager {
  private current: Context = ROOT_CONTEXT;
  active(): Context {
    return this.current;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    ctx: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    const previous = this.current;
    this.current = ctx;
    try {
      return fn.call(thisArg, ...args);
    } finally {
      this.current = previous;
    }
  }
  bind<T>(_ctx: Context, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    this.current = ROOT_CONTEXT;
    return this;
  }
}

afterEach(() => {
  trace.disable();
  context.disable();
});

describe("getFarmTraceContext with the app's own OpenTelemetry setup", () => {
  it("returns the active span's IDs while Farm.js tracing is off", () => {
    expect(hasActiveFarmTracing()).toBe(false);
    context.setGlobalContextManager(new StackContextManager());
    trace.setGlobalTracerProvider(new BasicTracerProvider());

    expect(getFarmTraceContext()).toBeUndefined();
    const tracer = trace.getTracer("app");
    const seen = tracer.startActiveSpan("work", (span) => {
      const ids = span.spanContext();
      const traceContext = getFarmTraceContext();
      span.end();
      return { ids, traceContext };
    });
    expect(seen.traceContext).toEqual({
      traceId: seen.ids.traceId,
      spanId: seen.ids.spanId,
      traceSampled: true,
    });
  });
});
