"use client";
import { useEffect, useState, type ReactNode } from "react";
import { summarize } from "./actions";

export function Summary() {
  const [summary, setSummary] = useState<ReactNode>(null);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return (
    <div>
      <button
        type="button"
        data-hydrated={String(hydrated)}
        onClick={async () => setSummary(await summarize())}
      >
        Summarize
      </button>
      {summary}
    </div>
  );
}
