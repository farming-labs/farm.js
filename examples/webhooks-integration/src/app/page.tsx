import { api } from "../lib/api.server";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const result = await api.webhooks.endpoints.list({ query: { owner: "team_demo" } });
  const endpoints = result.data?.endpoints ?? [];

  return (
    <main>
      <h1>Farm.js Webhooks Integration</h1>
      <p>
        This example mounts <code>@farm.js/webhooks</code> with typed <code>defineEvents</code>,
        persistent storage, a cron retry route at <code>/api/webhooks/retry</code>, and a verified
        GitHub receiver at <code>/api/hooks/github</code>.
      </p>

      <section>
        <h2>Demo Team Endpoints ({endpoints.length})</h2>
        {endpoints.length === 0 ? (
          <p>No endpoints registered for team_demo yet.</p>
        ) : (
          <ul>
            {endpoints.map((endpoint) => (
              <li key={endpoint.id}>
                <code>{endpoint.url}</code> ({endpoint.events.join(", ")}) —{" "}
                {endpoint.enabled ? "enabled" : "disabled"}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
