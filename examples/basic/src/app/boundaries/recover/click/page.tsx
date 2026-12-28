"use client";
import { useState } from "react";

// Fails in the browser, after it has loaded.
export default function FailOnClickPage() {
  const [failed, setFailed] = useState(false);
  if (failed) throw new Error("Failed in the browser");
  return (
    <section>
      <h1>Not failed yet</h1>
      <button type="button" onClick={() => setFailed(true)}>
        Fail
      </button>
    </section>
  );
}
