// The TypeScript route again, to measure what two identical routes differ by.
function isPrime(candidate: number): boolean {
  for (let divisor = 2; divisor * divisor <= candidate; divisor++) {
    if (candidate % divisor === 0) return false;
  }
  return true;
}

export function GET(request: Request): Response {
  const limit = Number(new URL(request.url).searchParams.get("limit"));
  let primes = 0;
  for (let candidate = 2; candidate < limit; candidate++) {
    if (isPrime(candidate)) primes++;
  }
  return Response.json({ limit, primes });
}
