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

function subscribe(body: string) {
  return fetch(`${app.url}/api/subscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

test("a valid email gets 201 with the saved address", async () => {
  const response = await subscribe(JSON.stringify({ email: "ada@example.com" }));
  expect(response.status).toBe(201);
  expect(response.headers.get("content-type")).toMatch(/^application\/json/);
  expect(await response.json()).toMatchObject({ email: "ada@example.com" });
});

test.each([
  ["an invalid email", JSON.stringify({ email: "not-an-email" })],
  ["a missing email", JSON.stringify({})],
  ["a body that is not JSON", "{"],
])("%s gets a JSON 400", async (_label, body) => {
  const response = await subscribe(body);
  expect(response.status).toBe(400);
  expect(response.headers.get("content-type")).toMatch(/^application\/json/);
  await response.json();
});
