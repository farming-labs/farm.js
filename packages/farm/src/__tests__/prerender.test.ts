// @vitest-environment node

import { describe, expect, it } from "vitest";
import { createPrerenderTemplate } from "../prerender";

describe("createPrerenderTemplate", () => {
  it("reuses the layout without retaining page data or interpreting inserted markup", () => {
    const render = createPrerenderTemplate({
      html: '<title>{{farm:title}}</title><meta content="{{farm:title}}"><main>{{farm:bodyHtml}}</main>{{farm:description}}',
    });
    const bodyHtml = "<article>{{farm:title}} $& $$ {{farm:bodyHtml}}</article>";
    expect(render({ title: "A & B", description: "Write <code>", bodyHtml })).toBe(
      '<title>A &#38; B</title><meta content="A &#38; B"><main>' +
        bodyHtml +
        "</main>Write &#60;code&#62;",
    );
    expect(render({ title: "你好", description: "", bodyHtml: "" })).toBe(
      '<title>你好</title><meta content="你好"><main></main>',
    );
  });

  it("escapes quotes and markup without treating text as a replacement pattern", () => {
    const render = createPrerenderTemplate({
      html: `<meta content='{{farm:description}}'>{{farm:bodyHtml}}`,
    });
    expect(render({ description: `"'><& $& {{farm:bodyHtml}}`, bodyHtml: "ok" })).toBe(
      "<meta content='&#34;&#39;&#62;&#60;&#38; $&#38; {{farm:bodyHtml}}'>ok",
    );
  });

  it("does not share a shell across builds", () => {
    const first = createPrerenderTemplate({ html: "old:{{farm:bodyHtml}}" });
    const second = createPrerenderTemplate({ html: "{{farm:bodyHtml}}:new" });
    expect(second({ bodyHtml: "page" })).toBe("page:new");
    expect(first({ bodyHtml: "page" })).toBe("old:page");
  });

  it.each(["", "{{farm:title}}", "{{farm:bodyHtml}}{{farm:bodyHtml}}"])(
    "rejects a missing or duplicated body slot at setup in %j",
    (html) => {
      expect(() => createPrerenderTemplate({ html })).toThrow(/exactly one.*bodyHtml/);
    },
  );

  it("reports incomplete slots before rendering", () => {
    expect(() => createPrerenderTemplate({ html: "{{farm:title}{{farm:bodyHtml}}" })).toThrow(
      /slot/,
    );
  });

  it("requires strings even when called from JavaScript", () => {
    const render = createPrerenderTemplate({ html: "{{farm:description}}{{farm:bodyHtml}}" });
    // @ts-expect-error An object must not be able to supply its own escaping.
    expect(() => render({ description: { replace: () => "<b>" }, bodyHtml: "" })).toThrow(
      /description/,
    );
  });

  it("rejects unknown slots at setup and missing page values at render time", () => {
    expect(() => createPrerenderTemplate({ html: "{{farm:tilte}}{{farm:bodyHtml}}" })).toThrow(
      /tilte/,
    );
    const render = createPrerenderTemplate({ html: "{{farm:title}}{{farm:bodyHtml}}" });
    expect(() => render({ bodyHtml: "" })).toThrow(/title/);
    // @ts-expect-error JavaScript callers may omit the body.
    expect(() => render({ title: "" })).toThrow(/bodyHtml/);
  });
});
