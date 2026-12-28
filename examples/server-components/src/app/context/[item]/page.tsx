import { Link } from "@farm.js/core/client";
import { useId } from "react";
import { Clicker } from "../../../components/battle/crash";
import { LateAddress } from "../../../components/late-address";
import { ThemeLabel } from "../../../components/theme";

// A server component that calls a hook stays HTML in the layout's tree, so LateAddress
// hydrates as its own island when it scrolls into view.
function LateAddressSection() {
  return (
    <div id={useId()} style={{ paddingTop: 4000 }}>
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
