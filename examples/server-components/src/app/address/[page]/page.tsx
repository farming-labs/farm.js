import { Draft } from "../../../components/router-hooks";

export const dynamic = "force-dynamic";

let renders = 0;

export default async function AddressPage({ params }: { params: Promise<{ page: string }> }) {
  return (
    <section>
      <h1>{`Address ${(await params).page}`}</h1>
      <p data-testid="renders">{`Render ${++renders}`}</p>
      <Draft />
    </section>
  );
}
