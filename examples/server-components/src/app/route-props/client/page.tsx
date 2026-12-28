"use client";

import type { PageProps } from "@farm.js/core";
import { useState } from "react";
import { ShowProps } from "../show-props";

export default function RoutePropsClientPage(props: PageProps) {
  const [count, setCount] = useState(0);
  return (
    <section>
      <h1>Route props in a client page</h1>
      <ShowProps {...props} />
      <button type="button" onClick={() => setCount(count + 1)}>
        Count {count}
      </button>
    </section>
  );
}
