"use client";
import { useState } from "react";

export function CrashButton() {
  const [crashed, setCrashed] = useState(false);
  if (crashed) throw new Error("crashed in the browser");
  return (
    <button type="button" onClick={() => setCrashed(true)}>
      Crash
    </button>
  );
}
