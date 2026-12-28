/** Client-owned reset callbacks must not be serialized from the RSC server. */
export function generateErrorFallbackEntry(): string {
  return `"use client";
import React from 'react';

export default function ServerErrorFallback({ Fallback, message, fallbackProps }) {
  const error = new Error(message);
  const reset = () => window.location.reload();
  return React.createElement(Fallback, { ...fallbackProps, error, reset });
}
`;
}

/**
 * In the head of the default error page, which has no router. A client navigation that crashed
 * reloads into it, and Back from there only fires popstate: load the page it returns to.
 */
export const ERROR_PAGE_BACK_SCRIPT = `<script>addEventListener("popstate",function(){location.reload()})</script>`;
