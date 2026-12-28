"use client";

import type { ErrorProps } from "@farm.js/core";
import { ShowProps } from "../show-props";

export default function BrokenPageError({ error: _error, reset: _reset, ...props }: ErrorProps) {
  return (
    <section>
      <h1>Route props in an error boundary</h1>
      <ShowProps {...props} />
    </section>
  );
}
