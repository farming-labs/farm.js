// The heroes' holiday: pixel snow that lies on the buttons and the ground, lights along the header,
// and a small farm at the bottom corners. Two canvases, one behind the copy and one in front of it;
// neither takes the pointer, so every link and button works as before.
import {
  BARN,
  BARN_DOOR,
  FENCE,
  LIGHTS,
  PALETTE,
  PINE,
  PINE_SMALL,
  SHEEP,
  SHEEP_STRIDE,
  SILO,
  SNOWMAN,
  TRACTOR,
  TRAILER,
  type Sprite,
} from "./sprites";

export type HolidayHeroOptions = {
  /** Elements in the section that snow lies on and falls off when they are pointed at. */
  ledges: string;
  /** Text and controls the farm keeps clear of. */
  avoid: string;
  /** The element the ground rests on; the section's own bottom edge without it. */
  floor?: string;
};

const FRAME_MS = 30;
const GRAVITY = 760;
const WIND_RADIUS = 130;
const LIGHT_RADIUS = 96;
const REFILL_DELAY_MS = 1400;
const TRACTOR_FIRST_MS = 4200;
const TRACTOR_EVERY_MS = 30_000;
const TRACTOR_SPEED = 128;
const HOP_MS = 620;
const MAX_CHIPS = 420;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

type Box = { left: number; top: number; right: number; bottom: number };
type Flake = { x: number; y: number; vx: number; speed: number; depth: number; phase: number };
type Chip = { x: number; y: number; vx: number; vy: number; size: number; life: number };
type Ledge = {
  element: HTMLElement;
  box: Box;
  heights: number[];
  limits: number[];
  held: boolean;
  refillAt: number;
};
type PropName = "barn" | "silo" | "pine" | "pineSmall" | "snowman" | "fence";
type Prop = { name: PropName; x: number; w: number; h: number; hot: boolean };
type Sheep = {
  id: number;
  x: number;
  from: number;
  to: number;
  dir: 1 | -1;
  /** How far off the ground it is, in pixels. */
  hop: number;
  hopUntil: number;
  restUntil: number;
};

const PROP_SPRITES: Record<PropName, Sprite> = {
  barn: BARN,
  silo: SILO,
  pine: PINE,
  pineSmall: PINE_SMALL,
  snowman: SNOWMAN,
  fence: FENCE,
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** Repeatable noise, so the ground keeps its shape when the window is resized. */
const noise = (n: number) => {
  const value = Math.sin(n * 127.1) * 43758.5453;
  return value - Math.floor(value);
};
const smoothNoise = (x: number) => {
  const i = Math.floor(x);
  const f = x - i;
  return noise(i) + (noise(i + 1) - noise(i)) * f * f * (3 - 2 * f);
};
/** Snow only lies on top of snow that holds it: a pile fills in layers, never as a lone spike. */
const settles = (heights: number[], i: number) => {
  const level = heights[i]!;
  return (heights[i - 1] ?? level) >= level && (heights[i + 1] ?? level) >= level;
};
const overlaps = (a: Box, b: Box, gap: number) =>
  a.left < b.right + gap &&
  a.right > b.left - gap &&
  a.top < b.bottom + gap &&
  a.bottom > b.top - gap;

function paint(
  context: CanvasRenderingContext2D,
  sprite: Sprite,
  x: number,
  y: number,
  cell: number,
  color: (char: string, column: number, row: number) => string | undefined,
  flip = false,
) {
  sprite.forEach((line, row) => {
    for (let column = 0; column < line.length; column += 1) {
      const char = line[flip ? line.length - 1 - column : column]!;
      if (char === ".") continue;
      const fill = color(char, column, row) ?? PALETTE[char];
      if (!fill) continue;
      context.fillStyle = fill;
      context.fillRect(x + column * cell, y + row * cell, cell, cell);
    }
  });
}

export function mountHolidayHero(section: HTMLElement, options: HolidayHeroOptions): () => void {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const layer = (name: string) => {
    const canvas = document.createElement("canvas");
    canvas.className = `farm-holiday-layer farm-holiday-${name}`;
    canvas.setAttribute("aria-hidden", "true");
    section.append(canvas);
    return { canvas, context: canvas.getContext("2d")! };
  };
  const back = layer("back");
  const front = layer("front");

  let width = 0;
  let height = 0;
  /** Farm cells, and the finer snow and light cells. */
  let cell = 4;
  let fine = 3;
  let ground: number[] = [];
  let groundBase: number[] = [];
  let ledges: Ledge[] = [];
  let copy: Box[] = [];
  let props: Prop[] = [];
  let flock: Sheep[] = [];
  let flakes: Flake[] = [];
  let chips: Chip[] = [];
  let tractorX: number | null = null;
  let tractorAt = 0;
  let doorOpenUntil = 0;
  let frame = 0;
  let last = 0;
  let lastDraw = 0;
  let onScreen = false;
  let lastRefill = 0;
  const pointer = { x: -999, y: -999, vx: 0, at: 0, inside: false };

  const boxOf = (element: Element, origin: DOMRect): Box => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left - origin.left,
      top: rect.top - origin.top,
      right: rect.right - origin.left,
      bottom: rect.bottom - origin.top,
    };
  };
  const surface = (x: number) =>
    height - (ground[clamp(Math.floor(x / cell), 0, ground.length - 1)] ?? 0) * cell;
  /** The lowest ground under a prop, so nothing stands on air. */
  const footing = (x: number, w: number) => {
    let level = Infinity;
    for (let i = Math.floor(x / cell); i <= Math.floor((x + w - 1) / cell); i += 1) {
      level = Math.min(level, groundBase[clamp(i, 0, groundBase.length - 1)] ?? 0);
    }
    return height - (level - 1) * cell;
  };
  const propBox = (prop: Prop): Box => {
    const bottom = footing(prop.x, prop.w);
    return { left: prop.x, right: prop.x + prop.w, top: bottom - prop.h, bottom };
  };
  const sheepBox = (sheep: Sheep): Box => {
    const w = SHEEP[0]!.length * cell;
    // One cell up from the props: the legs are short, and the ground is drawn over them.
    const bottom = footing(sheep.x, w) - cell - Math.round(sheep.hop);
    return { left: sheep.x, right: sheep.x + w, top: bottom - SHEEP.length * cell, bottom };
  };

  function layout() {
    const origin = section.getBoundingClientRect();
    const floor = options.floor ? section.querySelector(options.floor) : null;
    width = Math.round(origin.width);
    height = Math.round(floor ? floor.getBoundingClientRect().top - origin.top : origin.height);
    const scale = Math.max(1, Math.min(2, Math.ceil(window.devicePixelRatio || 1)));
    for (const { canvas, context } of [back, front]) {
      canvas.width = width * scale;
      canvas.height = height * scale;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      context.setTransform(scale, 0, 0, scale, 0, 0);
    }

    const ledgeElements = [...section.querySelectorAll<HTMLElement>(options.ledges)];
    const ledgeBoxes = ledgeElements.map((element) => boxOf(element, origin));
    const side = Math.min(width / 2, ...ledgeBoxes.map((box) => box.left));
    cell = side >= 230 ? 4 : side >= 170 ? 3 : 2;
    fine = width >= 640 ? 3 : 2;

    // Banks in the corners, low in the middle where the copy sits closest to the ground.
    const columns = Math.ceil(width / cell);
    const bank = cell === 2 ? 3 : 7;
    groundBase = Array.from({ length: columns }, (_, i) => {
      const edge = Math.abs((i / columns) * 2 - 1);
      return Math.round(3 + bank * edge ** 2.6 + smoothNoise(i / 9) * 2.4);
    });
    ground = [...groundBase];

    const before = new Map(ledges.map((ledge) => [ledge.element, ledge]));
    ledges = ledgeElements.map((element, n) => {
      const box = ledgeBoxes[n]!;
      const count = Math.max(4, Math.round((box.right - box.left) / fine));
      const peak = fine === 3 ? 3.4 : 3;
      const limits = Array.from({ length: count }, (_, i) => {
        const end = Math.min(i, count - 1 - i);
        const rise = Math.min(1, (end + 1) / 5);
        return Math.round(rise * (1 + smoothNoise(i / 7 + n * 31) * (peak - 1)));
      });
      const known = before.get(element);
      return {
        element,
        box,
        limits,
        heights: limits.map((limit, i) =>
          still.matches ? limit : Math.min(limit, known?.heights[i] ?? 0),
        ),
        held: known?.held ?? false,
        refillAt: known?.refillAt ?? 0,
      };
    });

    const keepClear = [...section.querySelectorAll(options.avoid)].map((element) =>
      boxOf(element, origin),
    );
    copy = keepClear;
    const clear = (box: Box) => !keepClear.some((other) => overlaps(box, other, 10));
    const place = (name: PropName, x: number): Prop => {
      const sprite = PROP_SPRITES[name];
      return { name, x, w: sprite[0]!.length * cell, h: sprite.length * cell, hot: false };
    };
    const fromRight = (name: PropName, x: number) =>
      place(name, width - x * cell - PROP_SPRITES[name][0]!.length * cell);
    props = [
      place("pineSmall", 3 * cell),
      place("silo", 12 * cell),
      place("barn", 22 * cell),
      place("pineSmall", 49 * cell),
      fromRight("fence", 2),
      fromRight("fence", 14),
      fromRight("pine", 7),
      fromRight("pineSmall", 25),
      fromRight("snowman", 38),
    ].filter((prop) => prop.x >= 0 && prop.x + prop.w <= width && clear(propBox(prop)));

    // A resize keeps each sheep where it had walked to, as far as its new range allows.
    const walk = (id: number, from: number, to: number, x: number, dir: 1 | -1): Sheep => {
      const old = flock.find((sheep) => sheep.id === id);
      const kept = old ? from + ((old.x - old.from) / (old.to - old.from)) * (to - from) : x;
      return { id, x: kept, from, to, dir: old?.dir ?? dir, hop: 0, hopUntil: 0, restUntil: 0 };
    };
    const sheepWidth = SHEEP[0]!.length * cell;
    const rightEdge = width - sheepWidth - 2 * cell;
    const barn = props.find((prop) => prop.name === "barn");
    const leftFrom = barn ? barn.x + barn.w + 2 * cell : 4 * cell;
    const roam = 30 * cell;
    flock = [
      walk(0, leftFrom, leftFrom + roam, leftFrom + 14 * cell, 1),
      walk(1, rightEdge - 60 * cell, rightEdge, rightEdge - 50 * cell, -1),
    ].filter((sheep) => {
      // Its whole walk has to be clear, not only where it starts.
      const box = sheepBox(sheep);
      const path = { ...box, left: sheep.from, right: sheep.to + sheepWidth };
      return sheep.from >= 0 && sheep.from < sheep.to && clear(path);
    });

    const count = clamp(Math.round((width * height) / 6200), 34, 120);
    if (flakes.length !== count) {
      flakes = Array.from({ length: count }, (_, i) => {
        const depth = i % 9 === 0 ? 2 : i % 3 === 0 ? 1 : 0;
        return {
          x: noise(i + 1) * width,
          y: noise(i + 77) * height,
          vx: 0,
          speed: 20 + depth * 16 + noise(i + 191) * 12,
          depth,
          phase: noise(i + 313) * 6.28,
        };
      });
    }
    draw(performance.now());
  }

  function chip(x: number, y: number, vx: number, vy: number, size = fine) {
    if (chips.length < MAX_CHIPS) chips.push({ x, y, vx, vy, size, life: 2.2 });
  }

  /** The ledge's snow slides off; it settles again once the pointer has gone. */
  function shed(ledge: Ledge) {
    if (still.matches) return;
    const middle = (ledge.box.left + ledge.box.right) / 2;
    const reach = (ledge.box.right - ledge.box.left) / 2;
    ledge.heights.forEach((cells, i) => {
      const x = ledge.box.left + i * fine;
      for (let n = 0; n < cells; n += 1) {
        const out = (x - middle) / reach;
        chip(
          x,
          ledge.box.top - (n + 1) * fine,
          out * 90 + (Math.random() - 0.5) * 70,
          -70 - Math.random() * 130,
        );
      }
      ledge.heights[i] = 0;
    });
    ledge.refillAt = Infinity;
  }

  /** Scoops the ground under the pointer into the air. */
  function plough(x: number, y: number) {
    const column = Math.floor(x / cell);
    for (let i = column - 2; i <= column + 2; i += 1) {
      if (i < 0 || i >= ground.length) continue;
      if (y < surface(i * cell) - cell || ground[i]! <= Math.max(1, groundBase[i]! - 3)) continue;
      ground[i]! -= 1;
      chip(i * cell, surface(i * cell), pointer.vx * 0.12, -120 - Math.random() * 120, cell);
    }
  }

  function burst(x: number, y: number) {
    for (let i = 0; i < 34; i += 1) {
      const angle = (i / 34) * Math.PI * 2 + Math.random() * 0.2;
      const force = 70 + Math.random() * 190;
      chip(x, y, Math.cos(angle) * force, Math.sin(angle) * force - 90);
    }
  }

  function step(dt: number, now: number) {
    pointer.vx *= 0.86;
    for (const flake of flakes) {
      const dx = flake.x - pointer.x;
      const dy = flake.y - pointer.y;
      const distance = Math.hypot(dx, dy);
      if (pointer.inside && distance < WIND_RADIUS) {
        const pull = 1 - distance / WIND_RADIUS;
        flake.vx += (pointer.vx * 0.09 + (dx / (distance || 1)) * 26) * pull;
      }
      flake.vx = clamp(flake.vx * 0.93, -240, 240);
      flake.x += (Math.sin(now / 1100 + flake.phase) * 9 + flake.vx) * dt;
      flake.y += flake.speed * dt;
      if (flake.x < -8) flake.x += width + 16;
      if (flake.x > width + 8) flake.x -= width + 16;
      if (flake.y > surface(flake.x)) {
        const i = clamp(Math.floor(flake.x / cell), 0, ground.length - 1);
        if (ground[i]! < groundBase[i]! + 1) ground[i]! += 1;
        flake.y = -8;
        flake.x = Math.random() * width;
      }
    }

    chips = chips.filter((piece) => {
      piece.vy += GRAVITY * dt;
      piece.x += piece.vx * dt;
      piece.y += piece.vy * dt;
      piece.life -= dt;
      return piece.life > 0 && piece.y < surface(piece.x);
    });

    if (now - lastRefill > 45) {
      lastRefill = now;
      for (const ledge of ledges) {
        if (ledge.held || now < ledge.refillAt) continue;
        for (let n = 0; n < Math.ceil(ledge.heights.length / 16); n += 1) {
          const i = Math.floor(Math.random() * ledge.heights.length);
          if (ledge.heights[i]! < ledge.limits[i]! && settles(ledge.heights, i)) {
            ledge.heights[i]! += 1;
          }
        }
      }
    }

    for (const sheep of flock) {
      if (now < sheep.hopUntil) {
        const t = 1 - (sheep.hopUntil - now) / HOP_MS;
        sheep.hop = Math.abs(Math.sin(t * Math.PI * 2)) * cell * 5 * (1 - t * 0.5);
        continue;
      }
      sheep.hop = 0;
      if (now < sheep.restUntil) continue;
      sheep.x += sheep.dir * cell * 3.2 * dt;
      if (sheep.x < sheep.from || sheep.x > sheep.to) {
        sheep.x = clamp(sheep.x, sheep.from, sheep.to);
        sheep.dir = sheep.dir === 1 ? -1 : 1;
        sheep.restUntil = now + 1600;
      }
    }

    if (tractorX === null) {
      if (now > tractorAt) startTractor(now);
    } else {
      tractorX += TRACTOR_SPEED * (cell / 4) ** 0.5 * dt;
      if (tractorX > width + 8 * cell) {
        tractorX = null;
        tractorAt = now + TRACTOR_EVERY_MS;
      }
    }
  }

  function startTractor(now: number) {
    if (tractorX !== null) return;
    const barn = props.find((prop) => prop.name === "barn");
    const length = (TRACTOR[0]!.length + TRAILER[0]!.length) * cell;
    // The silo and the barn hide all of it at this point, so it drives out from behind them.
    tractorX = barn ? barn.x + barn.w - length : -length;
    doorOpenUntil = now + 2600;
  }

  const lightAt = (index: number, now: number) =>
    LIGHTS[(index + (still.matches ? 0 : Math.floor(now / 520))) % LIGHTS.length]!;

  function drawLights(context: CanvasRenderingContext2D, now: number) {
    const swag = width >= 640 ? 124 : 97.5;
    const sag = width >= 640 ? 13 : 9;
    const wireY = (x: number) => {
      const t = (x % swag) / swag;
      return Math.round((4 * t * (1 - t) * sag) / 2) * 2;
    };
    context.fillStyle = "#4a4a4a";
    for (let x = 0; x < width; x += 2) context.fillRect(x, wireY(x), 2, 2);
    const gap = swag / 5;
    for (let i = 0, x = gap / 2; x < width; i += 1, x += gap) {
      const left = Math.round(x / 2) * 2 - 2;
      const top = wireY(x) + 2;
      const near = pointer.inside && Math.hypot(pointer.x - x, pointer.y - top) < LIGHT_RADIUS;
      const color = LIGHTS[i % LIGHTS.length]!;
      const lit = near || still.matches || (Math.floor(now / 640) + i) % 3 !== 0;
      if (near) {
        context.globalAlpha = 0.2;
        context.fillStyle = color;
        context.fillRect(left - 4, top - 2, 12, 14);
        context.fillRect(left - 2, top - 4, 8, 18);
      }
      context.globalAlpha = 1;
      context.fillStyle = "#8a8a8a";
      context.fillRect(left, top, 4, 2);
      context.globalAlpha = lit ? 1 : 0.28;
      context.fillStyle = color;
      context.fillRect(left, top + 2, 4, 4);
      context.fillRect(left + 1, top + 6, 2, 2);
      context.globalAlpha = 1;
    }
  }

  function drawProp(context: CanvasRenderingContext2D, prop: Prop, now: number) {
    const { left, top } = propBox(prop);
    const doorOpen = prop.name === "barn" && (prop.hot || now < doorOpenUntil);
    paint(context, PROP_SPRITES[prop.name], left, top, cell, (char, column, row) => {
      if (char === "o") return doorOpen ? "#fff0c4" : PALETTE.Y;
      if (char === "x") return doorOpen ? (row > 15 ? "#ffd27a" : "#b9863f") : PALETTE.k;
      if (char === "*")
        return lightAt(prop.hot ? column + row + Math.floor(now / 140) : column, now);
      return undefined;
    });
    if (prop.name === "barn" && !doorOpen) {
      paint(context, BARN_DOOR, left + 9 * cell, top + 12 * cell, cell, () => undefined);
    }
  }

  function drawSheep(context: CanvasRenderingContext2D, sheep: Sheep, now: number) {
    const { left, top } = sheepBox(sheep);
    const walking = now >= sheep.restUntil && !still.matches;
    const body = walking && now % 420 < 210 ? [...SHEEP.slice(0, -2), ...SHEEP_STRIDE] : SHEEP;
    const blink = (now + sheep.from * 13) % 3100 < 140;
    const color = (char: string) => (char === "e" ? (blink ? PALETTE.K : "#ffffff") : undefined);
    paint(context, body, Math.round(left), top, cell, color, sheep.dir === -1);
  }

  function drawTractor(context: CanvasRenderingContext2D, x: number, now: number) {
    const jolt = now % 260 < 130 ? 1 : 0;
    const color = (char: string, column: number) =>
      char === "*" ? lightAt(column, now) : undefined;
    const trailerWidth = TRAILER[0]!.length * cell;
    const vehicles = [
      [TRAILER, x, jolt],
      [TRACTOR, x + trailerWidth, 0],
    ] as const;
    for (const [sprite, left, bump] of vehicles) {
      const base = footing(left, sprite[0]!.length * cell);
      paint(context, sprite, Math.round(left), base - sprite.length * cell + bump, cell, color);
    }
  }

  function drawGround(context: CanvasRenderingContext2D) {
    ground.forEach((cells, i) => {
      for (let depth = 0; depth < cells; depth += 1) {
        // White on top, thinning into the page through the same dots the hero's grid uses.
        const fade = depth < 2 ? 0 : (depth - 1) / (cells + 1);
        const row = cells - depth;
        if (fade * 17 > BAYER[(row % 4) * 4 + (i % 4)]! + 1.5) continue;
        context.fillStyle = depth === 0 ? "#ffffff" : depth < 3 ? "#dcdcdb" : "#a3a3a3";
        context.fillRect(i * cell, height - row * cell, cell, cell);
      }
    });
  }

  function draw(now: number) {
    const { context } = back;
    context.clearRect(0, 0, width, height);
    drawLights(context, now);
    for (const flake of flakes) {
      const x = Math.round(flake.x);
      const y = Math.round(flake.y);
      // Behind the copy a flake is a shade, or it reads as a stray full stop.
      const behind = copy.some(
        (box) => x > box.left - 6 && x < box.right && y > box.top && y < box.bottom,
      );
      context.globalAlpha = [0.34, 0.62, 0.92][flake.depth]! * (behind ? 0.3 : 1);
      context.fillStyle = "#ffffff";
      if (flake.depth === 2) {
        context.fillRect(x + 2, y, 2, 6);
        context.fillRect(x, y + 2, 6, 2);
      } else context.fillRect(x, y, 2 + flake.depth, 2 + flake.depth);
    }
    context.globalAlpha = 1;

    if (tractorX !== null) drawTractor(context, tractorX, now);
    for (const prop of props) drawProp(context, prop, now);
    for (const sheep of flock) drawSheep(context, sheep, now);
    drawGround(context);

    front.context.clearRect(0, 0, width, height);
    for (const ledge of ledges) {
      ledge.heights.forEach((cells, i) => {
        for (let n = 0; n < cells; n += 1) {
          front.context.fillStyle = n === cells - 1 ? "#ffffff" : "#dcdcdb";
          front.context.fillRect(
            Math.round(ledge.box.left) + i * fine,
            Math.round(ledge.box.top) - (n + 1) * fine,
            fine,
            fine,
          );
        }
      });
    }
    front.context.fillStyle = "#ffffff";
    for (const piece of chips) {
      front.context.fillRect(Math.round(piece.x), Math.round(piece.y), piece.size, piece.size);
    }
  }

  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    if (now - lastDraw < FRAME_MS) return;
    lastDraw = now;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    step(dt, now);
    draw(now);
  }

  function update() {
    const run = onScreen && !document.hidden && !still.matches;
    if (run && !frame) {
      last = performance.now();
      tractorAt = Math.max(tractorAt, last + TRACTOR_FIRST_MS);
      frame = requestAnimationFrame(tick);
    } else if (!run && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    if (still.matches) draw(performance.now());
  }

  const inside = (box: Box, x: number, y: number) =>
    x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  /** The prop or sheep under a point, unless a real control is there. */
  const under = (event: PointerEvent, x: number, y: number) => {
    if ((event.target as Element).closest("a, button, input, summary, [role=tab]")) return null;
    return (
      flock.find((sheep) => inside(sheepBox(sheep), x, y)) ??
      props.find((prop) => inside(propBox(prop), x, y)) ??
      null
    );
  };
  const place = (event: PointerEvent) => {
    const rect = section.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top] as const;
  };
  const hop = (sheep: Sheep, now: number) => {
    if (now < sheep.hopUntil) return;
    sheep.hopUntil = now + HOP_MS;
    sheep.restUntil = sheep.hopUntil + 500;
  };

  function move(event: PointerEvent) {
    const [x, y] = place(event);
    const now = performance.now();
    if (pointer.inside) {
      const seconds = Math.max(0.008, (now - pointer.at) / 1000);
      pointer.vx = clamp((x - pointer.x) / seconds, -1400, 1400);
    }
    Object.assign(pointer, { x, y, at: now, inside: true });
    const target = under(event, x, y);
    for (const prop of props) prop.hot = prop === target;
    section.style.cursor = target ? "pointer" : "";
    if (still.matches) {
      draw(now);
      return;
    }
    if (target && "hop" in target) hop(target, now);
    if (y > surface(x) - cell) plough(x, y);
  }
  function leave() {
    pointer.inside = false;
    for (const prop of props) prop.hot = false;
    section.style.cursor = "";
  }
  function press(event: PointerEvent) {
    if (event.button !== 0 || still.matches) return;
    const [x, y] = place(event);
    if (y > height) return;
    const target = under(event, x, y);
    const now = performance.now();
    if (target && "hop" in target) hop(target, now);
    else if (target?.name === "barn") startTractor(now);
    else if (!(event.target as Element).closest("a, button, input, summary, [role=tab], h1, p")) {
      burst(x, y);
    }
  }
  const ledgeOf = (event: Event) =>
    ledges.find((ledge) => ledge.element.contains(event.target as Node));
  function touchLedge(event: Event) {
    const ledge = ledgeOf(event);
    if (!ledge || ledge.held) return;
    ledge.held = true;
    shed(ledge);
  }
  function leaveLedge(event: PointerEvent | FocusEvent) {
    const ledge = ledgeOf(event);
    if (!ledge || ledge.element.contains(event.relatedTarget as Node | null)) return;
    ledge.held = false;
    ledge.refillAt = performance.now() + REFILL_DELAY_MS;
  }

  const resize = new ResizeObserver(layout);
  const seen = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1]!.isIntersecting;
    update();
  });
  const listeners = new AbortController();
  const { signal } = listeners;
  section.addEventListener("pointermove", move, { signal, passive: true });
  section.addEventListener("pointerleave", leave, { signal });
  section.addEventListener("pointerdown", press, { signal });
  section.addEventListener("pointerover", touchLedge, { signal });
  section.addEventListener("pointerout", leaveLedge, { signal });
  section.addEventListener("focusin", touchLedge, { signal });
  section.addEventListener("focusout", leaveLedge, { signal });
  document.addEventListener("visibilitychange", update, { signal });
  still.addEventListener("change", update, { signal });
  layout();
  resize.observe(section);
  seen.observe(back.canvas);
  // Late fonts move the buttons without always resizing the section.
  let closed = false;
  void document.fonts?.ready.then(() => {
    if (!closed) layout();
  });

  return () => {
    closed = true;
    listeners.abort();
    resize.disconnect();
    seen.disconnect();
    cancelAnimationFrame(frame);
    section.style.cursor = "";
    back.canvas.remove();
    front.canvas.remove();
  };
}
