import type { ReactNode } from "react";
import { Link } from "@farm.js/core/client";
import { Address } from "../../components/address";
import { Counter } from "../../components/counter";
import { NavigationState, ScrollPanel } from "../../components/router-hooks";

export default function AddressLayout({ children }: { children: ReactNode }) {
  return (
    <div>
      <Address /> <NavigationState />
      <ScrollPanel />
      <Counter start={0} label="Kept" />
      <Link href="/address/one">One</Link> <Link href="/address/two?tab=2">Two</Link>
      {children}
    </div>
  );
}
