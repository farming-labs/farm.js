"use client";
import { useState } from "react";

export default function RecoverError({ error, reset }: { error: Error; reset: () => void }) {
  const [count, setCount] = useState(0);
  return (
    <section>
      <h1>The page failed</h1>
      {process.env.NODE_ENV !== "production" && <p>{error.message}</p>}
      <button data-testid="recover-error-count" type="button" onClick={() => setCount(count + 1)}>
        {count}
      </button>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </section>
  );
}
