export async function POST(request: Request): Promise<Response> {
  const numbers = (await request.json()) as number[];
  let sum = 0;
  for (const number of numbers) sum += number;
  numbers.sort((a, b) => a - b);
  return Response.json({
    count: numbers.length,
    sum,
    min: numbers[0],
    max: numbers[numbers.length - 1],
    median: numbers[Math.floor(numbers.length / 2)],
  });
}
