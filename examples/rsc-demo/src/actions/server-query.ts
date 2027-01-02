import { redirect } from "@farm.js/core";
import { invalidate } from "@farm.js/core/cache";
import { createServerFn } from "@farm.js/core/server-fn";
import { createServerQuery } from "@farm.js/core/server-query";
import { z } from "zod";

let productVersion = 1;
let queryCalls = 0;

export const productQuery = createServerQuery({
  input: z.object({ id: z.string() }),
  output: z.object({
    id: z.string(),
    name: z.string(),
    version: z.number(),
    queryCalls: z.number(),
  }),
  key: ({ input }) => ["product", input.id],
  staleTime: "30s",
  mcp: { name: "get_product", description: "Read a demo product by id." },
  async handler({ input }) {
    queryCalls++;
    return {
      id: input.id,
      name: `Farm product ${input.id}`,
      version: productVersion,
      queryCalls,
    };
  },
});

export const updateProduct = createServerFn({
  input: z.object({ id: z.string() }),
  output: z.object({ version: z.number() }),
  async handler({ input }) {
    productVersion++;
    invalidate(["product", input.id]);
    return { version: productVersion };
  },
});

/** Saves, then goes to a URL: the queries there show what it changed. */
export const updateProductAndRedirect = createServerFn({
  input: z.object({ id: z.string() }),
  async handler({ input }) {
    productVersion++;
    invalidate(["product", input.id]);
    redirect(`/server-query?updated=${encodeURIComponent(input.id)}`);
  },
});
