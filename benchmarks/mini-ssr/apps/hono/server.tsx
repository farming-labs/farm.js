import { serve } from "@hono/node-server";
import { Hono } from "hono";

const items = Array.from({ length: 120 }, (_, index) => ({
  id: index + 1,
  label: `Benchmark item ${String(index + 1).padStart(3, "0")}`,
}));

function BenchmarkPage() {
  const renderedAt = Date.now();
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Framework benchmark fixture</title>
        <link rel="stylesheet" href="/benchmark.css" />
      </head>
      <body>
        <main
          data-benchmark-marker="framework-benchmark-v1"
          data-item-count={items.length}
          data-rendered-at={renderedAt}
        >
          <header>
            <p>Dynamic SSR fixture</p>
            <h1>Framework benchmark fixture</h1>
            <time datetime={new Date(renderedAt).toISOString()}>{renderedAt}</time>
          </header>
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <span>{item.id}</span>
                <strong>{item.label}</strong>
              </li>
            ))}
          </ul>
        </main>
      </body>
    </html>
  );
}

const app = new Hono();
app.get("/", (c) => c.html(<BenchmarkPage />));
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: "127.0.0.1" });
