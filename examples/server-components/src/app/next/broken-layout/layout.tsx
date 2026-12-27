import type { ReactNode } from "react";

export default function OuterLayout({ children }: { children: ReactNode }) {
  return <section data-testid="outer-layout">{children}</section>;
}
