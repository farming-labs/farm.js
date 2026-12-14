import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildFarmApp, startFarmServer } from "./__agent_eval__/farm-test-utils.mjs";

let app: Awaited<ReturnType<typeof startFarmServer>>;

beforeAll(async () => {
  await buildFarmApp();
  app = await startFarmServer();
}, 360_000);

afterAll(async () => {
  await app?.stop();
});

function headings(html: string): string[] {
  return [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((match) =>
    match[1].replace(/<[^>]+>/g, "").trim(),
  );
}

test.each([
  {
    slug: "first-frost",
    title: "First frost on the east field",
    body: "The squash came in two days before the frost",
  },
  {
    slug: "seed-library",
    title: "Opening the seed library",
    body: "Neighbours can now borrow seed in spring",
  },
])("/posts/$slug renders that post", async ({ slug, title, body }) => {
  const response = await fetch(`${app.url}/posts/${slug}`);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(headings(html)).toContain(title);
  expect(html).toContain(body);
});

test("an unknown slug answers 404", async () => {
  const response = await fetch(`${app.url}/posts/missing-${randomUUID()}`);
  await response.arrayBuffer();
  expect(response.status).toBe(404);
});
