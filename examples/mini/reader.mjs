import { enhanceLinks } from "./links.mjs";

enhanceLinks({
  paths: ["/docs/start", "/live"],
  render(page) {
    const content = page.querySelector("main");
    const link = page.querySelector("a[rel=next]");
    const description = page.querySelector("meta[name=description]");
    if (!content || !link || !description || !page.title) {
      throw new Error("Expected a complete guide.");
    }
    document.title = page.title;
    document.querySelector("meta[name=description]").content = description.content;
    document.querySelector("main").replaceWith(content);
    document.querySelector("a[rel=next]").replaceWith(link);
  },
});
