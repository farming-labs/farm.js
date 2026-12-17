import { defineEvents, event } from "@farm.js/webhooks";
import { z } from "zod";

export const events = defineEvents({
  invoicePaid: event({
    type: "invoice.paid",
    description: "Sent when a customer invoice is paid.",
    schema: z.object({
      id: z.string(),
      amountCents: z.number().int().positive(),
      paidAt: z.string(),
    }),
  }),
  invoiceRefunded: event({
    type: "invoice.refunded",
    description: "Sent when a customer invoice is refunded.",
    schema: z.object({
      id: z.string(),
      reason: z.string(),
    }),
  }),
});
