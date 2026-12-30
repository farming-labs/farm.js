"use client";

import { useState } from "react";
import { useRouter } from "@farm.js/core/navigation";

/** What a client page holds in the browser: state, typed text and what it awaits a refresh for. */
export function RefreshPanel() {
  const router = useRouter();
  const [count, setCount] = useState(0);
  const [refreshes, setRefreshes] = useState(0);
  return (
    <section>
      <h1>Client refresh</h1>
      <button type="button" onClick={() => setCount(count + 1)}>
        Page clicks: {count}
      </button>
      <input aria-label="Note" />
      <button
        type="button"
        onClick={async () => {
          await router.refresh();
          setRefreshes((done) => done + 1);
        }}
      >
        Refreshed: {refreshes}
      </button>
    </section>
  );
}
