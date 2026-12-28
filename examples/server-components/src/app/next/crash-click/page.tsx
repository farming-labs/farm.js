"use client";
import { useState } from "react";

// Fails in the browser, with no error.tsx in its folder or above.
export default function CrashClickPage() {
  const [crashed, setCrashed] = useState(false);
  if (crashed) throw new Error("crashed in the browser");
  return (
    <section>
      <h1>Works until the click</h1>
      <button type="button" onClick={() => setCrashed(true)}>
        Crash
      </button>
    </section>
  );
}
