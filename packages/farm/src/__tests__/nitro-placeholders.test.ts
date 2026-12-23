import { describe, expect, it, vi } from "vitest";
import { createPlaceholderReplacer } from "../nitro/placeholders";

describe("server bundle placeholders", () => {
  it("fills in every placeholder in one pass, wherever it appears", () => {
    const fill = createPlaceholderReplacer({
      "/__farm_client_css_href__": () => "/assets/a.css",
      __farm_client_stylesheet__: () => '{\\"href\\":\\"/assets/a.css\\"}',
      __farm_route_table__: () => "$& $1 $$",
    });
    expect(
      fill(
        'a("/__farm_client_css_href__", `/__farm_client_css_href__`); ' +
          'JSON.parse("__farm_client_stylesheet__"); t("__farm_route_table__")',
      ),
    ).toBe(
      'a("/assets/a.css", `/assets/a.css`); ' +
        'JSON.parse("{\\"href\\":\\"/assets/a.css\\"}"); t("$& $1 $$")',
    );
  });

  it("asks for a value only when the code has its placeholder", () => {
    const missing = vi.fn(() => {
      throw new Error("farm-client-boot is missing");
    });
    const fill = createPlaceholderReplacer({ "/__farm_client_boot_src__": missing });
    const code = 'const boot = "/__farm_client_boot__";';
    expect(fill(code)).toBe(code);
    expect(missing).not.toHaveBeenCalled();
    expect(() => fill('"/__farm_client_boot_src__"')).toThrow("farm-client-boot is missing");
  });

  it("leaves a placeholder inside a value alone", () => {
    const fill = createPlaceholderReplacer({
      __farm_a__: () => "__farm_b__",
      __farm_b__: () => "b",
    });
    expect(fill("__farm_a__ __farm_b__")).toBe("__farm_b__ b");
  });
});
