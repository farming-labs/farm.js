// Ranks 2,000 generated names by edit distance to `q`, as a typo-tolerant search does.
function names(): string[] {
  const list: string[] = [];
  let seed = 42;
  for (let index = 0; index < 2_000; index++) {
    let name = "";
    seed = (seed * 1_103 + 12_345) % 1_000_003;
    const length = 5 + (seed % 10);
    for (let at = 0; at < length; at++) {
      seed = (seed * 1_103 + 12_345) % 1_000_003;
      name += String.fromCharCode(97 + (seed % 26));
    }
    list.push(name);
  }
  return list;
}

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  let current = Array.from({ length: b.length + 1 }, () => 0);
  for (let i = 0; i < a.length; i++) {
    current[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const cost = a.charCodeAt(i) === b.charCodeAt(j) ? 0 : 1;
      current[j + 1] = Math.min(previous[j + 1]! + 1, current[j]! + 1, previous[j]! + cost);
    }
    [previous, current] = [current, previous];
  }
  return previous[b.length]!;
}

export function GET(request: Request): Response {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const matches = names().map((name) => ({ name, distance: distance(q, name) }));
  matches.sort((a, b) => a.distance - b.distance || (a.name < b.name ? -1 : 1));
  return Response.json(matches.slice(0, 5));
}
