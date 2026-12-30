import { Suspense } from "react";

export const dynamic = "force-dynamic";

async function LateFailure(): Promise<never> {
  await new Promise((resolve) => setTimeout(resolve, 300));
  throw new Error("next: a streamed part failed");
}

// An error after the shell has streamed: the status is already 200.
export default function LateBrokenPage() {
  return (
    <section>
      <h1>Streamed failure</h1>
      <Suspense fallback={<p>Loading</p>}>
        <LateFailure />
      </Suspense>
    </section>
  );
}
