// @vitest-environment node
import { describe, expect, it } from "vitest";
import { normalizeWebhookConfig } from "../../../farm-integration-utils/src/webhooks";
import { splitPath } from "../integration-middleware-matcher";

const defaults = {
  defaultName: "default",
  defaultPath: "/api/webhook",
  defaultSecret: "whsec_default",
};

describe("normalizeWebhookConfig", () => {
  it("returns no definitions when webhooks are not configured", () => {
    expect(normalizeWebhookConfig({ ...defaults })).toEqual([]);
  });

  it("fills in the default name, path, and secret for a single definition", () => {
    const onEvent = () => {};
    expect(normalizeWebhookConfig({ ...defaults, webhooks: { onEvent } })).toEqual([
      { onEvent, name: "default", path: "/api/webhook", secret: "whsec_default" },
    ]);
  });

  it("keeps a single definition's own path and secret", () => {
    expect(
      normalizeWebhookConfig({
        ...defaults,
        webhooks: { path: "/billing/webhook", secret: "whsec_own" },
      }),
    ).toEqual([{ name: "default", path: "/billing/webhook", secret: "whsec_own" }]);
  });

  it("names map entries by key, keeps their paths, and falls back to the default secret", () => {
    expect(
      normalizeWebhookConfig({
        ...defaults,
        webhooks: {
          billing: { path: "/billing/webhook", secret: "whsec_billing" },
          connect: { path: "/billing/connect-webhook" },
        },
      }),
    ).toEqual([
      { name: "billing", path: "/billing/webhook", secret: "whsec_billing" },
      { name: "connect", path: "/billing/connect-webhook", secret: "whsec_default" },
    ]);
  });

  it("rejects a map entry that is not an object", () => {
    expect(() =>
      normalizeWebhookConfig({
        ...defaults,
        webhooks: { billing: null } as never,
      }),
    ).toThrow('Webhook "billing" must be configured with an object.');
  });

  it("rejects a map entry without an explicit path", () => {
    for (const path of [undefined, "", "   "]) {
      expect(() =>
        normalizeWebhookConfig({
          ...defaults,
          webhooks: {
            billing: { path: "/billing/webhook" },
            connect: { path, secret: "whsec_connect" },
          },
        }),
      ).toThrow(
        'Webhook "connect" requires an explicit path when multiple webhooks are configured.',
      );
    }
  });

  it("rejects an empty path on a single definition", () => {
    for (const path of ["", "   "]) {
      expect(() => normalizeWebhookConfig({ ...defaults, webhooks: { path } })).toThrow(
        'Webhook "default" requires a non-empty path.',
      );
    }
  });

  it("rejects two webhooks with the same path and names both", () => {
    expect(() =>
      normalizeWebhookConfig({
        ...defaults,
        webhooks: {
          billing: { path: "/billing/webhook" },
          connect: { path: "/billing/webhook" },
        },
      }),
    ).toThrow(
      'Webhook path "/billing/webhook" is duplicated in the integration config: webhooks "billing" and "connect" use the same route.',
    );
  });

  it.each(["/billing/webhook/", "/billing//webhook", "//billing/webhook"])(
    "rejects %s as a duplicate of /billing/webhook because the router ignores empty segments",
    (duplicate) => {
      expect(splitPath(duplicate)).toEqual(splitPath("/billing/webhook"));

      expect(() =>
        normalizeWebhookConfig({
          ...defaults,
          webhooks: {
            billing: { path: "/billing/webhook", secret: "whsec_billing" },
            connect: { path: duplicate, secret: "whsec_connect" },
          },
        }),
      ).toThrow(
        `Webhook path "${duplicate}" is duplicated in the integration config: webhooks "billing" and "connect" use the same route. "/billing/webhook" and "${duplicate}" match the same requests because empty path segments are ignored.`,
      );
    },
  );

  it("accepts paths that differ by more than slashes", () => {
    const definitions = normalizeWebhookConfig({
      ...defaults,
      webhooks: {
        billing: { path: "/billing/webhook" },
        connect: { path: "/billing/webhook/connect" },
        other: { path: "/billing-webhook" },
      },
    });

    expect(definitions.map((definition) => definition.path)).toEqual([
      "/billing/webhook",
      "/billing/webhook/connect",
      "/billing-webhook",
    ]);
  });
});
