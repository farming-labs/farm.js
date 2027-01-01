import { act, createElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { useFetcher } from "../fetcher-client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("hydrates the form of a server function and keeps its native action", async () => {
  // On the server, the function is registered: React renders a form that can post to it.
  const registered = Object.assign(async () => "", {
    __farmServerFn: true,
    $$FORM_ACTION: () => ({
      name: "$ACTION_ID_save",
      method: "POST",
      encType: "multipart/form-data",
      data: null,
    }),
  });
  // In the browser, the import is a function that sends the call.
  const reference = vi.fn(async (formData: FormData) => String(formData.get("name")));
  function Save({ save }: { save: (formData: FormData) => Promise<string> }) {
    const { Form, data } = useFetcher(save);
    return createElement(
      Form,
      null,
      createElement("input", { name: "name", defaultValue: "Ada" }),
      createElement("output", null, data),
    );
  }

  const container = document.createElement("div");
  container.innerHTML = renderToString(createElement(Save, { save: registered }));
  document.body.append(container);
  const form = container.querySelector("form")!;
  expect(form.method).toBe("post");
  expect(form.getAttribute("action")).toBe("");

  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    root = hydrateRoot(container, createElement(Save, { save: reference }));
  });
  expect(error).not.toHaveBeenCalled();
  expect(container.querySelector("form")).toBe(form);
  expect(form.method).toBe("post");
  expect(form.enctype).toBe("multipart/form-data");
  expect(form.getAttribute("action")).toBe("");

  await act(async () => {
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  });
  expect(reference).toHaveBeenCalledOnce();
  expect(container.querySelector("output")?.textContent).toBe("Ada");
});
