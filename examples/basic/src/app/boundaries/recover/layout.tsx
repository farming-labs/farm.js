"use client";
import { useState, type ReactNode } from "react";

export default function RecoverLayout({ children }: { children: ReactNode }) {
  const [count, setCount] = useState(0);
  return (
    <div>
      <button data-testid="recover-layout-count" type="button" onClick={() => setCount(count + 1)}>
        {count}
      </button>
      {children}
    </div>
  );
}
