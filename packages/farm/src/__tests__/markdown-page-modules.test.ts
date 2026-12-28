import { describe, expect, it } from "vitest";
import { groupFarmMarkdownPages } from "../build/markdown-page-modules";

const page = (filePath: string, body = `# ${filePath}`) => ({ filePath, body });

describe("the modules of compiled Markdown pages", () => {
  it("hold neighboring pages together, up to a size", () => {
    const text = "x".repeat(30 * 1024);
    const pages = ["b/2", "a/1", "b/1", "a/2"].map((file) => page(file, `${file}${text}`));
    const { modules, find } = groupFarmMarkdownPages(pages);
    const files = [...modules.values()].map((exports) =>
      [...exports.values()].map(({ filePath }) => filePath),
    );
    expect(files).toEqual([
      ["a/1", "a/2"],
      ["b/1", "b/2"],
    ]);
    for (const { body, filePath } of pages) {
      const { id, exportName } = find(body)!;
      expect(modules.get(id)!.get(exportName)!.filePath).toBe(filePath);
    }
  });

  it("hold a page of any size, and one copy of pages with the same text", () => {
    const large = "x".repeat(200 * 1024);
    const { modules, find } = groupFarmMarkdownPages([
      page("a", large),
      page("b", "# Same"),
      page("c", "# Same"),
    ]);
    expect([...modules.values()].map((exports) => exports.size)).toEqual([1, 1]);
    expect(find(large)).toBeDefined();
    expect(find("# Other")).toBeUndefined();
  });
});
