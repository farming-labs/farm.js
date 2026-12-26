import type { PageProps } from "@farm.js/core";

/** What a page reads from the props every engine passes it. */
export function ShowProps({ path, searchParams, middleware }: PageProps) {
  return (
    <dl>
      <dd data-testid="path">{path}</dd>
      <dd data-testid="query">{String(searchParams.q)}</dd>
      <dd data-testid="reader">{middleware?.data.get("reader")?.name}</dd>
    </dl>
  );
}
