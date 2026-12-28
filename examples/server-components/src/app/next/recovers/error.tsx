"use client";
import { Counter } from "../../../components/counter";

export default function RecoversError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <section>
      <h1>Not recovered yet</h1>
      <p data-testid="error-kind">{error instanceof Error ? "an error" : typeof error}</p>
      <Counter start={0} label="Error clicks" />
      <button type="button" onClick={reset}>
        Try again
      </button>
    </section>
  );
}
