import { compile } from "@mdx-js/mdx";
import remarkGfm from "remark-gfm";

/**
 * Compiles a Markdown page body as `evaluate` from @mdx-js/mdx does. The build bundles the
 * compiler into this module's chunk, which the first page compile loads.
 */
export async function compileMarkdownPageBody(body: string): Promise<string> {
  const compiled = await compile(body, {
    outputFormat: "function-body",
    remarkPlugins: [remarkGfm],
  });
  return String(compiled);
}
