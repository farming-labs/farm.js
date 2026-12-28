import { AddressWriter } from "../../components/address-writer";
import { LateAddress } from "../../components/late-address";

export const dynamic = "force-dynamic";

// LateAddress is far below the fold, so in islands mode it hydrates after a click on the writer.
export default function LateAddressPage() {
  return (
    <section>
      <h1>Late address</h1>
      <AddressWriter />
      <div style={{ height: 4000 }} />
      <LateAddress />
    </section>
  );
}
