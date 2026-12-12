import { middleware } from "@farm.js/core/middleware";

export default middleware().use(async (ctx, next) => {
  ctx.headers.set("x-request-id", crypto.randomUUID());
  console.log(`${ctx.request.method} ${ctx.pathname}`);
  await next();
});
