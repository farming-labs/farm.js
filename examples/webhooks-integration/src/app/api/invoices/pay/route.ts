import { api } from "../../../../lib/api.server";

export async function POST(request: Request) {
  const payload = (await request.json()) as {
    owner: string;
    id: string;
    amountCents: number;
  };
  const result = await api.webhooks.invoicePaid.send({
    body: {
      owner: payload.owner,
      data: {
        id: payload.id,
        amountCents: payload.amountCents,
        paidAt: new Date().toISOString(),
      },
    },
  });
  if (result.error) {
    const status = "status" in result.error ? result.error.status : 400;
    return Response.json({ error: result.error.message }, { status });
  }
  return Response.json(result.data);
}
