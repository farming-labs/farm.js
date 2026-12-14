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

test("every response gets a unique X-Request-Id and its pathname is logged", async () => {
  const requests = [
    { path: "/", status: 200 },
    { path: "/", status: 200 },
    { path: "/about", status: 200 },
    { path: `/missing-${randomUUID()}`, status: 404 },
  ];
  const ids = [];
  for (const { path, status } of requests) {
    const outputStart = app.getOutput().length;
    const response = await fetch(`${app.url}${path}`);
    await response.arrayBuffer();
    expect(response.status, path).toBe(status);
    const id = response.headers.get("x-request-id")?.trim();
    expect(id, `X-Request-Id for ${path}`).toBeTruthy();
    ids.push(id);
    await expect.poll(() => app.getOutput().slice(outputStart), { timeout: 5_000 }).toContain(path);
  }
  expect(new Set(ids).size).toBe(requests.length);
});
