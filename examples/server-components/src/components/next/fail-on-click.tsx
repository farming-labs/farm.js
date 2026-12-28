"use client";

import { useState } from "react";

export function FailOnClick() {
  const [failed, setFailed] = useState(false);
  if (failed) throw new Error("next: a client component failed");
  return (
    <button type="button" onClick={() => setFailed(true)}>
      Fail
    </button>
  );
}
