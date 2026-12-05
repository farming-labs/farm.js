import React, { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadCompiledAndOriginal, removeCompiledModules } from "./compiled-module-harness";

// React DOM puts a controlled field back from the props it keeps on the element when a field event
// ends. Compiled updates made outside an event patch the field without React rendering it, so those
// props must follow, or an edit the handler refuses brings back an older value.

const roots = new Set<Root>();
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  document.body.replaceChildren();
});
afterAll(removeCompiledModules);

type FieldValues = { text: string; on: boolean; choice: string };
let update: () => void = () => undefined;

// Every handler refuses the edit. Fields reads its values from props, FromState from its state.
const source = `import { useEffect, useState } from "react";
export function Fields({ text, on, choice }) {
  const [edits, setEdits] = useState(0);
  return (
    <form data-edits={edits}>
      <input id="text" value={text} onChange={() => {}} />
      <input id="on" type="checkbox" checked={on} onChange={() => {}} />
      <select id="choice" value={choice} onChange={() => {}}>
        <option value="a">A</option>
        <option value="b">B</option>
      </select>
    </form>
  );
}
export function FromState({ onUpdate }) {
  const [text, setText] = useState("a");
  const [on, setOn] = useState(false);
  const [choice, setChoice] = useState("a");
  useEffect(() => {
    onUpdate(() => { setText("b"); setOn(true); setChoice("b"); });
  }, []);
  return (
    <form>
      <input id="text" value={text} onChange={() => {}} />
      <input id="on" type="checkbox" checked={on} onChange={() => {}} />
      <select id="choice" value={choice} onChange={() => {}}>
        <option value="a">A</option>
        <option value="b">B</option>
      </select>
    </form>
  );
}`;

/** Hands Fields its values as props, from a parent React renders. */
function fromProps(Fields: React.ComponentType<FieldValues>) {
  return function FromProps() {
    const [values, setValues] = useState<FieldValues>({ text: "a", on: false, choice: "a" });
    useEffect(() => {
      update = () => setValues({ text: "b", on: true, choice: "b" });
    }, []);
    return <Fields {...values} />;
  };
}

function fromState(FromState: React.ComponentType<{ onUpdate(next: () => void): void }>) {
  return function Owner() {
    return <FromState onUpdate={(next) => (update = next)} />;
  };
}

async function refusedEdits(Component: React.ComponentType) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.add(root);
  await act(async () => root.render(<Component />));
  // Outside any event, as a timer, a fetch or a store write elsewhere would.
  await act(async () => update());
  const text = host.querySelector<HTMLInputElement>("#text")!;
  const on = host.querySelector<HTMLInputElement>("#on")!;
  const choice = host.querySelector<HTMLSelectElement>("#choice")!;
  const updated = [text.value, on.checked, choice.value];

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(text, "bX");
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => on.click());
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(choice, "a");
    choice.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return { updated, afterRefusedEdits: [text.value, on.checked, choice.value] };
}

describe("a compiled controlled field updated outside an event", () => {
  for (const [name, wrap] of [
    ["Fields", fromProps],
    ["FromState", fromState],
  ] as const) {
    it(`keeps its value when a handler refuses an edit (${name})`, async () => {
      const { compiled, original, names } = await loadCompiledAndOriginal(source);
      expect(names, "the scenario must compile").toContain(name);
      const react = await refusedEdits(wrap(original[name] as never));
      const farm = await refusedEdits(wrap(compiled[name] as never));
      expect(react).toEqual({ updated: ["b", true, "b"], afterRefusedEdits: ["b", true, "b"] });
      expect(farm).toEqual(react);
    });
  }
});
