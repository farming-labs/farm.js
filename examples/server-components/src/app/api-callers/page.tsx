import { ApiCallersClient } from "../../components/api-callers";
import { api } from "../../lib/api";

export const dynamic = "force-dynamic";

export default async function ApiCallersPage() {
  const { data } = await api.echo.get({ query: { word: "server" } });
  return (
    <section>
      <h1>API callers</h1>
      <p data-testid="server-call">{data?.echo}</p>
      <ApiCallersClient />
    </section>
  );
}
