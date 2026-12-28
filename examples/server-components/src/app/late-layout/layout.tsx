import type { ReactNode } from "react";
import { Link } from "@farm.js/core/client";
import { LateAddress } from "../../components/late-address";

// LateAddress is far below the fold and stays with the layout when the page changes, so in islands
// mode it hydrates with the HTML of the page opened first.
export default function LateLayout({ children }: { children: ReactNode }) {
  return (
    <section>
      <nav>
        <Link href="/late-layout/next?token=rye">Next page</Link>
      </nav>
      {children}
      <div style={{ height: 4000 }} />
      <LateAddress />
    </section>
  );
}
