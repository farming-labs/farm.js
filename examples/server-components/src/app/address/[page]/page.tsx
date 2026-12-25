export default async function AddressPage({ params }: { params: Promise<{ page: string }> }) {
  return <h1>{`Address ${(await params).page}`}</h1>;
}
