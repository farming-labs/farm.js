import { createProcessor } from "@mdx-js/mdx";
import remarkGfm from "remark-gfm";

let markdownProcessor: ReturnType<typeof createProcessor> | undefined;

function getMarkdownProcessor() {
  markdownProcessor ??= createProcessor({
    outputFormat: "function-body",
    remarkPlugins: [remarkGfm],
  });
  return markdownProcessor;
}

/**
 * Compiles a Markdown page body as `evaluate` from @mdx-js/mdx does. The build bundles the
 * compiler into this module's chunk, which the first page compile loads.
 */
export async function compileMarkdownPageBody(body: string): Promise<string> {
  const compiled = await getMarkdownProcessor().process(body);
  return String(compiled);
}
