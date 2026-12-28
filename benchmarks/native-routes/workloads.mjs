const NUMBERS = 10_000;

// A fixed pseudo-random list, so every run and language gets the same body.
function numbers() {
  const list = [];
  let seed = 7;
  for (let index = 0; index < NUMBERS; index++) {
    seed = (seed * 1_103 + 12_345) % 1_000_003;
    list.push(seed - 500_000);
  }
  return list;
}

function statsAnswer(list) {
  const sorted = list.toSorted((a, b) => a - b);
  return JSON.stringify({
    count: list.length,
    sum: list.reduce((sum, number) => sum + number, 0),
    min: sorted[0],
    max: sorted.at(-1),
    median: sorted[Math.floor(list.length / 2)],
  });
}

const list = numbers();

/**
 * What each route is asked, and the exact body every language must answer with.
 * `search` has no answer written down: the run fails unless all languages agree.
 */
export const workloads = [
  {
    name: "light",
    title: "Near-empty request",
    route: "primes",
    query: "?limit=2",
    answer: '{"limit":2,"primes":0}',
  },
  {
    name: "primes",
    title: "Count primes below 100,000",
    route: "primes",
    query: "?limit=100000",
    answer: '{"limit":100000,"primes":9592}',
  },
  {
    name: "stats",
    title: "Parse and sort 10,000 JSON numbers",
    route: "stats",
    method: "POST",
    body: JSON.stringify(list),
    answer: statsAnswer(list),
  },
  { name: "search", title: "Fuzzy-search 2,000 names", route: "search", query: "?q=farmjs" },
];

export const languages = ["ts", "rust", "blood"];
