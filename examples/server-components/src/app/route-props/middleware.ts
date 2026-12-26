import type { MiddlewareContext } from "@farm.js/core/middleware";

export function middleware(_request: Request, context: MiddlewareContext) {
  context.data.set("reader", { name: "Ada" });
}
