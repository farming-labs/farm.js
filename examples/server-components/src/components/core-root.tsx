"use client";
import { useState } from "react";
import { Link, usePathname } from "@farm.js/core";

export function CoreRootClient() {
  const pathname = usePathname();
  const [count, setCount] = useState(0);
  return (
    <div>
      <button type="button" onClick={() => setCount(count + 1)}>{`${pathname}: ${count}`}</button>
      <Link href="/nav/b">Client link</Link>
    </div>
  );
}
