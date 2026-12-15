"use client";

import { useState } from "react";

export function LayoutCounter({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return (
    <button type="button" data-testid="async-layout-counter" onClick={() => setCount(count + 1)}>
      {label}: {count}
    </button>
  );
}
