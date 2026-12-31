// @vitest-environment node

import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as runtime from "react/jsx-runtime";
import { describe, expect, it } from "vitest";
import { compileMarkdownPageBody } from "../app-markdown-compiler";

async function render(markdown: string): Promise<string> {
  const run = new Function(await compileMarkdownPageBody(markdown));
  const content = run(runtime).default as FunctionComponent;
  return renderToStaticMarkup(createElement(content)).replaceAll("\n", "");
}

describe("HTML comments in a Markdown page", () => {
  it.each([
    ["a block", "# Title\n\n<!-- note -->\n\ntext", "<h1>Title</h1><p>text</p>"],
    ["blank lines", "<!-- a\n\n- b\n\n# c -->\n\ntext", "<p>text</p>"],
    ["dashes", "<!-- a -- b --->\ntext", "<p>text</p>"],
    ["between paragraphs", "one\n<!-- note -->\ntwo", "<p>one</p><p>two</p>"],
    ["in a sentence", "one<!-- note --> two", "<p>one two</p>"],
    ["before text", "<!-- note -->text", "<p>text</p>"],
    ["in a list", "- one\n  <!-- a\n\n  b -->\n- two", "<ul><li>one</li><li>two</li></ul>"],
    [
      "in a table",
      "| a |\n| - |\n| 1<!-- note --> |",
      "<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>",
    ],
    ["in a tag", "<div><!-- note --><b>text</b></div>", "<div><b>text</b></div>"],
    ["in a block of tags", "<div>\n  <!-- note -->\n  text\n</div>", "<div><p>text</p></div>"],
  ])("renders nothing for %s", async (_name, markdown, html) => {
    expect(await render(markdown)).toBe(html);
  });

  it("keeps what only looks like one", async () => {
    expect(await render("`<!-- code -->`")).toBe("<p><code>&lt;!-- code --&gt;</code></p>");
    expect(await render("```html\n<!-- code -->\n```")).toContain("&lt;!-- code --&gt;");
    expect(await render('<i title="<!-- a -->" />')).toBe('<i title="&lt;!-- a --&gt;"></i>');
    expect(await render("export const a = `<!-- b -->`;\n\n{a}")).toBe("&lt;!-- b --&gt;");
  });

  it("still fails for one that nothing closes", async () => {
    await expect(render("<!-- open\n\ntext")).rejects.toThrow("Unexpected character `!`");
    await expect(render("text <!-- open")).rejects.toThrow("Unexpected character `!`");
  });
});
