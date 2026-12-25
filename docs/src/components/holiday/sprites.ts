// Pixel art for the holiday look: one character per cell, "." is transparent. The mark's three
// greys carry the drawing, and colour stays on the few cells that are festive.
export const PALETTE: Record<string, string> = {
  W: "#f5f5f4",
  g: "#a3a3a3",
  d: "#595959",
  K: "#3b3b3b",
  k: "#1f1f1f",
  R: "#c93a3f",
  r: "#8a2429",
  G: "#3a8a5c",
  n: "#22563a",
  Y: "#ffd27a",
  y: "#7a5a34",
  O: "#e88a3c",
  P: "#e3a19c",
};

/** Cells the painters recolour over time: `*` is a bulb, `e` an eye, `o` a window pane. */
export const LIGHTS = ["#ff5a5f", "#ffd27a", "#5fd08d", "#7cb8ff"] as const;

export type Sprite = readonly string[];

/** The three things the header mark turns into, 16 cells wide. */
export const MARK_SHEEP: Sprite = [
  "..........WW....",
  ".......RRRWW....",
  "......RRRRr.....",
  ".....RRRRRRr....",
  "....WWWWWWWW....",
  "..gWWWWWWWWWWg..",
  ".gWWWKKKKKKWWWg.",
  ".WWWKKKKKKKKWWW.",
  "ddWWKeeKKeeKWWdd",
  ".dWWKeeKKeeKWWd.",
  ".gWWKKKKKKKKWWg.",
  "..WWWKKPPKKWWW..",
  "..gWWWKKKKWWWg..",
  "....gWWWWWWg....",
  ".....dd..dd.....",
  ".....dd..dd.....",
];

export const MARK_BARN: Sprite = [
  "......WWWW......",
  "....WWWWWWWW....",
  "...WWWrrrrWWW...",
  "..WWrRRRRRRrWW..",
  ".WWrRRooooRRrWW.",
  ".WrRRRooooRRRrW.",
  "WWrRRRRRRRRRRrWW",
  "WrRRRRRRRRRRRRrW",
  ".rRRRRRRRRRRRRr.",
  ".rRRWWWWWWWWRRr.",
  ".rRRWrRWWRrWRRr.",
  ".rRRWRrWWrRWRRr.",
  ".rRRWRrWWrRWRRr.",
  ".rRRWrRWWRrWRRr.",
  ".rRRWWWWWWWWRRr.",
  "WWWWWWWWWWWWWWWW",
];

export const PINE: Sprite = [
  ".......YY.......",
  "......YYYY......",
  ".......GG.......",
  "......WWGG......",
  ".....WGGGGn.....",
  "....GGG*GGGn....",
  "......GGGn......",
  ".....WWGGGn.....",
  "....WGGGGGGn....",
  "...GG*GGGG*Gn...",
  ".....GGGGGn.....",
  "....WWWGGGGn....",
  "...WGGGGGGGGn...",
  "..GGG*GGG*GGGn..",
  ".......yy.......",
  ".......yy.......",
];

export const PINE_SMALL: Sprite = [
  "....WW....",
  "....WG....",
  "...WGGn...",
  "..WGGGGn..",
  "...WWGn...",
  "..WGGGGn..",
  ".WGGGGGGn.",
  "..WWWGGn..",
  ".WGGGGGGn.",
  "WGGGGGGGGn",
  "....yy....",
  "....yy....",
];

/** `x` cells are the barn door: planks when shut, light when open. */
export const BARN: Sprite = [
  "...........WWWW...........",
  ".........WWWWWWWW.........",
  ".......WWWWrrrrWWWW.......",
  ".....WWWWrRRRRRRrWWWW.....",
  "...WWWWrRRRRRRRRRRrWWWW...",
  "..WWWrRRRRggggggRRRRrWWW..",
  "..WWrRRRRRgoogogRRRRRrWW..",
  ".WWrRRRRRRgoogogRRRRRRrWW.",
  ".WWrRRRRRRggggggRRRRRRrWW.",
  "WWrRRRRRRRRRRRRRRRRRRRRrWW",
  "WWrRrRRrRRrRRRRrRRrRRrRrWW",
  "..rRrRRrgggggggggggRRrRr..",
  "..rRrRRrgxxxxxxxxxgRRrRr..",
  "..rRrRRrgxxxxxxxxxgRRrRr..",
  "..rRrRRrgxxxxxxxxxgRRrRr..",
  "..rRrRRrgxxxxxxxxxgRRrRr..",
  "..rRrRRrgxxxxxxxxxgRRrRr..",
  "..rRrRRrgxxxxxxxxxgRRrRr..",
  "..rRrRRrgxxxxxxxxxgRRrRr..",
];

/** The shut door, laid over the barn's `x` cells. */
export const BARN_DOOR: Sprite = [
  "grrrgrrrg",
  "rgrrgrrgr",
  "rrgrgrgrr",
  "rrrgggrrr",
  "rrgrgrgrr",
  "rgrrgrrgr",
  "grrrgrrrg",
];

export const SILO: Sprite = [
  "...WWW...",
  ".WWWWWWW.",
  "WWWWWWWWW",
  "gWWWWWWWd",
  ".ggggddd.",
  ".gdddddK.",
  ".gdddddK.",
  ".ggggddd.",
  ".gdddddK.",
  ".gdddddK.",
  ".gdddddK.",
  ".ggggddd.",
  ".gdddddK.",
  ".gdddddK.",
  ".gdddddK.",
  ".ggggddd.",
  ".gdddddK.",
  ".gdddddK.",
  ".gdddddK.",
  ".ggggddd.",
  ".gdddddK.",
  ".gdddddK.",
];

export const SNOWMAN: Sprite = [
  "...KKKK...",
  "...KKKK...",
  "...RRRR...",
  ".KKKKKKKK.",
  "...WWWW...",
  "..WkWWkW..",
  "..WWOOOW..",
  "..gRRRRg..",
  "..WWWRRW..",
  ".WWkWWRWW.",
  ".WWWWWWWg.",
  ".gWkWWWWg.",
  "..gWWWWg..",
];

export const FENCE: Sprite = [
  ".WW......WW.",
  ".gd......gd.",
  "gggggggggggg",
  ".gd......gd.",
  "gggggggggggg",
  ".gd......gd.",
  ".gd......gd.",
];

/** Facing right; the legs are the last two rows, so the walk swaps them for `SHEEP_STRIDE`. */
export const SHEEP: Sprite = [
  "...........W.",
  ".........RRR.",
  "........RRRR.",
  "..WWWWWWWWWW.",
  ".WWWWWWWWKKK.",
  "WWWWWWWWKKeKK",
  "WWWWWWWWKKKKK",
  "WWWWWWWWWKK..",
  "gWWWWWWWWW...",
  ".gggWWWWg....",
  "..d.d.d.d....",
  "..d.d.d.d....",
];
export const SHEEP_STRIDE: Sprite = ["..d.d.d.d....", ".d..d..d.d..."];

export const TRACTOR: Sprite = [
  "...WWWWWWW......",
  "...ggggggg......",
  "...gKKKKKg..d...",
  "...gKKPPKg..d...",
  "...gKKRRKg..d...",
  "..RRRRRRRRRRRRR.",
  ".RRRRRRRRRRRRRRR",
  ".RRRRRRRRrRrRrRY",
  ".ddddRRRRrRrRrRR",
  "ddKKddRRRRRddd..",
  "dKggKddrrrddKdd.",
  "dKggKd....dKgKd.",
  "ddKKdd....ddKdd.",
  ".dddd......ddd..",
];

/** Towed behind the tractor, with a pine and a few presents on the bed. */
export const TRAILER: Sprite = [
  "....WW............",
  "....WG............",
  "...WGGn...........",
  "..WGG*Gn..........",
  "...WWGn...........",
  "..WGGGGn...Y.Y....",
  ".W*GGG*Gn...Y.....",
  "..WWWGGn..RRYRR...",
  ".WGGGG*Gn.RRYRR.W.",
  "WG*GGGGGGnYYYYYGYG",
  "....yy....RRYRRGYG",
  "yyyyyyyyyyyyyyyyyy",
  "yyyyyyyyyyyyyyyyyy",
  "...ddd.....ddd....",
  "...dKd.....dKd....",
  "...ddd.....ddd....",
];
