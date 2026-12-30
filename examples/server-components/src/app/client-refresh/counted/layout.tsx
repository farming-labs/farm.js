import type { ReactNode } from "react";

let renders = 0;

export default function CountedLayout({ children }: { children: ReactNode }) {
  renders += 1;
  return (
    <div>
      <p data-testid="layout-renders">{renders}</p>
      {children}
    </div>
  );
}
