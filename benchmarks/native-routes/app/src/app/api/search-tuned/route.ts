// The TypeScript route tuned by hand: names stay bytes in typed arrays, the two rows of the
// distance table are allocated once, and only the names that are returned become strings.
const COUNT = 2_000;
const MAX_LENGTH = 14;

export function GET(request: Request): Response {
  const q = new TextEncoder().encode(new URL(request.url).searchParams.get("q") ?? "");
  const bytes = new Uint8Array(COUNT * MAX_LENGTH);
  const lengths = new Uint8Array(COUNT);
  const distances = new Int32Array(COUNT);
  let previous = new Int32Array(MAX_LENGTH + 1);
  let current = new Int32Array(MAX_LENGTH + 1);
  let seed = 42;
  for (let index = 0; index < COUNT; index++) {
    const start = index * MAX_LENGTH;
    seed = (seed * 1_103 + 12_345) % 1_000_003;
    const length = 5 + (seed % 10);
    lengths[index] = length;
    for (let at = 0; at < length; at++) {
      seed = (seed * 1_103 + 12_345) % 1_000_003;
      bytes[start + at] = 97 + (seed % 26);
    }
    for (let j = 0; j <= length; j++) previous[j] = j;
    for (let i = 0; i < q.length; i++) {
      const wanted = q[i]!;
      let left = i + 1;
      current[0] = left;
      for (let j = 0; j < length; j++) {
        const replaced = previous[j]! + (wanted === bytes[start + j]! ? 0 : 1);
        const removed = previous[j + 1]! + 1;
        left = left + 1;
        if (removed < left) left = removed;
        if (replaced < left) left = replaced;
        current[j + 1] = left;
      }
      const swap = previous;
      previous = current;
      current = swap;
    }
    distances[index] = previous[length]!;
  }

  const name = (index: number) =>
    String.fromCharCode(
      ...bytes.subarray(index * MAX_LENGTH, index * MAX_LENGTH + lengths[index]!),
    );
  // The five best need every name as near as the fifth, to break ties by name.
  const limit = distances.toSorted()[4]!;
  const matches: { name: string; distance: number }[] = [];
  for (let index = 0; index < COUNT; index++) {
    if (distances[index]! <= limit)
      matches.push({ name: name(index), distance: distances[index]! });
  }
  matches.sort((a, b) => a.distance - b.distance || (a.name < b.name ? -1 : 1));
  return Response.json(matches.slice(0, 5));
}
