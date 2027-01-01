import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createBootClickHoldScript,
  createDocumentClickHoldScript,
} from "../server/prehydration-hold-script";
import { createPreHydrationClickQueueScript } from "../server/renderer";

type HoldWindow = typeof window & {
  __FARM_PREHYDRATION_CLICK_QUEUE__?: Array<{ target: Element; kind: string }>;
  __FARM_HYDRATED__?: boolean;
};

const holdWindow = window as HoldWindow;

function submit(form: HTMLFormElement): Event {
  const event = new Event("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(event);
  return event;
}

it("only holds interactions an island can replay on an islands-only page", () => {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = `
    <form id="native"><button type="button">Native</button></form>
    <f-island src="/counter.js">
      <button type="button"><span>Count</span></button>
      <a href="#target"><span role="button">Link</span></a>
      <form id="owned"><button>Save</button><input type="reset" /></form>
    </f-island>`;
  const state = {} as HoldWindow;
  const script = createPreHydrationClickQueueScript("islands");
  new Function("window", "document", script.replace(/^<script>/, "").replace(/<\/script>$/, ""))(
    state,
    doc,
  );
  const click = (selector: string, ctrlKey = false) =>
    doc
      .querySelector(selector)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey }));
  expect(click("#native button")).toBe(true);
  expect(submit(doc.querySelector("#native")!).defaultPrevented).toBe(false);
  expect(click("a span")).toBe(true);
  expect(click("button span", true)).toBe(true);
  expect(click("button span")).toBe(false);
  const form = doc.querySelector<HTMLFormElement>("#owned")!;
  // HTML forms must still post when the client entry fails to load.
  expect(submit(form).defaultPrevented).toBe(false);
  form.addEventListener("submit", (event) => event.preventDefault());
  expect(click("#owned button")).toBe(true);
  expect(click("#owned input")).toBe(true);
  doc.querySelector("f-island")!.setAttribute("data-farm-island-hydrated", "true");
  expect(click("button span")).toBe(true);
  expect(state.__FARM_PREHYDRATION_CLICK_QUEUE__).toEqual([
    expect.objectContaining({ target: doc.querySelector("f-island button"), kind: "click" }),
  ]);
});

it("keeps clicks for the boot script until it takes them", () => {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = `
    <button id="outside">Native</button>
    <div id="root"><button id="page">Page</button><form><button id="post">Post</button></form></div>
    <f-island src="/counter.js">
      <button id="count"><span>Count</span></button>
      <a href="/next"><span role="button">Link</span></a>
      <form><button id="save">Save</button><button id="add" type="button">Add</button></form>
    </f-island>`;
  const run = (script: string) => {
    const state = {} as { __FARM_EARLY_CLICKS__: () => Element[] };
    new Function("window", "document", script.replace(/^<script>/, "").replace(/<\/script>$/, ""))(
      state,
      doc,
    );
    return () => state.__FARM_EARLY_CLICKS__().map((target) => target.id);
  };
  doc.addEventListener("submit", (event) => event.preventDefault());
  const click = (selector: string, init: MouseEventInit = {}) =>
    doc
      .querySelector(selector)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));

  const take = run(createBootClickHoldScript());
  for (const native of ["#outside", "#page", "a span", "#save"]) expect(click(native)).toBe(true);
  expect(click("#count", { metaKey: true })).toBe(true);
  expect(click("#count span")).toBe(false);
  expect(click("#count")).toBe(false);
  expect(click("#add")).toBe(false);
  expect(take()).toEqual(["count", "count", "add"]);
  // The boot script holds them from here on.
  expect(click("#count")).toBe(true);

  // A page that hydrates as one root holds all of its own.
  const takeRoot = run(createBootClickHoldScript("root"));
  expect(click("#outside")).toBe(true);
  expect(click("#page")).toBe(false);
  expect(click("#post")).toBe(false);
  expect(takeRoot()).toEqual(["page", "post"]);

  // An RSC document hydrates as a whole. Its forms post without the client.
  const takeDocument = run(createDocumentClickHoldScript());
  for (const native of ["a span", "#post", "#save"]) expect(click(native)).toBe(true);
  for (const held of ["#outside", "#page", "#count", "#add"]) expect(click(held)).toBe(false);
  expect(takeDocument()).toEqual(["outside", "page", "count", "add"]);
});

describe("inline pre-hydration hold script", () => {
  beforeAll(() => {
    const script = createPreHydrationClickQueueScript();
    const source = script.replace(/^<script>/, "").replace(/<\/script>$/, "");
    new Function(source)();
  });

  afterAll(() => {
    // The capture listeners cannot be removed; leave them inert for later files.
    holdWindow.__FARM_HYDRATED__ = true;
    delete holdWindow.__FARM_PREHYDRATION_CLICK_QUEUE__;
    document.body.innerHTML = "";
  });

  beforeEach(() => {
    holdWindow.__FARM_HYDRATED__ = false;
    holdWindow.__FARM_PREHYDRATION_CLICK_QUEUE__!.length = 0;
    document.body.innerHTML = '<form id="form"><input name="q" /></form>';
  });

  it("holds a repeated submit of a queued form instead of letting it go native", () => {
    const form = document.getElementById("form") as HTMLFormElement;
    const reachedPage: Event[] = [];
    form.addEventListener("submit", (event) => reachedPage.push(event));

    const first = submit(form);
    const second = submit(form);

    expect(first.defaultPrevented).toBe(true);
    expect(second.defaultPrevented).toBe(true);
    expect(reachedPage).toEqual([]);
    // Replayed once after hydration, not once per attempt.
    expect(holdWindow.__FARM_PREHYDRATION_CLICK_QUEUE__).toEqual([
      expect.objectContaining({ target: form, kind: "submit" }),
    ]);
  });

  it("queues every click on a control, and a repeated click on a submit button once", () => {
    document.body.innerHTML =
      '<button type="button" id="add">Add</button><form><button id="save">Save</button></form>';
    const add = document.getElementById("add")!;
    const save = document.getElementById("save")!;
    for (const target of [add, add, save, save]) {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(holdWindow.__FARM_PREHYDRATION_CLICK_QUEUE__!.map((item) => item.target)).toEqual([
      add,
      add,
      save,
    ]);
  });

  it("lets submits through natively once the document is marked hydrated", () => {
    const form = document.getElementById("form") as HTMLFormElement;
    holdWindow.__FARM_HYDRATED__ = true;

    expect(submit(form).defaultPrevented).toBe(false);
    expect(holdWindow.__FARM_PREHYDRATION_CLICK_QUEUE__).toEqual([]);
  });
});
