// The header mark's holiday: its six bars break into pixels and rebuild as a farm sprite while the
// lockup is hovered, a different one each time. It plays once after load, so touch sees it too.
import { LIGHTS, MARK_BARN, MARK_SHEEP, PALETTE, PINE, type Sprite } from "./sprites";

const CELL = 2;
/** The header is 44px tall; the canvas fills it and is centred on the mark. */
const SIZE = 44;
const IN_MS = 460;
const OUT_MS = 300;
/** How far apart, in share of the whole morph, the first and last pixels leave. */
const STAGGER = 0.38;
const INTRO_DELAY_MS = 1400;
const INTRO_HOLD_MS = 2600;
const TOUCH_REPEAT_MS = 12_000;

const SPRITES = [MARK_SHEEP, MARK_BARN, PINE] as const;

/** What the cells that change over time are while they fly in. */
const REST_COLORS: Record<string, string> = { o: PALETTE.Y!, "*": LIGHTS[0] };

/** The mark's bars in its 161 by 152 viewBox: x, width, row, colour, pixels across. */
const BARS = [
  [0, 40, 0, "#f5f5f4", 2],
  [52, 109, 0, "#f5f5f4", 5],
  [0, 40, 56, "#a3a3a3", 2],
  [52, 109, 56, "#a3a3a3", 5],
  [0, 40, 112, "#595959", 2],
  [52, 59, 112, "#595959", 3],
] as const;

type Rgb = readonly [number, number, number];
type Tile = { x: number; y: number; w: number; h: number; color: Rgb };
type Pixel = { from: Tile; x: number; y: number; color: Rgb; char: string; delay: number };

const rgb = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const byRow = (a: { x: number; y: number }, b: { x: number; y: number }) => a.y - b.y || a.x - b.x;

function markTiles(left: number, top: number, width: number, height: number): Tile[] {
  const tiles: Tile[] = [];
  for (const [x, w, y, color, across] of BARS) {
    const barW = (w / 161) * width;
    const barH = (40 / 152) * height;
    for (let row = 0; row < 2; row += 1) {
      for (let col = 0; col < across; col += 1) {
        tiles.push({
          x: left + (x / 161) * width + (col * barW) / across,
          y: top + (y / 152) * height + (row * barH) / 2,
          w: barW / across,
          h: barH / 2,
          color: rgb(color),
        });
      }
    }
  }
  return tiles.sort(byRow);
}

function spritePixels(sprite: Sprite, tiles: Tile[]): Pixel[] {
  const left = Math.round((SIZE - sprite[0]!.length * CELL) / 2);
  const top = Math.round((SIZE - sprite.length * CELL) / 2);
  const cells: { x: number; y: number; char: string }[] = [];
  sprite.forEach((row, y) => {
    [...row].forEach((char, x) => {
      if (char !== ".") cells.push({ x: left + x * CELL, y: top + y * CELL, char });
    });
  });
  // Every tile feeds the pixels nearest to it in reading order, so none is left behind.
  return cells.map((cell, index) => ({
    ...cell,
    from: tiles[Math.floor((index / cells.length) * tiles.length)]!,
    color: rgb(REST_COLORS[cell.char] ?? PALETTE[cell.char] ?? "#f5f5f4"),
    delay: ((index * 7919) % cells.length) / cells.length,
  }));
}

export function mountHolidayMark(lockup: HTMLElement): () => void {
  const image = lockup.querySelector("img");
  const holder = image?.parentElement;
  if (!image || !holder) return () => {};
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const touch = window.matchMedia("(hover: none)");

  const canvas = document.createElement("canvas");
  canvas.className = "farm-holiday-mark";
  canvas.setAttribute("aria-hidden", "true");
  const scale = Math.max(1, Math.min(3, Math.ceil(window.devicePixelRatio || 1)));
  canvas.width = canvas.height = SIZE * scale;
  holder.style.position = "relative";
  holder.append(canvas);
  const context = canvas.getContext("2d")!;
  context.scale(scale, scale);

  // The CSS sets only the height, and the width is 0 until the image has loaded.
  const height = image.offsetHeight;
  const width = (height * 161) / 152;
  const left = (SIZE - width) / 2;
  const top = (SIZE - height) / 2;
  const tiles = markTiles(left, top, width, height);
  const morphs = SPRITES.map((sprite) => spritePixels(sprite, tiles));
  const flakes = Array.from({ length: 5 }, (_, i) => ({
    x: 3 + ((i * 17) % (SIZE - 6)),
    speed: 9 + ((i * 5) % 7),
    phase: i * 11,
  }));

  let current = 0;
  let amount = 0;
  let wanted = false;
  let frame = 0;
  let last = 0;
  let introTimer = 0;

  /** At rest the picture stays an <img>; the canvas only adds the snow lying on its top bar. */
  function drawCap() {
    context.fillStyle = "#ffffff";
    const heights = [1, 2, 0, 1, 2, 2, 1, 2, 1, 1];
    heights.forEach((cells, i) => {
      if (cells) context.fillRect(Math.round(left) + i * CELL, top - cells, CELL, cells + 1);
    });
  }

  function draw(now: number) {
    context.clearRect(0, 0, SIZE, SIZE);
    image!.style.opacity = amount > 0 ? "0" : "";
    if (amount <= 0) {
      drawCap();
      return;
    }
    const settled = amount >= 1;
    const bob = settled && !still.matches && now % 1200 < 600 ? 1 : 0;
    const blink = now % 2600 < 130;
    if (settled && !still.matches) {
      context.fillStyle = "rgb(255 255 255 / 0.55)";
      for (const flake of flakes) {
        const y = ((now / 1000) * flake.speed + flake.phase) % SIZE;
        const x = flake.x + Math.round(Math.sin(now / 700 + flake.phase));
        context.fillRect(x, Math.round(y), 1, 1);
      }
    }
    for (const [index, pixel] of morphs[current]!.entries()) {
      const t = easeOut(Math.min(1, Math.max(0, (amount - pixel.delay * STAGGER) / (1 - STAGGER))));
      const { from } = pixel;
      let color = pixel.color;
      if (settled) {
        if (pixel.char === "e" && blink) color = rgb(PALETTE.K!);
        else if (pixel.char === "*") {
          color = rgb(LIGHTS[(index + Math.floor(now / 420)) % LIGHTS.length]!);
        } else if (pixel.char === "o") color = rgb(PALETTE.Y!);
      }
      const mix = (channel: 0 | 1 | 2) =>
        Math.round(from.color[channel] + (color[channel] - from.color[channel]) * t);
      context.fillStyle = `rgb(${mix(0)} ${mix(1)} ${mix(2)})`;
      // Mid-flight pixels stay on whole pixels, so the move reads as pixels and not as a fade.
      const x = from.x + (pixel.x - from.x) * t;
      const y = from.y + (pixel.y + bob - from.y) * t;
      const flying = t > 0;
      context.fillRect(
        flying ? Math.round(x) : x,
        flying ? Math.round(y) : y,
        flying ? CELL : from.w,
        flying ? CELL : from.h,
      );
    }
  }

  function tick(now: number) {
    const elapsed = Math.min(64, now - last);
    last = now;
    amount = Math.min(1, Math.max(0, amount + (wanted ? elapsed / IN_MS : -elapsed / OUT_MS)));
    draw(now);
    frame = amount > 0 || wanted ? requestAnimationFrame(tick) : 0;
  }

  function show(next: boolean) {
    if (next === wanted) return;
    // A new sprite only from rest; coming back mid-way finishes the one already flying.
    if (next && amount === 0) current = (current + 1) % SPRITES.length;
    wanted = next;
    if (still.matches) {
      amount = next ? 1 : 0;
      draw(1000);
    } else if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function intro() {
    if (still.matches || document.hidden) return;
    show(true);
    introTimer = window.setTimeout(() => {
      show(false);
      if (touch.matches) introTimer = window.setTimeout(intro, TOUCH_REPEAT_MS);
    }, INTRO_HOLD_MS);
  }

  const enter = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    clearTimeout(introTimer);
    show(true);
  };
  const leave = (event: PointerEvent) => {
    if (event.pointerType !== "touch") show(false);
  };
  current = SPRITES.length - 1;
  draw(0);
  introTimer = window.setTimeout(intro, INTRO_DELAY_MS);
  lockup.addEventListener("pointerenter", enter);
  lockup.addEventListener("pointerleave", leave);

  return () => {
    clearTimeout(introTimer);
    cancelAnimationFrame(frame);
    lockup.removeEventListener("pointerenter", enter);
    lockup.removeEventListener("pointerleave", leave);
    image.style.opacity = "";
    holder.style.position = "";
    canvas.remove();
  };
}
