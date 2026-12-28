"use client";

// Inside the layout that fails, so the error.tsx above it answers.
export default function InnerError() {
  return <p data-testid="inner-error">Never shown.</p>;
}
