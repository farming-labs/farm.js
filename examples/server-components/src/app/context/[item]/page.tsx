import { Link } from "@farm.js/core/client";
import * as React from "react";
import { Clicker } from "../../../components/battle/crash";
import { LateAddress } from "../../../components/late-address";
import { ThemeLabel } from "../../../components/theme";

// React Server Components have no contexts: in `rsc` mode, this is null.
const Distance = "createContext" in React ? React.createContext(4000) : null;

// In islands mode, a server component that reads a context stays HTML in the layout's tree, so
// LateAddress hydrates as its own island when it scrolls into view.
function LateAddressSection() {
  return (
    <div style={{ paddingTop: Distance ? React.useContext(Distance) : 4000 }}>
      <LateAddress />
    </div>
  );
}

// Pages of one layout that hydrates as one React root: the next one updates the page on screen.
export default async function ContextItemPage({
  params,
}: {
  params: { item: string } | Promise<{ item: string }>;
}) {
  const { item } = await params;
  return (
    <section>
      <h1>{`Item ${item}`}</h1>
      <ThemeLabel />
      <Clicker name="item" />
      <Link href={item === "a" ? "/context/b" : "/context/a"} data-next>
        Next item
      </Link>
      <Link href="/context/twin" data-twin>
        Another page
      </Link>
      {item === "b" && <LateAddressSection />}
    </section>
  );
}
