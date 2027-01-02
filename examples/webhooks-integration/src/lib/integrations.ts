import { github, webhooks } from "@farm.js/webhooks";
import { events } from "./webhooks.ts";

export const appIntegrations = {
  webhooks: webhooks({
    events,
    storage: "webhooks",
    async authorize(request) {
      // Replace with your real session check (for example `@farm.js/auth` or Better Auth).
      const teamId = request.headers.get("x-demo-team");
      if (!teamId) {
        return new Response("Sign in first (pass x-demo-team header in this example)", {
          status: 401,
        });
      }
      return { owner: teamId };
    },
    async onEndpointDisabled({ endpoint, reason, consecutiveFailures }) {
      console.warn(
        `[webhooks-example] Disabled endpoint ${endpoint.id} after ${consecutiveFailures} failures: ${reason}`,
      );
    },
    receive: {
      github: {
        path: "/api/hooks/github",
        scheme: github(),
        secret: process.env.GITHUB_WEBHOOK_SECRET,
        async onEvent(event) {
          console.log("[webhooks-example] Received GitHub event:", event.id, event.type);
        },
      },
    },
  }),
} as const;

export type AppIntegrations = typeof appIntegrations;
