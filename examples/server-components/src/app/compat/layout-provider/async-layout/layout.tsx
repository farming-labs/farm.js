import type { ReactNode } from "react";
import { LayoutCounter } from "../../../../components/compat/layout-counter";
import { LayoutMenu } from "../../../../components/compat/layout-menu";

// An async layout below the themed layout, which hydrates as one root: the root rebuilds it from
// its server tree, and its client component hydrates there.
export default async function AsyncLayout({ children }: { children: ReactNode }) {
  const label = await Promise.resolve("async layout");
  return (
    <section>
      <LayoutCounter label={label} />
      <LayoutMenu />
      {children}
    </section>
  );
}
