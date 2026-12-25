// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteHeader } from "../site-chrome";
import { holidayEnabled, isHolidaySeason } from "./season";
import * as sprites from "./sprites";

describe("holiday season", () => {
  it("runs from December 1 to January 6, across New Year", () => {
    expect(isHolidaySeason(new Date(2026, 10, 30, 23, 59))).toBe(false);
    expect(isHolidaySeason(new Date(2026, 11, 1))).toBe(true);
    expect(isHolidaySeason(new Date(2026, 11, 25))).toBe(true);
    expect(isHolidaySeason(new Date(2027, 0, 6, 23, 59))).toBe(true);
    expect(isHolidaySeason(new Date(2027, 0, 7))).toBe(false);
  });

  it("can be previewed out of season and hidden in season", () => {
    const july = new Date(2027, 6, 1);
    const christmas = new Date(2026, 11, 25);
    expect(holidayEnabled("?holiday=on", july)).toBe(true);
    expect(holidayEnabled("?holiday=off", christmas)).toBe(false);
    expect(holidayEnabled("?holiday=maybe", july)).toBe(false);
    expect(holidayEnabled("", christmas)).toBe(true);
  });
});

describe("holiday sprites", () => {
  const drawings = Object.entries(sprites).filter(
    (entry): entry is [string, sprites.Sprite] =>
      Array.isArray(entry[1]) && !String(entry[1][0]).startsWith("#"),
  );

  it.each(drawings)("%s has even rows and only known colours", (_name, sprite) => {
    expect(new Set(sprite.map((row) => row.length)).size).toBe(1);
    // Bulbs, eyes, window panes and the barn door get their colour while painting.
    const known = new Set([...Object.keys(sprites.PALETTE), ".", "*", "e", "o", "x"]);
    expect([...sprite.join("")].filter((char) => !known.has(char))).toEqual([]);
  });
});

describe("holiday header", () => {
  it("leaves the server HTML alone: the season is the visitor's, not the build's", () => {
    expect(renderToStaticMarkup(createElement(SiteHeader))).not.toContain("holiday");
  });
});
