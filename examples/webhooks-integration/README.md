# Farm.js Webhooks Integration Example

Demonstrates `@farm.js/webhooks` in a Farm.js application:

- Typed outgoing event catalog (`defineEvents` + `event`) in `src/lib/webhooks.ts`
- `webhooks(...)` integration with persistent local storage, `authorize`, `onEndpointDisabled`, and a verified + deduplicated GitHub receiver in `src/lib/integrations.ts`
- Required cron retry schedule in `farm.config.ts` targeting `/api/webhooks/retry`
- Server-side `api.webhooks.invoicePaid.send(...)` call in `src/app/api/invoices/pay/route.ts`

## Run

```bash
pnpm --filter @farm.js/core build
pnpm --filter @farm.js/webhooks build
pnpm --dir examples/webhooks-integration dev
```
