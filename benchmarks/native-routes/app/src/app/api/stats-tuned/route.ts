// The TypeScript route tuned by hand: a typed array sorts numbers without calling back into JS.
export async function POST(request: Request): Promise<Response> {
  const numbers = Int32Array.from((await request.json()) as number[]).sort();
  let sum = 0;
  for (const number of numbers) sum += number;
  return Response.json({
    count: numbers.length,
    sum,
    min: numbers[0],
    max: numbers[numbers.length - 1],
    median: numbers[numbers.length >> 1],
  });
}
