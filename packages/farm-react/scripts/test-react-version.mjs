import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const reactVersion = process.argv[2];
if (!reactVersion || !/^\d+\.\d+\.\d+/.test(reactVersion)) {
  throw new TypeError("Usage: node scripts/test-react-version.mjs <react-version>");
}

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const temporaryRoot = mkdtempSync(join(tmpdir(), `farm-react-${reactVersion}-`));

const testSource = String.raw`
  import assert from "node:assert/strict";
  import { createRequire } from "node:module";
  import { JSDOM } from "jsdom";

  // Exercise both published entry formats, not workspace source resolution.
  for (const { react } of [await import("@farm.js/react"), createRequire(import.meta.url)("@farm.js/react")]) {
    assert.deepEqual(react().options, { compiler: false });
    assert.equal(react({ compiler: true }).options.compiler.mode, "infer");
    assert.equal(react({ compiler: { mode: "annotation", reactivity: "static" } }).options.compiler.reactivity, "static");
    assert.throws(() => react({ compiler: true, experimental: { compiler: false } }), /compiler.*only/);
    for (const compiler of [null, 0, 1, "", "true", [], () => true]) {
      assert.throws(() => react({ compiler }), /compiler must be a boolean or compiler options object/i);
    }
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (message) => warnings.push(message);
    try {
      assert.deepEqual(react({ experimental: { compiler: true } }).options, react({ compiler: true }).options);
      assert.deepEqual(react({ experimental: { compiler: false } }).options, react().options);
      assert.equal(warnings.length, 1);
    } finally {
      console.warn = originalWarn;
    }
  }

  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: dom.window.navigator,
  });
  globalThis.Element = dom.window.Element;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.HTMLInputElement = dom.window.HTMLInputElement;
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement;
  globalThis.HTMLSelectElement = dom.window.HTMLSelectElement;
  globalThis.HTMLOptionElement = dom.window.HTMLOptionElement;
  globalThis.HTMLButtonElement = dom.window.HTMLButtonElement;
  globalThis.SVGElement = dom.window.SVGElement;
  globalThis.Node = dom.window.Node;
  globalThis.Event = dom.window.Event;
  globalThis.MouseEvent = dom.window.MouseEvent;

  const React = (await import("react")).default;
  const { flushSync } = await import("react-dom");
  const { createRoot, hydrateRoot } = await import("react-dom/client");
  const { renderToString } = await import("react-dom/server");
  const {
    createCompiledComponent,
    createCompiledComponentWithFeatures,
    createCompiledComponentWithoutRefresh,
    createCompilerKeyedArrayAppend,
    createCompilerKeyedArrayBatchInsert,
    createCompilerKeyedArrayFilter,
    createCompilerKeyedArrayMapPipeline,
    createCompilerKeyedArrayMappedStructuralAppend,
    createCompilerKeyedArrayMapReorder,
    createCompilerKeyedArrayPositionUpdate,
    createCompilerKeyedArrayPrepend,
    createCompilerKeyedArrayQueuedMapPipeline,
    createCompilerKeyedArrayReorder,
    createCompilerKeyedArrayMappedRollingWindow,
    createCompilerKeyedArrayRollingWindowMapPipeline,
    createCompilerKeyedArraySort,
    createCompilerKeyedArraySlice,
    createCompilerKeyedArrayStructuralAppend,
    createCompilerKeyedArrayStructuralAppendMapPipeline,
    createCompilerKeyedArrayStructuralPrepend,
    createCompilerKeyedArrayWindowReplace,
    createCompilerKeyedMapUpdate,
    finalizeCompilerKeyedArrayMappedStructuralUpdate,
    keyedRowsMappedRollingWindowHintedRuntimeFeature,
    keyedRowsAppendOnlyRuntimeFeature,
    keyedRowsFilterHintedRuntimeFeature,
    keyedRowsFilterOnlyRuntimeFeature,
    keyedRowsPrependOnlyRuntimeFeature,
    keyedRowsPlainReorderHintedRuntimeFeature,
    keyedRowsPlainMapReorderHintedRuntimeFeature,
    keyedRowsPlainPositionHintedRuntimeFeature,
    keyedRowsHintedRuntimeFeature,
    keyedRowsStructuralAppendMapHintedRuntimeFeature,
    keyedRowsIdentityRuntimeFeature,
    keyedRowsIdentityFilterHintedRuntimeFeature,
    keyedRowsIdentityFilterOnlyRuntimeFeature,
    keyedRowsMembershipRuntimeFeature,
    keyedRowsMapLookupRuntimeFeature,
  } = await import(
    "@farm.js/react/compiler-runtime"
  );
  const { List } = await import("@farm.js/react/list");

  // Root text mutations must hand React back the exact committed HostText nodes.
  for (const createComponent of [createCompiledComponentWithFeatures, createCompiledComponentWithoutRefresh,
    createRequire(import.meta.url)("@farm.js/react/compiler-runtime").createCompiledComponentWithoutRefresh]) {
  for (const reactivity of ["static", "hybrid"]) {
    for (const hydrate of [false, true]) {
      const RootText = createComponent({
        displayName: "CompatibilityRootText", reactivity,
        initialize: () => ["before"],
        readProps: (props) => [props.next],
        render(_props, state) {
          return React.createElement("main", null,
            React.createElement("button", { onClick: () => state[0].set(state[1].get()) }, "Update"),
            React.createElement("p", null, state[0].get()),
            React.createElement("p", null, "prefix ", state[0].get(), " suffix"),
            React.createElement("input", { defaultValue: "draft" }),
          );
        },
        bindings: [
          { kind: "text", path: [1], dependencies: [0], read: (_props, state) => [state[0].get()] },
          { kind: "text", path: [2], dependencies: [0], read: (_props, state) => ["prefix ", state[0].get(), " suffix"] },
        ],
      }, []);
      const container = document.createElement("div");
      document.body.append(container);
      const tree = (next) => React.createElement(React.StrictMode, null, React.createElement(RootText, { next }));
      if (hydrate) container.innerHTML = renderToString(tree("after"));
      let root;
      const errors = [];
      flushSync(() => {
        root = hydrate ? hydrateRoot(container, tree("after"), { onRecoverableError: (error) => errors.push(error) }) : createRoot(container);
        if (!hydrate) root.render(tree("after"));
      });
      const input = container.querySelector("input");
      input.value = "edited draft"; input.focus(); input.setSelectionRange(2, 5);
      try {
        for (const [next, expected] of [["after", "after"], [null, ""], [[], ""], [["one"], "one"], [false, ""], [0, "0"], ["", ""], [["one", ["two", null, 3]], "onetwo3"], ["before", "before"]]) {
          flushSync(() => root.render(tree(next)));
          container.querySelector("button").click();
          await Promise.resolve(); await Promise.resolve();
          assert.equal(container.querySelectorAll("p")[0].textContent, expected);
          assert.equal(container.querySelectorAll("p")[1].textContent, "prefix " + expected + " suffix");
          assert.equal(container.querySelector("input"), input);
          assert.equal(document.activeElement, input);
          assert.equal(input.value, "edited draft");
          assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 5]);
        }
        assert.deepEqual(errors, []);
      } finally {
        flushSync(() => root.unmount());
        container.remove();
      }
    }
  }
  }

  // Reappearance replays mount lifecycles, not ordinary prop-update lifecycles.
  // Activity is a React 19 API; Suspense covers the contract on both versions.
  for (const reactivity of ["static", "hybrid"]) {
    for (const boundary of ["Suspense", ...(React.Activity ? ["Activity"] : [])]) {
      for (const hydrate of [false, true]) {
        let gate;
        const view = (value, clear, read, later) => React.createElement("main", null,
          React.createElement("button", { onClick: clear }, "Clear"),
          React.createElement("button", { onClick: read }, "Read prop"),
          React.createElement("button", { onClick: later }, "Async"),
          React.createElement("p", null, value),
          React.createElement("p", null, "prefix ", value, " suffix"),
          React.createElement("input", { defaultValue: "draft" }),
        );
        function Ordinary({ next }) {
          const [value, setValue] = React.useState("before");
          return view(value, () => setValue([]), () => setValue(next), () => gate.then(() => setValue(next)));
        }
        const hmrId = "compatibility-reappearance-" + reactivity + boundary + hydrate;
        const Compiled = createCompiledComponentWithFeatures({
          displayName: "CompatibilityReappearance", hmrId, reactivity,
          initialize: () => ["before"], readProps: (props) => [props.next],
          render(_props, state) {
            return view(state[0].get(), () => state[0].set([]), () => state[0].set(state[1].get()),
              () => gate.then(() => state[0].set(state[1].get())));
          },
          bindings: [
            { kind: "text", path: [3], dependencies: [0], read: (_props, state) => [state[0].get()] },
            { kind: "text", path: [4], dependencies: [0], read: (_props, state) => ["prefix ", state[0].get(), " suffix"] },
          ],
        }, []);
        for (const Component of [Ordinary, Compiled]) {
          let releaseBoundary;
          const suspended = new Promise((resolve) => { releaseBoundary = resolve; });
          function Guard({ hidden }) { if (hidden) throw suspended; return null; }
          const tree = (hidden, next) => React.createElement(React.StrictMode, null,
            boundary === "Activity"
              ? React.createElement(React.Activity, { mode: hidden ? "hidden" : "visible" }, React.createElement(Component, { next }))
              : React.createElement(React.Suspense, { fallback: React.createElement("aside", null, "Loading") },
                React.createElement(Component, { next }), React.createElement(Guard, { hidden })),
          );
          const container = document.createElement("div");
          document.body.append(container);
          if (hydrate) container.innerHTML = renderToString(tree(false, "after"));
          const errors = [];
          let root, release;
          flushSync(() => {
            root = hydrate ? hydrateRoot(container, tree(false, "after"), { onRecoverableError: (error) => errors.push(error) }) : createRoot(container);
            if (!hydrate) root.render(tree(false, "after"));
          });
          const render = (hidden, next) => flushSync(() => root.render(tree(hidden, next)));
          const click = async (index) => {
            flushSync(() => container.querySelectorAll("button")[index].click());
            await Promise.resolve(); await Promise.resolve();
          };
          const input = container.querySelector("input");
          const paragraphs = [...container.querySelectorAll("p")];
          input.value = "edited draft"; input.setSelectionRange(2, 5);
          try {
            await click(0);
            render(true, "after");
            render(true, "resumed");
            render(false, "resumed");
            assert.equal(paragraphs[0].textContent, "");
            await click(1);
            assert.equal(paragraphs[0].textContent, "resumed");
            render(false, "queued");
            gate = new Promise((resolve) => { release = resolve; });
            await click(2);
            render(true, "queued");
            // A promise update can use a concurrent lane on React 18. Drain
            // React's scheduler, not just the promise microtasks, for both
            // the ordinary React control and the compiled component.
            const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
            globalThis.IS_REACT_ACT_ENVIRONMENT = true;
            try {
              await React.act(async () => { release(); await gate; });
              await React.act(async () => render(false, "queued"));
            } finally {
              globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
            }
            assert.equal(paragraphs[0].textContent, "queued", "async resume: " + reactivity + "/" + boundary + "/hydrate=" + hydrate + "/" + (Component === Ordinary ? "ordinary" : "compiled"));
            assert.equal(paragraphs[1].textContent, "prefix queued suffix");
            assert.equal(container.querySelector("input"), input);
            assert.deepEqual([...container.querySelectorAll("p")], paragraphs);
            assert.equal(input.value, "edited draft");
            assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 5]);
            assert.deepEqual(errors, []);
          } finally {
            flushSync(() => root.unmount());
            release?.(); releaseBoundary(); container.remove();
          }
          assert.equal(globalThis[Symbol.for("@farm.js/react/compiler-hmr-registry")].get(hmrId).refreshListeners.size, 0);
        }
      }
    }
  }

  // Compiler mutations leave React's previous child fibers stale until the
  // keyed container is safely re-adopted at a props/Fast Refresh handoff.
  for (const reactivity of ["static", "hybrid"]) {
    for (const hydrate of [false, true]) {
      for (const handoff of ["props", "refresh"]) {
        const hmrId = "ownership-" + reactivity + hydrate + handoff;
        let setRows;
        const calls = [];
        const definition = (delegated) => ({
          displayName: "CompatibilityOwnershipRows", hmrId, stateSignature: "1", reactivity,
          initialize: () => [["a", "b", "c"]],
          render(props, state, blocks) {
            const items = () => state[0].get();
            setRows = (next) => state[0].set(next);
            return React.createElement("section", null, React.createElement(blocks.KeyedRows, {
              id: 0, items, rowKey: (item) => item,
              delegateEvents: props.delegated ?? delegated,
              events: [{ name: "onClick", path: [1], invoke: (item, index, event) => calls.push(item + ":" + index + ":" + event.currentTarget.tagName) }],
              bindings: [{ kind: "text", path: [1], read: (item) => [item] }],
              create: (item) => ({ kind: "element", tag: "li", attributes: [], styles: [], children: [
                { kind: "element", tag: "input", attributes: [{ name: "value", value: "draft" }], styles: [], children: [] },
                { kind: "element", tag: "button", attributes: [], styles: [], children: [item] },
              ] }),
              render: (event) => React.createElement("ul", null, items().map((item, index) =>
                React.createElement("li", { key: item },
                  React.createElement("input", { defaultValue: "draft" }),
                  React.createElement("button", { onClick: event(item, index, 0) }, item),
                ),
              )),
            }));
          },
          bindings: [{ kind: "block", id: 0, dependencies: [0] }],
        });
        const Table = createCompiledComponent(definition(true));
        const container = document.createElement("div");
        document.body.append(container);
        const element = (delegated) => React.createElement(React.StrictMode, null, React.createElement(Table, { delegated }));
        let root;
        if (hydrate) {
          container.innerHTML = renderToString(element());
          flushSync(() => { root = hydrateRoot(container, element()); });
        } else {
          root = createRoot(container);
          flushSync(() => root.render(element()));
        }
        const original = container.querySelector("ul");
        setRows(["b", "c"]);
        await Promise.resolve(); await Promise.resolve();
        assert.equal(container.querySelector("ul"), original);
        if (handoff === "props") flushSync(() => root.render(element(false)));
        else flushSync(() => assert.equal(createCompiledComponent(definition(false)), Table));
        assert.notEqual(container.querySelector("ul"), original);
        assert.deepEqual([...container.querySelectorAll("button")].map((button) => button.textContent), ["b", "c"]);
        const adopted = container.querySelector("ul");
        const input = container.querySelector("input");
        input.value = "user draft"; input.focus(); input.setSelectionRange(2, 6);
        setRows(["b"]);
        await Promise.resolve(); await Promise.resolve();
        assert.equal(container.querySelector("ul"), adopted);
        assert.equal(container.querySelector("input"), input);
        assert.equal(input.value, "user draft");
        assert.equal(document.activeElement, input);
        assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 6]);
        container.querySelector("button").click();
        assert.equal(calls.at(-1), "b:0:BUTTON");
        if (handoff === "props") flushSync(() => root.render(element(true)));
        else flushSync(() => createCompiledComponent(definition(true)));
        assert.equal(container.querySelector("ul"), adopted);
        flushSync(() => root.unmount());
        container.remove();
      }
    }
  }

  // Exercise the compiler-selected single-kind paths from the packed package
  // under both supported React majors, including Strict Mode's mount replay.
  for (const [feature, kind] of [
    [keyedRowsIdentityRuntimeFeature, "identityTarget"],
    [keyedRowsIdentityFilterHintedRuntimeFeature, "identityTarget"],
    [keyedRowsIdentityFilterOnlyRuntimeFeature, "identityTarget"],
    [keyedRowsMembershipRuntimeFeature, "membershipTarget"],
    [keyedRowsMapLookupRuntimeFeature, "mapLookupTarget"],
  ]) {
    const targetFor = (key) => kind === "identityTarget" ? key : kind === "membershipTarget" ? new Set([key]) : new Map([[key, "yes"]]);
    const isSelected = (value, key) => kind === "identityTarget" ? value === key : kind === "membershipTarget" ? value.has(key) : value.get(key) === "yes";
    let select;
    let remove;
    const TargetRows = createCompiledComponentWithFeatures({
      displayName: "CompatibilitySingleTargetRows",
      initialize: () => [["a", "b"], targetFor("a")],
      render(_props, state, blocks) {
        const items = () => state[0].get();
        const target = () => state[1].get();
        const selected = (item) => isSelected(target(), item) ? "yes" : "no";
        select = (key) => state[1].set(targetFor(key));
        remove = (key) => state[0].set((previous) => createCompilerKeyedArrayFilter(previous, previous.filter, (item) => item !== key));
        return React.createElement("section", null, React.createElement(blocks.KeyedRows, {
          id: 0, items, rowKey: (item) => item, structureDependencies: [0],
          collectionDependency: 0, dependencies: [0, 1], filterIndexIndependent: true,
          bindings: [{ kind: "attribute", name: "data-selected", path: [], dependencies: [1], [kind]: { dependency: 1, read: target }, read: selected }],
          create: (item) => ({ kind: "element", tag: "li", attributes: [{ name: "data-selected", value: selected(item) }], styles: [], children: [item] }),
          render: () => React.createElement("ul", null, items().map((item) => React.createElement("li", { key: item, "data-selected": selected(item) }, item))),
        }));
      },
      bindings: [{ kind: "block", id: 0, dependencies: [0, 1] }],
    }, [feature]);
    const targetContainer = document.createElement("div");
    document.body.append(targetContainer);
    const targetRoot = createRoot(targetContainer);
    flushSync(() => targetRoot.render(React.createElement(React.StrictMode, null, React.createElement(TargetRows))));
    const originalRows = [...targetContainer.querySelectorAll("li")];
    select("b");
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual([...targetContainer.querySelectorAll("li")], originalRows);
    assert.deepEqual(originalRows.map((row) => row.getAttribute("data-selected")), ["no", "yes"]);
    remove("a");
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual([...targetContainer.querySelectorAll("li")], [originalRows[1]]);
    select("a");
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(originalRows[1].getAttribute("data-selected"), "no");
    select("b");
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(originalRows[1].getAttribute("data-selected"), "yes");
    flushSync(() => targetRoot.unmount());
  }

  // React 19 replaces javascript: URLs in host URL props with a throwing URL;
  // React 18 writes them and warns. Compiled updates, both single-value
  // bindings and keyed rows added after mount, must write what React writes.
  {
    const originalError = console.error;
    console.error = () => {};
    try {
      const reactWrites = (tag, name, value) => {
        const container = document.createElement("div");
        const root = createRoot(container);
        flushSync(() => root.render(React.createElement(tag, { [name]: "https://ok.example/" })));
        flushSync(() => root.render(React.createElement(tag, { [name]: value })));
        const written = container.firstChild.getAttribute(name === "formAction" ? "formaction" : name);
        flushSync(() => root.unmount());
        return written;
      };
      for (const payload of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\tscript:alert(1)"]) {
        let setUrl;
        let addRow;
        const UrlBindings = createCompiledComponent({
          displayName: "CompatibilityUrlBindings",
          initialize: () => ["https://ok.example/", [{ id: "a", url: "https://ok.example/" }]],
          render(_props, state, blocks) {
            setUrl = (next) => state[0].set(next);
            addRow = (row) => state[1].set((rows) => [...rows, row]);
            const rows = () => state[1].get();
            return React.createElement("main", null,
              React.createElement("a", { href: state[0].get() }, "single"),
              React.createElement("form", { action: state[0].get() },
                React.createElement("button", { formAction: state[0].get() }, "send")),
              React.createElement(blocks.KeyedRows, {
                id: 0, items: rows, rowKey: (row) => row.id,
                bindings: [{ kind: "attribute", name: "href", path: [0], read: (row) => row.url }],
                create: (row) => ({ kind: "element", tag: "li", attributes: [], styles: [], children: [
                  { kind: "element", tag: "a", attributes: [{ name: "href", value: row.url }], styles: [], children: [row.id] },
                ] }),
                render: () => React.createElement("ul", null, rows().map((row) =>
                  React.createElement("li", { key: row.id }, React.createElement("a", { href: row.url }, row.id)))),
              }),
            );
          },
          bindings: [
            { kind: "attribute", path: [0], dependencies: [0], name: "href", read: (_props, state) => state[0].get() },
            { kind: "attribute", path: [1], dependencies: [0], name: "action", read: (_props, state) => state[0].get() },
            { kind: "attribute", path: [1, 0], dependencies: [0], name: "formAction", read: (_props, state) => state[0].get() },
            { kind: "block", id: 0, dependencies: [1] },
          ],
        });
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        flushSync(() => root.render(React.createElement(React.StrictMode, null, React.createElement(UrlBindings))));
        const single = container.querySelector("a");
        setUrl(payload);
        addRow({ id: "b", url: payload });
        await Promise.resolve(); await Promise.resolve();
        assert.equal(container.querySelector("a"), single);
        assert.equal(single.getAttribute("href"), reactWrites("a", "href", payload), "single href " + JSON.stringify(payload));
        assert.equal(container.querySelector("form").getAttribute("action"), reactWrites("form", "action", payload));
        assert.equal(container.querySelector("button").getAttribute("formaction"), reactWrites("button", "formAction", payload));
        const rowLinks = [...container.querySelectorAll("li a")];
        assert.equal(rowLinks.length, 2);
        assert.equal(rowLinks[1].getAttribute("href"), reactWrites("a", "href", payload), "added row href " + JSON.stringify(payload));
        if (Number.parseInt(React.version, 10) > 18) assert.match(single.getAttribute("href"), /^javascript:throw new Error\('React has blocked/);
        flushSync(() => root.unmount());
        container.remove();
      }
    } finally {
      console.error = originalError;
    }
  }

  // Controlled input updates must advance the native reset baseline. Before
  // React 19.3, focused number inputs synchronize on React's blur path instead.
  const [reactMajor, reactMinor] = React.version.split(".").map((part) => Number.parseInt(part, 10));
  const defersFocusedNumberDefault = reactMajor < 19 || (reactMajor === 19 && reactMinor < 3);
  for (const reactivity of ["hybrid", "static"]) {
    for (const hydrate of [false, true]) {
      for (const type of ["text", "number"]) {
        const initial = type === "number" ? "1" : "before";
        const next = type === "number" ? "2" : "after";
        let setValue;
        const InputReset = createCompiledComponent({
          displayName: "CompatibilityInputReset", reactivity,
          initialize: () => [initial],
          render(_props, state) {
            setValue = (value) => state[0].set(value);
            return React.createElement("form", null,
              React.createElement("input", { type, value: state[0].get(), readOnly: true }));
          },
          bindings: [{ kind: "attribute", name: "value", path: [0], dependencies: [0],
            read: (_props, state) => state[0].get() }],
        });
        const container = document.createElement("div");
        document.body.append(container);
        const tree = React.createElement(React.StrictMode, null, React.createElement(InputReset));
        if (hydrate) container.innerHTML = renderToString(tree);
        let root;
        flushSync(() => {
          root = hydrate ? hydrateRoot(container, tree) : createRoot(container);
          if (!hydrate) root.render(tree);
        });
        await Promise.resolve(); await Promise.resolve();
        const input = container.querySelector("input");
        if (type === "number") input.focus();
        setValue(next);
        await Promise.resolve(); await Promise.resolve();
        assert.equal(input.value, next);
        if (type === "number") {
          assert.equal(input.defaultValue, defersFocusedNumberDefault ? initial : next);
          input.blur();
        }
        assert.equal(input.defaultValue, next);
        container.querySelector("form").reset();
        assert.equal(input.value, next);
        setValue("");
        await Promise.resolve(); await Promise.resolve();
        container.querySelector("form").reset();
        assert.equal(input.value, "");
        assert.equal(input.defaultValue, "");
        assert.equal(container.querySelector("input"), input);
        flushSync(() => root.unmount());
        container.remove();
      }
    }
  }

  const Counter = createCompiledComponentWithFeatures({
    displayName: "CompatibilityCounter",
    reactivity: "hybrid",
    initialize: () => [0],
    render(_props, state) {
      return React.createElement(
        "button",
        { onClick: () => state[0].set((value) => Number(value) + 1) },
        "Count: ",
        Number(state[0].get()),
      );
    },
    bindings: [
      {
        kind: "text",
        tracking: "dynamic",
        path: [],
        dependencies: [0],
        read: (_props, state) => ["Count: ", state[0].get()],
      },
    ],
  }, []);

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(React.createElement(Counter)));
  container.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(container.textContent, "Count: 1");
  flushSync(() => root.unmount());

  // Ref callbacks, not StrictMode's simulated unmount, own DOM reference cleanup.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const reactivity of ["static", "hybrid"]) {
    for (const lifecycle of ["mount", "hydrate"]) {
      for (const targeting of ["path", "ref"]) {
        const context = reactivity + "/" + lifecycle + "/" + targeting;
        let updateCompiled;
        let updateControl;
        let executions = 0;
        let reads = 0;
        const readText = (state) => String(state[1].get()) + ": " + state[0].get();
        const read = (get) => (_props, state) => {
          reads += 1;
          return get(state);
        };
        const DirectBindings = createCompiledComponentWithFeatures({
          displayName: "CompatibilityStrictDirectBindings",
          reactivity,
          initialize: () => [0],
          readProps: (props) => [props.label],
          render(_props, state, blocks) {
            executions += 1;
            updateCompiled = (value) => state[0].set(value);
            const target = (id) => targeting === "ref" ? blocks.target(id) : undefined;
            return React.createElement("section", { "data-count": state[0].get() },
              React.createElement("span", { ref: target(0) }, readText(state)),
              React.createElement("div", { ref: target(1), style: { width: Number(state[0].get()) + 8 } }),
              React.createElement("input", { ref: target(2), value: readText(state), onChange: () => {} }),
            );
          },
          bindings: [
            { kind: "attribute", name: "data-count", path: [], dependencies: [0],
              tracking: "dynamic", read: read((state) => state[0].get()) },
            { kind: "text", path: [0], target: targeting === "ref" ? 0 : undefined,
              dependencies: [0, 1], tracking: "dynamic", read: read(readText) },
            { kind: "style", name: "width", path: [1], target: targeting === "ref" ? 1 : undefined,
              dependencies: [0], tracking: "dynamic", read: read((state) => Number(state[0].get()) + 8) },
            { kind: "attribute", name: "value", path: [2], target: targeting === "ref" ? 2 : undefined,
              dependencies: [0, 1], tracking: "dynamic", read: read(readText) },
          ],
        }, []);
        function Control({ label }) {
          const [count, setCount] = React.useState(0);
          updateControl = setCount;
          return React.createElement("section", { "data-count": count },
            React.createElement("span", null, label + ": " + count),
            React.createElement("div", { style: { width: count + 8 } }),
            React.createElement("input", { value: label + ": " + count, onChange: () => {} }),
          );
        }
        const target = document.createElement("div");
        const controlTarget = document.createElement("div");
        document.body.append(target, controlTarget);
        const tree = (Component, label, key = "first") => React.createElement(
          React.StrictMode, null, React.createElement(Component, { label, key }),
        );
        if (lifecycle === "hydrate") target.innerHTML = renderToString(tree(DirectBindings, "Before"));
        const serverElements = [...target.querySelectorAll("*")];
        const errors = [];
        let compiledRoot;
        const controlRoot = createRoot(controlTarget);
        try {
          await React.act(async () => {
            compiledRoot = lifecycle === "hydrate"
              ? hydrateRoot(target, tree(DirectBindings, "Before"), { onRecoverableError: (error) => errors.push(error) })
              : createRoot(target);
            if (lifecycle === "mount") compiledRoot.render(tree(DirectBindings, "Before"));
            controlRoot.render(tree(Control, "Before"));
          });
          const elements = [...target.querySelectorAll("*")];
          if (lifecycle === "hydrate") elements.forEach((element, index) => assert.equal(element, serverElements[index], context));
          const input = target.querySelector("input");
          input.focus();
          input.setSelectionRange(1, 3, "backward");
          const initialExecutions = executions;
          const assertParity = () => {
            const snapshot = (container) => ({
              count: container.querySelector("section").getAttribute("data-count"),
              text: container.querySelector("span").textContent,
              width: container.querySelector("section > div").style.width,
            });
            assert.deepEqual(snapshot(target), snapshot(controlTarget), context);
            assert.equal(input.value, controlTarget.querySelector("input").value, context);
            [...target.querySelectorAll("*")].forEach((element, index) => assert.equal(element, elements[index], context));
            assert.equal(document.activeElement, input, context);
            assert.equal(input.selectionStart, 1, context);
            assert.equal(input.selectionEnd, 3, context);
            assert.equal(input.selectionDirection, "backward", context);
            assert.equal(executions, initialExecutions, context);
          };
          // Update before a parent render could hide missing refs, then mix parent/local work.
          for (const count of [1, 2, 3]) {
            const beforeReads = reads;
            await React.act(async () => {
              if (count === 2) {
                flushSync(() => {
                  compiledRoot.render(tree(DirectBindings, "After"));
                  controlRoot.render(tree(Control, "After"));
                });
              }
              updateCompiled(count);
              updateControl(count);
              if (count === 3) {
                compiledRoot.render(tree(DirectBindings, "Together"));
                controlRoot.render(tree(Control, "Together"));
              }
            });
            assertParity();
            assert.ok(reads >= beforeReads + 4, context);
          }
          const beforeNoop = reads;
          await React.act(async () => { updateCompiled(3); updateControl(3); });
          assertParity();
          assert.equal(reads, beforeNoop, context);
          // The updates above patched the field outside an event. Its onChange refuses an edit, and
          // React DOM puts back the value they gave it, not the one React last rendered.
          const setFieldValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          for (const field of [input, controlTarget.querySelector("input")]) {
            await React.act(async () => {
              setFieldValue.call(field, "edited");
              field.dispatchEvent(new Event("input", { bubbles: true }));
            });
          }
          assert.equal(input.value, "Together: 3", context);
          assert.equal(input.value, controlTarget.querySelector("input").value, context);
          assert.equal(executions, initialExecutions, context);
          const staleUpdate = updateCompiled;
          const beforeUnmount = { reads, executions };
          await React.act(async () => {
            updateCompiled(99);
            flushSync(() => compiledRoot.render(null));
          });
          const detachedHTML = elements[0].outerHTML;
          await React.act(async () => staleUpdate(100));
          assert.deepEqual({ reads, executions }, beforeUnmount, context);
          assert.equal(elements[0].outerHTML, detachedHTML, context);
          assert.equal(target.childElementCount, 0, context);
          elements.forEach((element) => assert.equal(element.isConnected, false, context));
          // A fresh owner must not inherit the disposed owner's pending work or refs.
          await React.act(async () => compiledRoot.render(tree(DirectBindings, "Fresh", "second")));
          await React.act(async () => { staleUpdate(101); updateCompiled(4); });
          assert.equal(target.querySelector("span").textContent, "Fresh: 4", context);
          assert.notEqual(target.querySelector("input"), input, context);
          assert.equal(elements[0].outerHTML, detachedHTML, context);
          assert.deepEqual(errors, [], context);
        } finally {
          await React.act(async () => { compiledRoot?.unmount(); controlRoot.unmount(); });
          target.remove();
          controlTarget.remove();
        }
      }
    }
  }
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  // Conditional roots are excluded from direct-binding paths, even during React 18 replay.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const conditionalRootFailures = [];
  for (const reactivity of ["static", "hybrid"]) {
    for (const lifecycle of ["mount", "hydrate"]) {
      for (const targeting of ["path", "ref"]) {
        const context = reactivity + "/" + lifecycle + "/" + targeting;
        let update, updateControl, owner;
        let executions = 0;
        const outer = (kind) => kind === "strong" || kind === "em"
          ? React.createElement(kind, { "data-branch": "outer" }, "Outer") : kind;
        const inner = (visible) => visible ? React.createElement("b", { "data-branch": "inner" }, "Inner") : null;
        const text = (label, count) => label + ": " + count;
        const Panel = createCompiledComponent({
          displayName: "CompatibilityConditionalRootReplay",
          reactivity,
          initialize: () => ["strong", true, 0],
          readProps: (props) => [props.label],
          render(_props, cells, blocks) {
            executions += 1;
            update = (index, value) => cells[index].set(value);
            const target = (id) => targeting === "ref" ? blocks.target(id) : undefined;
            return React.createElement("main", null,
              React.createElement(blocks.Conditional, { id: 0, render: () => outer(cells[0].get()) }),
              React.createElement("output", { "data-output": "outer", ref: target(0) }, text(cells[3].get(), cells[2].get())),
              React.createElement("section", null,
                React.createElement(blocks.Conditional, { id: 1, render: () => inner(cells[1].get()) }),
                React.createElement("output", { "data-output": "inner", ref: target(1) }, text(cells[3].get(), cells[2].get())),
              ),
              React.createElement("input", { ref: target(2), value: text(cells[3].get(), cells[2].get()), onChange: () => {} }),
            );
          },
          bindings: [
            { kind: "block", id: 0, dependencies: [0] },
            { kind: "block", id: 1, dependencies: [1] },
            ...[[0], [1, 0]].map((path, target) => ({
              kind: "text", path, target: targeting === "ref" ? target : undefined,
              dependencies: [2, 3], tracking: "dynamic", read: (_props, cells) => text(cells[3].get(), cells[2].get()),
            })),
            { kind: "attribute", name: "value", path: [2], target: targeting === "ref" ? 2 : undefined,
              dependencies: [2, 3], tracking: "dynamic", read: (_props, cells) => text(cells[3].get(), cells[2].get()) },
          ],
        });
        function Control({ label }) {
          const [model, setModel] = React.useState(["strong", true, 0]);
          updateControl = (index, value) => setModel((previous) => previous.map((entry, slot) => slot === index ? value : entry));
          return React.createElement("main", null,
            outer(model[0]),
            React.createElement("output", { "data-output": "outer" }, text(label, model[2])),
            React.createElement("section", null, inner(model[1]), React.createElement("output", { "data-output": "inner" }, text(label, model[2]))),
            React.createElement("input", { value: text(label, model[2]), onChange: () => {} }),
          );
        }
        const tree = (Component, label, key = "first") => React.createElement(React.StrictMode, null,
          React.createElement(Component, { label, key, ...(Component === Panel ? { ref: (instance) => { if (instance) owner = instance; } } : {}) }),
        );
        const target = document.createElement("div");
        const controlTarget = document.createElement("div");
        document.body.append(target, controlTarget);
        if (lifecycle === "hydrate") target.innerHTML = renderToString(tree(Panel, "Before"));
        const serverElements = [...target.querySelectorAll("*")];
        const recoverableErrors = [];
        let root;
        const controlRoot = createRoot(controlTarget);
        try {
          await React.act(async () => {
            root = lifecycle === "hydrate" ? hydrateRoot(target, tree(Panel, "Before"), { onRecoverableError: (error) => recoverableErrors.push(error) }) : createRoot(target);
            if (lifecycle === "mount") root.render(tree(Panel, "Before"));
            controlRoot.render(tree(Control, "Before"));
          });
          if (lifecycle === "hydrate") [...target.querySelectorAll("*")].forEach((element, index) => assert.ok(element === serverElements[index], context + "/server identity"));
          const outputs = [...target.querySelectorAll("output")];
          const input = target.querySelector("input");
          const initialExecutions = executions;
          input.focus();
          input.setSelectionRange(1, 3, "backward");
          const parity = () => {
            // React updates a controlled input's defaultValue attribute; the compiler only updates its live value.
            const snapshot = (container) => [...container.querySelectorAll("main, output, section, [data-branch]")].map((element) => [element.tagName, element.getAttribute("data-branch"), element.textContent]);
            assert.deepEqual(snapshot(target), snapshot(controlTarget), context);
            assert.equal(input.value, controlTarget.querySelector("input").value, context);
            [...target.querySelectorAll("output")].forEach((element, index) => assert.ok(element === outputs[index], context + "/output identity"));
            assert.ok(target.querySelector("input") === input, context + "/input identity");
            assert.ok(document.activeElement === input, context + "/focus");
            assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [1, 3, "backward"], context);
            assert.equal(executions, initialExecutions, context);
          };
          // No block refresh or parent render can repair a lost registration before this update.
          await React.act(async () => { update(2, 1); updateControl(2, 1); });
          parity();
          let count = 1;
          for (const kind of [null, "em", 0, false, "text", "strong"]) {
            count += 1;
            const visible = count % 2 === 0;
            await React.act(async () => {
              update(0, kind); updateControl(0, kind);
              update(1, visible); updateControl(1, visible);
              update(2, count); updateControl(2, count);
            });
            parity();
            assert.equal(owner.blockRoots.size, Number(kind === "strong" || kind === "em") + Number(visible), context);
            assert.equal(owner.blockRootElements.size, owner.blockRoots.size, context);
          }
          await React.act(async () => {
            update(2, 8); updateControl(2, 8);
            root.render(tree(Panel, "After")); controlRoot.render(tree(Control, "After"));
          });
          parity();
          const disposed = owner;
          const staleUpdate = update;
          await React.act(async () => { update(2, 99); flushSync(() => root.render(null)); });
          assert.equal(disposed.blockRoots.size, 0, context);
          assert.equal(disposed.blockRootElements.size, 0, context);
          assert.equal(disposed.blockRefreshListeners.size, 0, context);
          const detachedText = outputs.map((element) => element.textContent);
          await React.act(async () => staleUpdate(2, 100));
          assert.deepEqual(outputs.map((element) => element.textContent), detachedText, context);
          assert.equal(input.isConnected, false, context);
          await React.act(async () => root.render(tree(Panel, "Fresh", "second")));
          await React.act(async () => { staleUpdate(2, 101); update(2, 4); });
          assert.equal(target.querySelector("output").textContent, "Fresh: 4", context);
          assert.equal(target.querySelector("[data-branch='outer']").textContent, "Outer", context);
          assert.deepEqual(outputs.map((element) => element.textContent), detachedText, context);
          assert.deepEqual(recoverableErrors, [], context);
        } catch (error) {
          conditionalRootFailures.push({ context, message: error.message });
        } finally {
          await React.act(async () => { root?.unmount(); controlRoot.unmount(); });
          target.remove(); controlTarget.remove();
        }
      }
    }
  }
  assert.deepEqual(conditionalRootFailures, []);
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  // StrictMode must restore descendant subscriptions when structural adoption fell back to React.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const fallbackReplayFailures = [];
  for (const { kind, descendants } of ["HostConditional", "ConditionalRanges"].flatMap((kind) =>
    [true, false].map((descendants) => ({ kind, descendants })))) {
    for (const reactivity of ["static", "hybrid"]) {
      for (const lifecycle of ["mount", "hydrate"]) {
        const context = kind + "/" + reactivity + "/" + lifecycle + (descendants ? "/nested" : "/leaf");
        let update, updateControl, owner, block;
        let owners = 0, renders = 0;
        const host = (tag, children = []) => ({ kind: "element", tag, attributes: [], styles: [], children });
        function LocalCounter() {
          const [count, setCount] = React.useState(0);
          return React.createElement("button", { onClick: () => setCount((previous) => previous + 1) }, "Local: " + count);
        }
        const view = (visible, count) => React.createElement("section", null,
          React.createElement("aside", null,
            descendants ? React.createElement("span", null, "Extra") : null,
            React.createElement(LocalCounter),
            React.createElement("input", { defaultValue: "draft", "aria-label": "Text" }),
            React.createElement("textarea", { defaultValue: "draft", "aria-label": "Note" }),
            React.createElement("select", { defaultValue: "a", "aria-label": "Choice" },
              React.createElement("option", { value: "a" }, "A"), React.createElement("option", { value: "b" }, "B")),
          ),
          visible ? React.createElement("article", null, count >= 0 ? React.createElement("em", null, count) : null) : null,
        );
        const Panel = createCompiledComponent({
          displayName: "CompatibilityFallbackReplay",
          reactivity,
          initialize: () => [true, 0],
          render(_props, cells, blocks) {
            owners += 1;
            update = (index, value) => cells[index].set(value);
            const readNestedId = () => cells[1].get() < 0 ? 2 : 1;
            const nested = { create: () => host("em", [cells[1].get()]), bindings: [] };
            const branch = { create: () => ({
              ...host("article", cells[1].get() >= 0 ? [nested.create()] : []),
              block: descendants ? { kind: "conditional-ranges", id: readNestedId(), trailing: 0,
                ranges: [{ before: 0, test: () => cells[1].get() >= 0, truthy: nested }],
              } : undefined,
            }), bindings: [] };
            const condition = { before: 0, test: () => cells[0].get(), truthy: branch };
            return React.createElement("main", null, React.createElement(blocks[kind], {
              id: 0,
              ref: (instance) => { if (instance) block = instance; },
              // The undeclared aside forces complete fallback without a React hydration mismatch.
              render: () => { renders += 1; return view(cells[0].get(), cells[1].get()); },
              ...(kind === "HostConditional" ? condition : { ranges: [condition], trailing: 0 }),
            }));
          },
          bindings: descendants
            ? [{ kind: "block", id: 0, dependencies: [0] }, { kind: "block", id: 1, parent: 0, dependencies: [1] },
              { kind: "block", id: 2, parent: 0, dependencies: [1] }]
            : [{ kind: "block", id: 0, dependencies: [0, 1] }],
        });
        function Control() {
          const [model, setModel] = React.useState([true, 0]);
          updateControl = (index, value) => setModel((previous) => previous.map((entry, slot) => slot === index ? value : entry));
          return React.createElement("main", null, view(model[0], model[1]));
        }
        const target = document.createElement("div");
        const controlTarget = document.createElement("div");
        document.body.append(target, controlTarget);
        const tree = React.createElement(React.StrictMode, null, React.createElement(Panel, { ref: (instance) => { if (instance) owner = instance; } }));
        if (lifecycle === "hydrate") target.innerHTML = renderToString(tree);
        const errors = [];
        let root;
        const controlRoot = createRoot(controlTarget);
        try {
          await React.act(async () => {
            root = lifecycle === "hydrate" ? hydrateRoot(target, tree, { onRecoverableError: (error) => errors.push(error) }) : createRoot(target);
            if (lifecycle === "mount") root.render(tree);
            controlRoot.render(React.createElement(React.StrictMode, null, React.createElement(Control)));
          });
          assert.equal(block.state.fallback, true, context);
          const initialOwners = owners;
          await React.act(async () => {
            target.querySelector("button").click();
            controlTarget.querySelector("button").click();
          });
          const container = target.querySelector("section");
          const input = target.querySelector("input");
          const textarea = target.querySelector("textarea");
          const select = target.querySelector("select");
          for (const surface of [target, controlTarget]) {
            surface.querySelector("input").value = "typed text";
            surface.querySelector("textarea").value = "typed note";
            surface.querySelector("select").value = "b";
          }
          input.focus();
          input.setSelectionRange(1, 4, "backward");
          const checkDomState = () => {
            assert.ok(target.querySelector("section") === container, context + "/container identity");
            assert.ok(target.querySelector("input") === input, context + "/input identity");
            assert.ok(target.querySelector("textarea") === textarea, context + "/textarea identity");
            assert.ok(target.querySelector("select") === select, context + "/select identity");
            assert.equal(input.value, controlTarget.querySelector("input").value, context);
            assert.equal(textarea.value, controlTarget.querySelector("textarea").value, context);
            assert.equal(select.value, controlTarget.querySelector("select").value, context);
            assert.equal(target.querySelector("button").textContent, "Local: 1", context);
            assert.ok(document.activeElement === input, context + "/focus");
            assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [1, 4, "backward"], context);
          };
          for (const [index, value] of [[1, 1], [0, false], [1, 2], [0, true], [1, -1], [1, 3]]) {
            const previousListeners = new Map(owner.blockRefreshListeners);
            await React.act(async () => { update(index, value); updateControl(index, value); });
            assert.equal(target.innerHTML, controlTarget.innerHTML, context);
            const activeNestedId = target.querySelector("article")
              ? target.querySelector("em") ? 1 : 2
              : null;
            assert.deepEqual(
              [...owner.blockRefreshListeners.keys()].sort(),
              descendants && activeNestedId !== null ? [0, activeNestedId] : [0],
              context,
            );
            for (const [id, listener] of previousListeners) {
              if (owner.blockRefreshListeners.has(id)) {
                assert.equal(owner.blockRefreshListeners.get(id), listener, context + "/listener " + id);
              }
            }
            assert.equal(owners, initialOwners, context);
            checkDomState();
          }
          // A later replay must also retain a committed permanent fallback.
          for (const count of [4, 5]) {
            await React.act(async () => {
              block.componentWillUnmount();
              assert.equal(owner.blockRefreshListeners.size, 0, context);
              block.componentDidMount();
              update(1, count); updateControl(1, count);
            });
            assert.equal(target.innerHTML, controlTarget.innerHTML, context);
            assert.deepEqual([...owner.blockRefreshListeners.keys()].sort(), descendants ? [0, 1] : [0], context);
            checkDomState();
          }
          const beforeUnmount = { owners, renders };
          const detached = target.firstElementChild;
          await React.act(async () => { update(1, 99); flushSync(() => root.unmount()); });
          const detachedHTML = detached.outerHTML;
          await React.act(async () => update(1, 100));
          assert.equal(owner.blockRefreshListeners.size, 0, context);
          assert.deepEqual({ owners, renders }, beforeUnmount, context);
          assert.equal(detached.outerHTML, detachedHTML, context);
          assert.equal(detached.isConnected, false, context);
          assert.equal(target.childElementCount, 0, context);
          assert.deepEqual(errors, [], context);
        } catch (error) {
          fallbackReplayFailures.push({ context, message: error.message });
        } finally {
          await React.act(async () => { root?.unmount(); controlRoot.unmount(); });
          target.remove(); controlTarget.remove();
        }
      }
    }
  }
  assert.deepEqual(fallbackReplayFailures, []);
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  // Nested keyed fallback must recover completely even when only its outer block is notified.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const nestedRecoveryFailures = [];
  for (const kind of ["HostConditional", "ConditionalRanges"]) {
    for (const reactivity of ["static", "hybrid"]) {
      for (const lifecycle of ["mount", "hydrate"]) {
        for (const updates of ["outer", "nested"]) {
          const context = kind + "/" + reactivity + "/" + lifecycle + "/" + updates;
          const host = (tag, children = []) => ({ kind: "element", tag, attributes: [], styles: [], children });
          let update, owners = 0;
          function NestedRecoveryCounter() {
            const [count, setCount] = React.useState(0);
            return React.createElement(
              "button",
              { "data-nested-local": true, onClick: () => setCount((value) => value + 1) },
              "Local: " + count,
            );
          }
          const Panel = createCompiledComponent({
            displayName: "CompatibilityNestedRecovery",
            reactivity,
            initialize: () => [[{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }]],
            render(_props, cells, blocks) {
              owners += 1;
              update = cells[0].set;
              const items = () => cells[0].get();
              const branch = {
                create: () => host("section", [{
                  ...host("ul", items().map((item) => host("li", [item.label]))),
                  block: { kind: "keyed-ranges", id: 1, trailing: 0, ranges: [{
                    before: 0, items, rowKey: (item) => item.id,
                    create: (item) => host("li", [item.label]),
                    bindings: [{ kind: "text", path: [], read: (item) => item.label }],
                  }] },
                }]),
                bindings: [],
              };
              const condition = { before: 0, test: () => true, truthy: branch };
              return React.createElement("main", null, React.createElement(blocks[kind], {
                id: 0,
                render: () => React.createElement("div", null, React.createElement("section", null,
                  React.createElement("aside", null,
                    React.createElement(NestedRecoveryCounter),
                    React.createElement("input", { "aria-label": "Nested draft", defaultValue: "draft" }),
                  ),
                  React.createElement("ul", null, items().map((item) => React.createElement("li", { key: item.id }, item.label))))),
                ...(kind === "HostConditional" ? condition : { ranges: [condition], trailing: 0 }),
              }));
            },
            bindings: [
              { kind: "block", id: 0, dependencies: updates === "outer" ? [0] : [] },
              { kind: "block", id: 1, parent: 0, dependencies: updates === "nested" ? [0] : [] },
            ],
          });
          const target = document.createElement("div");
          document.body.append(target);
          const tree = React.createElement(React.StrictMode, null, React.createElement(Panel));
          if (lifecycle === "hydrate") target.innerHTML = renderToString(tree);
          const errors = [];
          let root;
          try {
            await React.act(async () => {
              root = lifecycle === "hydrate" ? hydrateRoot(target, tree, { onRecoverableError: (error) => errors.push(error) }) : createRoot(target);
              if (lifecycle === "mount") root.render(tree);
            });
            const initialOwners = owners;
            const initialInput = target.querySelector("[aria-label='Nested draft']");
            await React.act(async () => target.querySelector("[data-nested-local]").click());
            initialInput.value = "typed";
            await React.act(async () => update([{ id: "b", label: "Beta safe" }, { id: "a", label: "Alpha safe" }]));
            assert.equal(target.querySelector("[aria-label='Nested draft']"), initialInput, context);
            assert.equal(initialInput.value, "typed", context);
            assert.equal(target.querySelector("[data-nested-local]").textContent, "Local: 1", context);

            await React.act(async () => update([{ id: "duplicate", label: "First" }, { id: "duplicate", label: "Second" }]));
            assert.notEqual(target.querySelector("[aria-label='Nested draft']"), initialInput, context);
            await React.act(async () => update([{ id: "c", label: "Recovered" }]));
            const recoveredInput = target.querySelector("[aria-label='Nested draft']");
            recoveredInput.value = "recovered";
            await React.act(async () => target.querySelector("[data-nested-local]").click());
            await React.act(async () => update([{ id: "d", label: "Fresh" }]));
            assert.equal(target.querySelector("[aria-label='Nested draft']"), recoveredInput, context);
            assert.equal(recoveredInput.value, "recovered", context);
            assert.equal(target.querySelector("[data-nested-local]").textContent, "Local: 1", context);
            assert.deepEqual([...target.querySelectorAll("li")].map((row) => row.textContent), ["Fresh"], context);
            assert.equal(owners, initialOwners, context);
            assert.deepEqual(errors, [], context);
          } catch (error) {
            nestedRecoveryFailures.push({ context, message: error.message });
          } finally {
            await React.act(async () => root?.unmount());
            target.remove();
          }
        }
      }
    }
  }
  assert.deepEqual(nestedRecoveryFailures, []);
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  assert.equal(createRequire(import.meta.url)("@farm.js/react/compiler-runtime").keyedRowsPlainReorderHintedRuntimeFeature.name, "keyed-rows:plain-reorder-hinted");
  for (const reactivity of ["hybrid", "static"]) {
    for (const hydrate of [false, true]) {
      let update;
      const PlainReorder = createCompiledComponentWithFeatures({
        displayName: "CompatibilityPlainReorder", reactivity,
        initialize: () => [["b", "a", "c"]],
        render(_props, state, blocks) {
          const items = () => state[0].get();
          update = (next) => state[0].set(next);
          return React.createElement("main", null, React.createElement(blocks.KeyedRows, {
            id: 0, collectionDependency: 0, dependencies: [0], structureDependencies: [0],
            reorderIndexIndependent: true, items, rowKey: (item) => item, bindings: [],
            create: (item) => ({ kind: "element", tag: "input", attributes: [
              {name: "value", value: item}, {name: "readOnly", value: true},
            ], styles: [], children: [] }),
            render: () => React.createElement("div", null, items().map(item => React.createElement("input", {key: item, value: item, readOnly: true}))),
          }));
        },
        bindings: [{kind: "block", id: 0, dependencies: [0]}],
      }, [keyedRowsPlainReorderHintedRuntimeFeature]);
      const container = document.createElement("div");
      document.body.append(container);
      const tree = React.createElement(React.StrictMode, null, React.createElement(PlainReorder));
      const errors = [];
      if (hydrate) container.innerHTML = renderToString(tree);
      let root;
      flushSync(() => {
        root = hydrate ? hydrateRoot(container, tree, {onRecoverableError: error => errors.push(error)}) : createRoot(container);
        if (!hydrate) root.render(tree);
      });
      const nodes = [...container.querySelectorAll("input")];
      nodes[1].focus(); nodes[1].setSelectionRange(0, 1);
      try {
        for (const [next, expected] of [
          [previous => createCompilerKeyedArrayReorder(previous, previous.toReversed), [nodes[2], nodes[1], nodes[0]]],
          [previous => createCompilerKeyedArraySort(previous, previous.toSorted), [nodes[1], nodes[0], nodes[2]]],
          [previous => [previous[2], previous[0], previous[1]], [nodes[2], nodes[1], nodes[0]]],
        ]) {
          flushSync(() => update(next));
          await Promise.resolve(); await Promise.resolve();
          assert.deepEqual([...container.querySelectorAll("input")], expected);
          assert.equal(document.activeElement, nodes[1]);
          assert.deepEqual([nodes[1].selectionStart, nodes[1].selectionEnd], [0, 1]);
        }
        assert.deepEqual(errors, []);
      } finally {
        flushSync(() => root.unmount());
        container.remove();
      }
    }
  }

  assert.equal(createRequire(import.meta.url)("@farm.js/react/compiler-runtime").keyedRowsPlainMapReorderHintedRuntimeFeature.name, "keyed-rows:plain-map-reorder-hinted");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const reactivity of ["hybrid", "static"]) {
    for (const hydrate of [false, true]) {
      let update;
      const PlainMapReorder = createCompiledComponentWithFeatures({
        displayName: "CompatibilityPlainMapReorder", reactivity,
        initialize: () => [[{id: "a", label: "Alpha"}, {id: "b", label: "Beta"}]],
        render(_props, state, blocks) {
          const items = () => state[0].get();
          update = next => state[0].set(next);
          return React.createElement("main", null, React.createElement(blocks.KeyedRows, {
            id: 0, collectionDependency: 0, dependencies: [0], structureDependencies: [0],
            reorderIndexIndependent: true, items, rowKey: item => item.id,
            bindings: [{kind: "attribute", name: "value", path: [], read: item => item.label}],
            create: item => ({kind: "element", tag: "input", attributes: [
              {name: "value", value: item.label}, {name: "readOnly", value: true},
            ], styles: [], children: []}),
            render: () => React.createElement("div", null, items().map(item => React.createElement("input", {key: item.id, value: item.label, readOnly: true}))),
          }));
        },
        bindings: [{kind: "block", id: 0, dependencies: [0]}],
      }, [keyedRowsPlainMapReorderHintedRuntimeFeature]);
      const container = document.createElement("div");
      document.body.append(container);
      const tree = React.createElement(React.StrictMode, null, React.createElement(PlainMapReorder));
      const errors = [];
      if (hydrate) container.innerHTML = renderToString(tree);
      const serverNodes = [...container.querySelectorAll("input")];
      let root;
      try {
        await React.act(async () => {
          root = hydrate ? hydrateRoot(container, tree, {onRecoverableError: error => errors.push(error)}) : createRoot(container);
          if (!hydrate) root.render(tree);
        });
        const nodes = [...container.querySelectorAll("input")];
        if (hydrate) assert.deepEqual(nodes, serverNodes);
        nodes[1].focus(); nodes[1].setSelectionRange(1, 3);
        await React.act(async () => {
          update(previous => {
            const mapped = createCompilerKeyedArrayMapPipeline(previous, previous.map, item => item.id === "a" ? {...item, label: "Alpha edited"} : item);
            return createCompilerKeyedArrayMapReorder(mapped, mapped.toReversed);
          });
          await Promise.resolve(); await Promise.resolve();
        });
        assert.deepEqual([...container.querySelectorAll("input")], [nodes[1], nodes[0]]);
        assert.deepEqual([...container.querySelectorAll("input")].map(input => input.value), ["Beta", "Alpha edited"]);
        assert.equal(document.activeElement, nodes[1]);
        assert.deepEqual([nodes[1].selectionStart, nodes[1].selectionEnd], [1, 3]);
        await React.act(async () => update([{id: "c", label: "Replacement"}]));
        assert.equal(container.querySelector("input").value, "Replacement");
        assert.equal(nodes[0].isConnected, false);
        assert.deepEqual(errors, []);
      } finally {
        await React.act(async () => root?.unmount());
        container.remove();
      }
    }
  }
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  assert.equal(createRequire(import.meta.url)("@farm.js/react/compiler-runtime").keyedRowsPlainPositionHintedRuntimeFeature.name, "keyed-rows:plain-position-hinted");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const reactivity of ["hybrid", "static"]) {
    for (const hydrate of [false, true]) {
      let update;
      const PlainPosition = createCompiledComponentWithFeatures({
        displayName: "CompatibilityPlainPosition", reactivity,
        initialize: () => [[{id: "a", label: "Alpha"}, {id: "b", label: "Beta"}]],
        render(_props, state, blocks) {
          const items = () => state[0].get();
          update = next => state[0].set(next);
          return React.createElement("main", null, React.createElement(blocks.KeyedRows, {
            id: 0, collectionDependency: 0, dependencies: [0], structureDependencies: [0],
            positionIndexIndependent: true, items, rowKey: item => item.id,
            bindings: [{kind: "attribute", name: "value", path: [], read: item => item.label}],
            create: item => ({kind: "element", tag: "input", attributes: [
              {name: "value", value: item.label}, {name: "readOnly", value: true},
            ], styles: [], children: []}),
            render: () => React.createElement("div", null, items().map(item => React.createElement("input", {key: item.id, value: item.label, readOnly: true}))),
          }));
        },
        bindings: [{kind: "block", id: 0, dependencies: [0]}],
      }, [keyedRowsPlainPositionHintedRuntimeFeature]);
      const container = document.createElement("div");
      document.body.append(container);
      const tree = React.createElement(React.StrictMode, null, React.createElement(PlainPosition));
      const errors = [];
      if (hydrate) container.innerHTML = renderToString(tree);
      const serverNodes = [...container.querySelectorAll("input")];
      let root;
      try {
        await React.act(async () => {
          root = hydrate ? hydrateRoot(container, tree, {onRecoverableError: error => errors.push(error)}) : createRoot(container);
          if (!hydrate) root.render(tree);
        });
        const nodes = [...container.querySelectorAll("input")];
        if (hydrate) assert.deepEqual(nodes, serverNodes);
        nodes[1].focus(); nodes[1].setSelectionRange(1, 3);
        for (const [next, labels] of [
          [previous => createCompilerKeyedArrayPositionUpdate(previous, previous.with, "replace", 0, {id: "a", label: "Alpha edited"}), ["Alpha edited", "Beta"]],
          [previous => createCompilerKeyedArrayPositionUpdate(previous, previous.toSpliced, "insert", 1, 0, {id: "c", label: "Gamma"}), ["Alpha edited", "Gamma", "Beta"]],
          [previous => createCompilerKeyedArrayPositionUpdate(previous, previous.toSpliced, "remove", 0, 2), ["Beta"]],
          [previous => [{id: "d", label: "Opaque"}, ...previous], ["Opaque", "Beta"]],
        ]) {
          await React.act(async () => {
            update(next);
            await Promise.resolve(); await Promise.resolve();
          });
          assert.deepEqual([...container.querySelectorAll("input")].map(input => input.value), labels);
          if (labels[0] === "Alpha edited") assert.equal(container.querySelector("input"), nodes[0]);
          assert.equal(container.querySelector("input:last-child"), nodes[1]);
          assert.equal(document.activeElement, nodes[1]);
          assert.deepEqual([nodes[1].selectionStart, nodes[1].selectionEnd], [1, 3]);
        }
        assert.equal(nodes[0].isConnected, false);
        assert.deepEqual(errors, []);
      } finally {
        await React.act(async () => root?.unmount());
        container.remove();
      }
    }
  }
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  let reverseCompatibilityRows = () => undefined;
  let mapReverseParityCompatibilityRows = () => undefined;
  let queuedMapReverseParityCompatibilityRows = () => undefined;
  let reorderThenMapCompatibilityRows = () => undefined;
  let insertCompatibilityRows = () => undefined;
  let removeCompatibilityRow = () => undefined;
  let replaceCompatibilityRows = () => undefined;
  let refreshCompatibilityRows = () => undefined;
  let replaceQueuedCompatibilityRows = () => undefined;
  let sortCompatibilityRows = () => undefined;
  let reorderExecutions = 0;
  const ReorderRows = createCompiledComponent({
    displayName: "CompatibilityReorderRows",
    initialize: () => [[
      { id: "a", label: "Alpha", rank: 3 },
      { id: "b", label: "Beta", rank: 1 },
      { id: "c", label: "Gamma", rank: 2 },
    ]],
    render(_props, state, blocks) {
      reorderExecutions += 1;
      const items = () => state[0].get();
      reverseCompatibilityRows = () =>
        state[0].set((previous) =>
          createCompilerKeyedArrayReorder(previous, previous.toReversed),
        );
      mapReverseParityCompatibilityRows = () =>
        state[0].set((previous) => {
          const mapped = createCompilerKeyedArrayMapPipeline(
            previous,
            previous.map,
            (item) => item.id === "b" ? { ...item, label: "Beta parity" } : item,
          );
          const reversed = createCompilerKeyedArrayMapReorder(mapped, mapped.toReversed);
          return createCompilerKeyedArrayMapReorder(reversed, reversed.toReversed);
        });
      queuedMapReverseParityCompatibilityRows = () => {
        state[0].set((previous) =>
          createCompilerKeyedArrayReorder(previous, previous.toReversed),
        );
        state[0].set((previous) => {
          const mapped = createCompilerKeyedArrayMapPipeline(
            previous,
            previous.map,
            (item) => item.id === "b" ? { ...item, label: "Beta queued parity" } : item,
          );
          return createCompilerKeyedArrayMapReorder(mapped, mapped.toReversed);
        });
      };
      reorderThenMapCompatibilityRows = () =>
        state[0].set((previous) => {
          const reversed = createCompilerKeyedArrayReorder(previous, previous.toReversed);
          return createCompilerKeyedArrayMapPipeline(
            reversed,
            reversed.map,
            (item) => item.id === "c" ? { ...item, label: "Gamma after reverse" } : item,
          );
        });
      removeCompatibilityRow = () =>
        state[0].set((previous) =>
          createCompilerKeyedArrayPositionUpdate(
            previous,
            previous.toSpliced,
            "remove",
            1,
            1,
          ),
        );
      insertCompatibilityRows = () =>
        state[0].set((previous) =>
          createCompilerKeyedArrayBatchInsert(
            previous,
            previous.toSpliced,
            1,
            { id: "d", label: "Delta", rank: 4 },
            { id: "e", label: "Epsilon", rank: 5 },
          ),
        );
      replaceCompatibilityRows = () =>
        state[0].set((previous) =>
          createCompilerKeyedArrayWindowReplace(
            previous,
            previous.toSpliced,
            1,
            2,
            { id: "f", label: "Phi", rank: 6 },
            { id: "g", label: "Gamma two", rank: 7 },
          ),
        );
      refreshCompatibilityRows = () => {
        state[0].set((previous) =>
          createCompilerKeyedArrayWindowReplace(
            previous,
            previous.toSpliced,
            1,
            1,
            { id: "f", label: "Phi refreshed", rank: 8 },
          ),
        );
        state[0].set((previous) =>
          createCompilerKeyedArrayWindowReplace(
            previous,
            previous.toSpliced,
            2,
            1,
            { id: "g", label: "Gamma refreshed", rank: 9 },
          ),
        );
      };
      replaceQueuedCompatibilityRows = () => {
        state[0].set((previous) =>
          createCompilerKeyedArrayWindowReplace(
            previous,
            previous.toSpliced,
            1,
            1,
            { id: "h", label: "Eta", rank: 10 },
          ),
        );
        state[0].set((previous) =>
          createCompilerKeyedArrayWindowReplace(
            previous,
            previous.toSpliced,
            2,
            1,
            { id: "i", label: "Iota", rank: 11 },
          ),
        );
      };
      sortCompatibilityRows = () =>
        state[0].set((previous) =>
          createCompilerKeyedArraySort(
            previous,
            previous.toSorted,
            (left, right) => left.rank - right.rank,
          ),
        );
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          collectionDependency: 0,
          dependencies: [0],
          id: 0,
          items,
          positionIndexIndependent: true,
          reorderIndexIndependent: true,
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ol",
              null,
              items().map((item) =>
                React.createElement("li", { key: item.id, "data-key": item.id }, item.label),
              ),
            ),
          rowKey: (item) => item.id,
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{ kind: "text", path: [], dependencies: [], read: (item) => [item.label] }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const reorderContainer = document.createElement("div");
  document.body.append(reorderContainer);
  const reorderRoot = createRoot(reorderContainer);
  flushSync(() => reorderRoot.render(React.createElement(ReorderRows)));
  const reorderAlpha = reorderContainer.querySelector("[data-key='a']");
  const reorderGamma = reorderContainer.querySelector("[data-key='c']");
  reverseCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderGamma);
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderAlpha);
  assert.equal(reorderExecutions, 1);
  mapReverseParityCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderGamma);
  assert.equal(reorderContainer.querySelector("[data-key='b']").textContent, "Beta parity");
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderAlpha);
  assert.equal(reorderExecutions, 1);
  queuedMapReverseParityCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderGamma);
  assert.equal(
    reorderContainer.querySelector("[data-key='b']").textContent,
    "Beta queued parity",
  );
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderAlpha);
  assert.equal(reorderExecutions, 1);
  reorderThenMapCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderAlpha);
  assert.equal(reorderContainer.querySelector("[data-key='c']").textContent, "Gamma after reverse");
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderGamma);
  assert.equal(reorderExecutions, 1);
  const reorderBeta = reorderContainer.querySelector("[data-key='b']");
  sortCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderBeta);
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderAlpha);
  assert.equal(reorderExecutions, 1);
  removeCompatibilityRow();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelector("[data-key='c']"), null);
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderBeta);
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderAlpha);
  assert.equal(reorderExecutions, 1);
  insertCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelectorAll("li").length, 4);
  assert.equal(reorderContainer.querySelectorAll("li")[1].textContent, "Delta");
  assert.equal(reorderContainer.querySelectorAll("li")[2].textContent, "Epsilon");
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderBeta);
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderAlpha);
  assert.equal(reorderExecutions, 1);
  replaceCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelectorAll("li").length, 4);
  assert.equal(reorderContainer.querySelectorAll("li")[1].textContent, "Phi");
  assert.equal(reorderContainer.querySelectorAll("li")[2].textContent, "Gamma two");
  assert.equal(reorderContainer.querySelector("li:first-child"), reorderBeta);
  assert.equal(reorderContainer.querySelector("li:last-child"), reorderAlpha);
  assert.equal(reorderExecutions, 1);
  const compatibilityPhi = reorderContainer.querySelector("[data-key='f']");
  const compatibilityGamma = reorderContainer.querySelector("[data-key='g']");
  refreshCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reorderContainer.querySelectorAll("li")[1], compatibilityPhi);
  assert.equal(reorderContainer.querySelectorAll("li")[2], compatibilityGamma);
  assert.equal(reorderContainer.querySelectorAll("li")[1].textContent, "Phi refreshed");
  assert.equal(reorderContainer.querySelectorAll("li")[2].textContent, "Gamma refreshed");
  assert.equal(reorderExecutions, 1);
  replaceQueuedCompatibilityRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(compatibilityPhi.isConnected, false);
  assert.equal(compatibilityGamma.isConnected, false);
  assert.equal(reorderContainer.querySelectorAll("li")[1].textContent, "Eta");
  assert.equal(reorderContainer.querySelectorAll("li")[2].textContent, "Iota");
  assert.equal(reorderExecutions, 1);
  flushSync(() => reorderRoot.unmount());

  // Exercise parent callback synchronization using the packed runtime, not workspace source.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const delegatedSortCases = ["mount", "hydrate"].flatMap((lifecycle) =>
    ["batched", "parent-first", "local-first"].map((ordering) => ({ lifecycle, ordering })),
  );
  for (const reactivity of ["static", "hybrid"]) {
    for (const { lifecycle, ordering } of delegatedSortCases) {
      const context = reactivity + "/" + lifecycle + "/" + ordering;
      const initial = [
        { id: "a", label: "Alpha", rank: 3 },
        { id: "b", label: "Beta", rank: 1 },
        { id: "c", label: "Gamma", rank: 2 },
      ];
      const calls = [];
      const counters = { executions: 0, renders: 0, keys: 0, bindings: 0, descriptors: 0 };
      let updateRows = () => undefined;
      let updateVersion = () => undefined;
      const DelegatedSortRows = createCompiledComponent({
        displayName: "CompatibilityDelegatedSortRows",
        reactivity,
        initialize: () => [initial],
        render(props, state, blocks) {
          counters.executions += 1;
          const items = () => state[0].get();
          updateRows = (compare) => {
            state[0].set((previous) =>
              createCompilerKeyedArrayQueuedMapPipeline(previous, (current, applyMap) =>
                applyMap(current, previous.map, (item) =>
                  item.id === "b" ? { ...item, label: item.label + "!" } : item,
                ),
              ),
            );
            state[0].set((previous) =>
              createCompilerKeyedArrayMapReorder(previous, previous.toSorted, compare),
            );
          };
          return React.createElement("section", null, React.createElement(blocks.KeyedRows, {
            id: 0,
            collectionDependency: 0,
            dependencies: [0],
            structureDependencies: [0],
            items,
            reorderIndexIndependent: true,
            delegateEvents: true,
            events: [{ name: "onClick", path: [], invoke: props.onRowClick }],
            render: () => {
              counters.renders += 1;
              return React.createElement("ul", null, items().map((item) =>
                React.createElement("li", { key: item.id, "data-key": item.id }, item.label),
              ));
            },
            rowKey: (item) => {
              counters.keys += 1;
              return item.id;
            },
            create: (item) => {
              counters.descriptors += 1;
              return {
                kind: "element", tag: "li",
                attributes: [{ name: "data-key", value: item.id }],
                styles: [], children: [item.label],
              };
            },
            bindings: [{
              kind: "text", path: [], dependencies: [],
              read: (item) => {
                counters.bindings += 1;
                return [item.label];
              },
            }],
          }));
        },
        bindings: [{ kind: "block", id: 0, dependencies: [0] }],
      });
      function Parent() {
        const [version, setVersion] = React.useState(0);
        updateVersion = setVersion;
        return React.createElement(DelegatedSortRows, {
          onRowClick: (item, index) => calls.push([version, item.id, item.label, index]),
        });
      }
      const target = document.createElement("div");
      document.body.append(target);
      const tree = React.createElement(React.StrictMode, null, React.createElement(Parent));
      if (lifecycle === "hydrate") target.innerHTML = renderToString(tree);
      const serverRows = [...target.querySelectorAll("li")];
      const recoverableErrors = [];
      let delegatedRoot;
      try {
        await React.act(async () => {
          delegatedRoot = lifecycle === "hydrate"
            ? hydrateRoot(target, tree, { onRecoverableError: (error) => recoverableErrors.push(error) })
            : createRoot(target);
          if (lifecycle === "mount") delegatedRoot.render(tree);
        });
        if (lifecycle === "hydrate") {
          [...target.querySelectorAll("li")].forEach((row, index) => assert.equal(row, serverRows[index], context));
        }
        const rows = new Map([...target.querySelectorAll("li")].map((row) => [row.dataset.key, row]));
        const listRenders = counters.renders;
        let expected = initial;
        for (const version of [0, 1, 2]) {
          // First exercise the replayed mount before a parent render can refresh any refs.
          for (const parentUpdate of version === 0 ? [false] : [true, false]) {
            const compare = parentUpdate
              ? (left, right) => left.rank - right.rank
              : (left, right) => right.rank - left.rank;
            expected = expected
              .map((item) => item.id === "b" ? { ...item, label: item.label + "!" } : item)
              .toSorted(compare);
            const before = { ...counters };
            await React.act(async () => {
              if (!parentUpdate) updateRows(compare);
              else if (ordering === "parent-first") {
                flushSync(() => updateVersion(version));
                updateRows(compare);
              } else if (ordering === "local-first") {
                updateRows(compare);
                flushSync(() => updateVersion(version));
              } else {
                updateVersion(version);
                updateRows(compare);
              }
              await Promise.resolve();
              await Promise.resolve();
            });
            const currentRows = [...target.querySelectorAll("li")];
            assert.deepEqual(currentRows.map((row) => row.textContent), expected.map((item) => item.label), context);
            currentRows.forEach((row, index) => assert.equal(row, rows.get(expected[index].id), context));
            assert.equal(counters.renders, listRenders, context);
            assert.equal(counters.descriptors, before.descriptors, context);
            if (parentUpdate) assert.ok(counters.executions > before.executions, context);
            else assert.deepEqual(counters, {
              ...before, keys: before.keys + 1, bindings: before.bindings + 1,
            }, context);
            calls.length = 0;
            await React.act(async () => currentRows.forEach((row) => row.click()));
            assert.deepEqual(calls, expected.map((item, index) => [version, item.id, item.label, index]), context);
          }
        }
        const detachedRows = [...target.querySelectorAll("li")];
        const beforeUnmount = { ...counters };
        calls.length = 0;
        await React.act(async () => {
          updateRows((left, right) => left.rank - right.rank);
          flushSync(() => delegatedRoot.unmount());
          await Promise.resolve();
          await Promise.resolve();
        });
        await React.act(async () => {
          updateRows((left, right) => right.rank - left.rank);
          detachedRows.forEach((row) => row.click());
          await Promise.resolve();
          await Promise.resolve();
        });
        assert.deepEqual(counters, beforeUnmount, context);
        assert.deepEqual(calls, [], context);
        assert.deepEqual(recoverableErrors, [], context);
        assert.equal(target.childElementCount, 0, context);
        detachedRows.forEach((row) => assert.equal(row.isConnected, false, context));
      } finally {
        await React.act(async () => delegatedRoot?.unmount());
        target.remove();
      }
    }
  }
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  // Structural containers must re-adopt after lifecycle replay without replacing hydrated DOM.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const structuralReplayFailures = [];
  for (const kind of ["HostConditional", "ConditionalRanges", "KeyedRanges", "MixedRanges"]) {
    for (const reactivity of ["static", "hybrid"]) {
      for (const lifecycle of ["mount", "hydrate"]) {
        for (const rootOwned of kind === "HostConditional" ? [false] : [false, true]) {
          const context = kind + "/" + reactivity + "/" + lifecycle + "/" + (rootOwned ? "root" : "nested");
          const conditional = kind !== "KeyedRanges";
          const keyed = kind === "KeyedRanges" || kind === "MixedRanges";
          const statics = kind !== "HostConditional";
          const initial = { count: 0, enabled: true, items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] };
          const counters = { owners: 0, blocks: 0, nestedReads: 0 };
          let updateModel, updateNested, updateControlModel, updateControlNested;
          let blockInstance;
          const host = (tag, children = [], attributes = []) => ({ kind: "element", tag, attributes, styles: [], children });
          const nestedText = (value) => "Nested " + value;
          const renderView = (model, nested) => React.createElement("section", { "data-container": kind },
            statics ? React.createElement("input", { key: "input", value: "selection", readOnly: true }) : null,
            conditional && model.enabled ? React.createElement("article", { key: "branch", "data-branch": true },
              React.createElement("strong", null, "Count " + model.count),
              React.createElement("div", null, nested >= 0 ? React.createElement("em", null, nestedText(nested)) : null),
            ) : null,
            keyed ? model.items.map((item) => React.createElement("p", { key: item.id, "data-key": item.id }, item.label)) : null,
            statics ? React.createElement("footer", { key: "footer" }, "Footer " + model.count) : null,
          );
          const wrap = (element) => rootOwned ? element : React.createElement("main", null, element);
          const Compiled = createCompiledComponent({
            displayName: "CompatibilityStrict" + kind,
            reactivity,
            initialize: () => [initial, 0],
            render(_props, cells, blocks) {
              counters.owners += 1;
              const model = () => cells[0].get();
              const nested = () => cells[1].get();
              updateModel = (value) => cells[0].set(value);
              updateNested = (value) => cells[1].set(value);
              const innerBranch = {
                create: () => host("em", [nestedText(nested())]),
                bindings: [{ kind: "text", path: [], read: () => {
                  counters.nestedReads += 1;
                  return nestedText(nested());
                } }],
              };
              const branch = {
                create: () => host("article", [
                  host("strong", ["Count " + model().count]),
                  { ...host("div", nested() >= 0 ? [innerBranch.create()] : []), block: {
                    kind: "conditional-ranges", id: 1, trailing: 0,
                    ranges: [{ before: 0, test: () => nested() >= 0, logical: true, truthy: innerBranch }],
                  } },
                ], [{ name: "data-branch", value: true }]),
                bindings: [{ kind: "text", path: [0], read: () => "Count " + model().count }],
              };
              const condition = { before: statics ? 1 : 0, test: () => model().enabled, logical: true, truthy: branch };
              const rows = {
                before: kind === "MixedRanges" ? 0 : 1,
                items: () => model().items,
                rowKey: (item) => item.id,
                create: (item) => host("p", [item.label], [{ name: "data-key", value: item.id }]),
                bindings: [{ kind: "text", path: [], read: (item) => item.label }],
              };
              const ranges = kind === "ConditionalRanges" ? [condition] : kind === "KeyedRanges" ? [rows] : [
                { kind: "conditional", ...condition }, { kind: "keyed", ...rows },
              ];
              const bindings = [{ kind: "text", segment: ranges.length, sibling: 0, path: [], read: () => "Footer " + model().count }];
              const props = {
                id: 0,
                ref: (instance) => { if (instance) blockInstance = instance; },
                render: () => { counters.blocks += 1; return renderView(model(), nested()); },
              };
              if (kind === "HostConditional") Object.assign(props, condition);
              else if (kind === "MixedRanges") props.create = () => ({
                ...host("section", [
                  host("input", [], [{ name: "value", value: "selection" }, { name: "readOnly", value: true }]),
                  ...(model().enabled ? [branch.create()] : []),
                  ...model().items.map(rows.create),
                  host("footer", ["Footer " + model().count]),
                ], [{ name: "data-container", value: kind }]),
                block: { kind: "mixed-ranges", id: 0, ranges, trailing: 1, bindings },
              });
              else Object.assign(props, { ranges, trailing: 1, bindings });
              return wrap(React.createElement(blocks[kind], props));
            },
            bindings: [
              { kind: "block", id: 0, dependencies: [0] },
              ...(conditional ? [{ kind: "block", id: 1, parent: 0, dependencies: [1] }] : []),
            ],
          });
          function Control() {
            const [model, setModel] = React.useState(initial);
            const [nested, setNested] = React.useState(0);
            updateControlModel = setModel;
            updateControlNested = setNested;
            return wrap(renderView(model, nested));
          }
          const target = document.createElement("div");
          const controlTarget = document.createElement("div");
          document.body.append(target, controlTarget);
          const tree = React.createElement(React.StrictMode, null, React.createElement(Compiled));
          if (lifecycle === "hydrate") target.innerHTML = renderToString(tree);
          const serverElements = [...target.querySelectorAll("*")];
          const recoverableErrors = [];
          let root;
          const controlRoot = createRoot(controlTarget);
          try {
            await React.act(async () => {
              root = lifecycle === "hydrate"
                ? hydrateRoot(target, tree, { onRecoverableError: (error) => recoverableErrors.push(error) })
                : createRoot(target);
              if (lifecycle === "mount") root.render(tree);
              controlRoot.render(React.createElement(React.StrictMode, null, React.createElement(Control)));
            });
            if (lifecycle === "hydrate") [...target.querySelectorAll("*")].forEach((element, index) => assert.ok(element === serverElements[index], context + "/server identity"));
            const container = target.querySelector("section");
            const input = target.querySelector("input");
            const footer = target.querySelector("footer");
            input?.focus();
            input?.setSelectionRange(1, 4, "backward");
            const initialOwners = counters.owners;
            const initialBlocks = counters.blocks;
            const parity = () => {
              assert.equal(target.innerHTML, controlTarget.innerHTML, context);
              assert.ok(target.querySelector("section") === container, context + "/container identity");
              assert.ok(target.querySelector("input") === input, context + "/input identity");
              assert.ok(target.querySelector("footer") === footer, context + "/footer identity");
              assert.equal(counters.owners, initialOwners, context);
              assert.equal(counters.blocks, initialBlocks, context);
              if (input) {
                assert.ok(document.activeElement === input, context + "/focus");
                assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [1, 4, "backward"], context);
              }
            };
            for (const count of [1, 2, 3, 4]) {
              const oldRows = new Map([...target.querySelectorAll("[data-key]")].map((row) => [row.dataset.key, row]));
              const model = {
                count, enabled: count !== 2,
                items: count === 2 ? [] : count === 3
                  ? [{ id: "b", label: "Beta " + count }, { id: "c", label: "Gamma" }]
                  : [{ id: "b", label: "Beta " + count }, { id: "a", label: "Alpha" }],
              };
              await React.act(async () => { updateModel(model); updateControlModel(model); });
              parity();
              for (const row of target.querySelectorAll("[data-key]")) {
                if (oldRows.has(row.dataset.key)) assert.ok(row === oldRows.get(row.dataset.key), context + "/row identity");
              }
              const beforeNested = counters.nestedReads;
              await React.act(async () => { updateNested(count); updateControlNested(count); });
              parity();
              if (conditional && model.enabled) assert.ok(counters.nestedReads > beforeNested, context);
              else assert.equal(counters.nestedReads, beforeNested, context);
            }
            const beforeUnmount = { ...counters };
            await React.act(async () => {
              updateModel(initial);
              updateNested(99);
              flushSync(() => root.unmount());
            });
            const detachedHTML = container.outerHTML;
            await React.act(async () => { updateModel(initial); updateNested(100); });
            assert.deepEqual(counters, beforeUnmount, context);
            assert.equal(container.outerHTML, detachedHTML, context);
            assert.equal(container.isConnected, false, context);
            assert.ok(blockInstance.root === null, context + "/root detached");
            assert.equal(target.childElementCount, 0, context);
            assert.deepEqual(recoverableErrors, [], context);
          } catch (error) {
            structuralReplayFailures.push({ context, message: error.message });
          } finally {
            await React.act(async () => { root?.unmount(); controlRoot.unmount(); });
            target.remove();
            controlTarget.remove();
          }
        }
      }
    }
  }
  assert.deepEqual(structuralReplayFailures, []);

  // Parent prop commits must use the same duplicate-key fallback recovery as compiler-state commits.
  const propFallbackFailures = [];
  for (const kind of ["KeyedRows", "KeyedRanges"]) {
    for (const lifecycle of ["mount", "hydrate"]) {
      const context = kind + "/parent-props/" + lifecycle;
      const duplicate = [{ id: "duplicate", label: "One" }, { id: "duplicate", label: "Two" }];
      const safe = [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }];
      function LocalCounter() {
        const [count, setCount] = React.useState(0);
        return React.createElement("button", { onClick: () => setCount((value) => value + 1) }, "Local: " + count);
      }
      const hostRow = (item) => ({
        kind: "element", tag: "article", attributes: [{ name: "data-key", value: item.id }],
        styles: [], children: [item.label],
      });
      const PropFallback = createCompiledComponent({
        displayName: "CompatibilityPropFallback" + kind,
        reactivity: "hybrid",
        initialize: () => [],
        render(props, _cells, blocks) {
          const items = () => props.items;
          const render = () => React.createElement("section", { "data-surface": kind },
            React.createElement("aside", null,
              React.createElement(LocalCounter),
              React.createElement("input", { "aria-label": "Draft", defaultValue: "draft" }),
            ),
            ...items().map((item) => React.createElement("article", {
              key: item.id, "data-key": item.id,
            }, item.label)),
          );
          const row = {
            items,
            rowKey: (item) => item.id,
            create: hostRow,
            bindings: [{ kind: "text", path: [], read: (item) => item.label }],
          };
          const blockProps = kind === "KeyedRows"
            ? { id: 0, render, ...row }
            : { id: 0, render, ranges: [{ before: 1, ...row }], trailing: 0 };
          return React.createElement("main", null, React.createElement(blocks[kind], blockProps));
        },
        bindings: [{ kind: "block", id: 0, dependencies: [] }],
      });
      const target = document.createElement("div");
      document.body.append(target);
      const tree = (items) => React.createElement(React.StrictMode, null,
        React.createElement(PropFallback, { items }));
      if (lifecycle === "hydrate") target.innerHTML = renderToString(tree(duplicate));
      const recoverableErrors = [];
      let propRoot;
      try {
        await React.act(async () => {
          propRoot = lifecycle === "hydrate"
            ? hydrateRoot(target, tree(duplicate), { onRecoverableError: (error) => recoverableErrors.push(error) })
            : createRoot(target);
          if (lifecycle === "mount") propRoot.render(tree(duplicate));
          await Promise.resolve();
          await Promise.resolve();
        });
        const ambiguous = target.querySelector("section");
        await React.act(async () => propRoot.render(tree(safe)));
        const recovered = target.querySelector("section");
        assert.notEqual(recovered, ambiguous, context + "/recovery reset");
        await React.act(async () => recovered.querySelector("button").click());
        const input = recovered.querySelector("input");
        input.value = "typed";
        await React.act(async () => propRoot.render(tree([
          { id: "b", label: "Beta renamed" }, { id: "a", label: "Alpha renamed" },
        ])));
        assert.equal(target.querySelector("section"), recovered, context + "/safe surface");
        assert.equal(target.querySelector("input"), input, context + "/safe input");
        assert.equal(input.value, "typed", context + "/safe value");
        assert.equal(recovered.querySelector("button").textContent, "Local: 1", context + "/safe state");
        await React.act(async () => propRoot.render(tree(duplicate)));
        const ambiguousAgain = target.querySelector("section");
        assert.notEqual(ambiguousAgain, recovered, context + "/duplicate reset");
        await React.act(async () => propRoot.render(tree(safe)));
        assert.notEqual(target.querySelector("section"), ambiguousAgain, context + "/second recovery reset");
        assert.deepEqual(recoverableErrors, [], context);
      } catch (error) {
        propFallbackFailures.push({ context, message: error.message });
      } finally {
        await React.act(async () => propRoot?.unmount());
        target.remove();
      }
    }
  }
  assert.deepEqual(propFallbackFailures, []);
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  const StaticBindings = createCompiledComponentWithFeatures({
    displayName: "CompatibilityStaticBindings",
    initialize: () => [8, "draft", "safe", true],
    render(_props, state) {
      return React.createElement(
        "div",
        null,
        React.createElement(
          "button",
          {
            onClick: () => {
              state[0].set(24);
              state[1].set("compiled");
              state[2].set("fast");
              state[3].set(false);
            },
          },
          "Update bindings",
        ),
        React.createElement("div", { "data-bar": true, style: { width: 8 } }),
        React.createElement("textarea", {
          "aria-label": "Note",
          onChange: () => {},
          value: state[1].get(),
        }),
        React.createElement(
          "select",
          { "aria-label": "Mode", onChange: () => {}, value: state[2].get() },
          React.createElement("option", { value: "safe" }, "Safe"),
          React.createElement("option", { value: "fast" }, "Fast"),
        ),
        React.createElement("input", {
          "aria-label": "Enabled",
          checked: state[3].get(),
          readOnly: true,
          type: "checkbox",
        }),
      );
    },
    bindings: [
      {
        kind: "style",
        path: [1],
        dependencies: [0],
        name: "width",
        read: (_props, state) => state[0].get(),
      },
      {
        kind: "attribute",
        path: [2],
        dependencies: [1],
        name: "value",
        read: (_props, state) => state[1].get(),
      },
      {
        kind: "attribute",
        path: [3],
        dependencies: [2],
        name: "value",
        read: (_props, state) => state[2].get(),
      },
      {
        kind: "attribute",
        path: [4],
        dependencies: [3],
        name: "checked",
        read: (_props, state) => state[3].get(),
      },
    ],
  }, []);

  const staticContainer = document.createElement("div");
  document.body.append(staticContainer);
  const staticRoot = createRoot(staticContainer);
  flushSync(() => staticRoot.render(React.createElement(StaticBindings)));
  const textarea = staticContainer.querySelector("textarea");
  textarea.focus();
  textarea.setSelectionRange(1, 3);
  staticContainer.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(staticContainer.querySelector("[data-bar]").style.width, "24px");
  assert.equal(textarea.value, "compiled");
  assert.equal(textarea.selectionStart, 1);
  assert.equal(textarea.selectionEnd, 3);
  assert.equal(staticContainer.querySelector("select").value, "fast");
  assert.equal(staticContainer.querySelector('input[type="checkbox"]').checked, false);
  flushSync(() => staticRoot.unmount());

  let conditionalExecutions = 0;
  const ConditionalBlocks = createCompiledComponent({
    displayName: "CompatibilityConditionalBlocks",
    initialize: () => [false, 0],
    render(_props, state, blocks) {
      conditionalExecutions += 1;
      return React.createElement(
        "section",
        null,
        React.createElement(
          "button",
          { onClick: () => state[0].set((value) => !value) },
          "Toggle branch",
        ),
        React.createElement(blocks.Conditional, {
          id: 0,
          render: () =>
            state[0].get()
              ? React.createElement(
                  "strong",
                  { "data-branch": "enabled" },
                  "Enabled ",
                  state[1].get(),
                )
              : React.createElement(
                  "span",
                  { "data-branch": "disabled" },
                  "Disabled ",
                  state[1].get(),
                ),
        }),
        React.createElement("output", null, state[1].get()),
        React.createElement(
          "button",
          { onClick: () => state[1].set((value) => Number(value) + 1) },
          "Increment",
        ),
      );
    },
    bindings: [
      { kind: "block", id: 0, dependencies: [0, 1] },
      {
        kind: "text",
        path: [1],
        dependencies: [1],
        read: (_props, state) => state[1].get(),
      },
    ],
  });

  const conditionalContainer = document.createElement("div");
  document.body.append(conditionalContainer);
  const conditionalRoot = createRoot(conditionalContainer);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  flushSync(() => conditionalRoot.render(React.createElement(ConditionalBlocks)));
  const initialConditionalExecutions = conditionalExecutions;
  await React.act(async () => conditionalContainer.querySelectorAll("button")[0].click());
  assert.equal(
    conditionalContainer.querySelector("[data-branch='enabled']").textContent,
    "Enabled 0",
  );
  await React.act(async () => conditionalContainer.querySelectorAll("button")[1].click());
  assert.equal(
    conditionalContainer.querySelector("[data-branch='enabled']").textContent,
    "Enabled 1",
  );
  assert.equal(conditionalContainer.querySelector("output").textContent, "1");
  assert.equal(conditionalExecutions, initialConditionalExecutions);
  await React.act(async () => conditionalRoot.unmount());
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;

  let hostConditionalExecutions = 0;
  const HostConditionalBlocks = createCompiledComponent({
    displayName: "CompatibilityHostConditionalBlocks",
    initialize: () => [true, 0],
    render(_props, state, blocks) {
      hostConditionalExecutions += 1;
      return React.createElement(
        "section",
        null,
        React.createElement(
          "button",
          { "data-increment": true, onClick: () => state[1].set((value) => Number(value) + 1) },
          "Increment branch",
        ),
        React.createElement(
          "button",
          { "data-toggle": true, onClick: () => state[0].set((value) => !value) },
          "Toggle branch",
        ),
        React.createElement(blocks.HostConditional, {
          id: 0,
          render: () =>
            React.createElement(
              "div",
              { "data-slot": true },
              state[0].get()
                ? React.createElement("strong", { "data-branch": "enabled" }, "Enabled ", state[1].get())
                : React.createElement("span", { "data-branch": "disabled" }, "Disabled ", state[1].get()),
            ),
          test: () => state[0].get(),
          truthy: {
            create: () => ({
              kind: "element",
              tag: "strong",
              attributes: [{ name: "data-branch", value: "enabled" }],
              styles: [],
              children: [["Enabled ", state[1].get()]],
            }),
            bindings: [{ kind: "text", path: [], read: () => ["Enabled ", state[1].get()] }],
          },
          falsy: {
            create: () => ({
              kind: "element",
              tag: "span",
              attributes: [{ name: "data-branch", value: "disabled" }],
              styles: [],
              children: [["Disabled ", state[1].get()]],
            }),
            bindings: [{ kind: "text", path: [], read: () => ["Disabled ", state[1].get()] }],
          },
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0, 1] }],
  });
  const hostConditionalContainer = document.createElement("div");
  document.body.append(hostConditionalContainer);
  const hostConditionalRoot = createRoot(hostConditionalContainer);
  flushSync(() => hostConditionalRoot.render(React.createElement(HostConditionalBlocks)));
  const initialHostConditionalExecutions = hostConditionalExecutions;
  const initialHostBranch = hostConditionalContainer.querySelector("[data-branch='enabled']");
  hostConditionalContainer.querySelector("[data-increment]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(hostConditionalContainer.querySelector("[data-branch='enabled']"), initialHostBranch);
  assert.equal(initialHostBranch.textContent, "Enabled 1");
  hostConditionalContainer.querySelector("[data-toggle]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    hostConditionalContainer.querySelector("[data-branch='disabled']").textContent,
    "Disabled 1",
  );
  assert.equal(hostConditionalExecutions, initialHostConditionalExecutions);
  flushSync(() => hostConditionalRoot.unmount());

  let recursiveHostExecutions = 0;
  const RecursiveHostBlocks = createCompiledComponent({
    displayName: "CompatibilityRecursiveHostBlocks",
    initialize: () => [true, false, [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }]],
    render(_props, state, blocks) {
      recursiveHostExecutions += 1;
      const readyBranch = {
        create: () => ({ kind: "element", tag: "strong", attributes: [], styles: [], children: ["Ready"] }),
        bindings: [],
      };
      const items = () => state[2].get();
      const outerBranch = {
        create: () => ({
          kind: "element",
          tag: "article",
          attributes: [],
          styles: [],
          children: [
            {
              kind: "element",
              tag: "div",
              attributes: [],
              styles: [],
              children: [state[1].get() ? readyBranch.create() : null],
              block: {
                kind: "conditional-ranges",
                id: 1,
                ranges: [{ before: 0, test: () => state[1].get(), logical: true, truthy: readyBranch }],
                trailing: 0,
              },
            },
            {
              kind: "element",
              tag: "ul",
              attributes: [],
              styles: [],
              children: [items().map((item) => ({ kind: "element", tag: "li", attributes: [{ name: "data-key", value: item.id }], styles: [], children: [item.label] }))],
              block: {
                kind: "keyed-ranges",
                id: 2,
                ranges: [{
                  before: 0,
                  items,
                  rowKey: (item) => item.id,
                  create: (item) => ({ kind: "element", tag: "li", attributes: [{ name: "data-key", value: item.id }], styles: [], children: [item.label] }),
                  bindings: [{ kind: "text", path: [], read: (item) => item.label }],
                }],
                trailing: 0,
              },
            },
          ],
        }),
        bindings: [],
      };
      return React.createElement(
        "section",
        null,
        React.createElement("button", {
          "data-recursive-update": true,
          onClick: () => {
            state[1].set((value) => !value);
            state[2].set((value) => [...value].reverse());
          },
        }, "Update recursive blocks"),
        React.createElement(blocks.HostConditional, {
          id: 0,
          render: () => React.createElement(
            "div",
            null,
            React.createElement(
              "article",
              null,
              React.createElement("div", null, state[1].get() ? React.createElement("strong", null, "Ready") : null),
              React.createElement("ul", null, ...items().map((item) => React.createElement("li", { key: item.id, "data-key": item.id }, item.label))),
            ),
          ),
          test: () => state[0].get(),
          truthy: outerBranch,
        }),
      );
    },
    bindings: [
      { kind: "block", id: 0, dependencies: [0] },
      { kind: "block", id: 1, parent: 0, dependencies: [1] },
      { kind: "block", id: 2, parent: 0, dependencies: [2] },
    ],
  });
  const recursiveHostContainer = document.createElement("div");
  document.body.append(recursiveHostContainer);
  const recursiveHostRoot = createRoot(recursiveHostContainer);
  flushSync(() => recursiveHostRoot.render(React.createElement(RecursiveHostBlocks)));
  const initialRecursiveHostExecutions = recursiveHostExecutions;
  const initialRecursiveArticle = recursiveHostContainer.querySelector("article");
  const initialRecursiveRows = Object.fromEntries(
    [...recursiveHostContainer.querySelectorAll("[data-key]")].map((row) => [row.getAttribute("data-key"), row]),
  );
  recursiveHostContainer.querySelector("[data-recursive-update]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(recursiveHostContainer.querySelector("strong").textContent, "Ready");
  assert.deepEqual(
    [...recursiveHostContainer.querySelectorAll("[data-key]")].map((row) => row.getAttribute("data-key")),
    ["b", "a"],
  );
  assert.equal(recursiveHostContainer.querySelector("article"), initialRecursiveArticle);
  assert.equal(recursiveHostContainer.querySelector('[data-key="a"]'), initialRecursiveRows.a);
  assert.equal(recursiveHostContainer.querySelector('[data-key="b"]'), initialRecursiveRows.b);
  assert.equal(recursiveHostExecutions, initialRecursiveHostExecutions);
  flushSync(() => recursiveHostRoot.unmount());

  let mixedRangeExecutions = 0;
  const MixedRanges = createCompiledComponent({
    displayName: "CompatibilityMixedRanges",
    initialize: () => [{ title: "Header", accent: false, loading: false, error: false, items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] }],
    render(_props, state, blocks) {
      mixedRangeExecutions += 1;
      const model = () => state[0].get();
      const loadingBranch = {
        create: () => ({ kind: "element", tag: "p", attributes: [{ name: "data-loading", value: true }], styles: [], children: ["Loading"] }),
        bindings: [],
      };
      const errorBranch = {
        create: () => ({ kind: "element", tag: "strong", attributes: [{ name: "data-status", value: "error" }], styles: [], children: ["Error"] }),
        bindings: [],
      };
      const readyBranch = {
        create: () => ({ kind: "element", tag: "span", attributes: [{ name: "data-status", value: "ready" }], styles: [], children: ["Ready"] }),
        bindings: [],
      };
      const rowDescriptor = (item, index) => ({
        kind: "element",
        tag: "article",
        attributes: [{ name: "data-mixed-key", value: item.id }, { name: "data-index", value: index }],
        styles: [],
        children: [item.label],
      });
      const mixedBlock = () => ({
        kind: "mixed-ranges",
        id: 0,
        ranges: [
          { kind: "conditional", before: 1, test: () => model().loading, logical: true, truthy: loadingBranch },
          {
            kind: "keyed",
            before: 1,
            items: () => model().items,
            rowKey: (item) => item.id,
            create: rowDescriptor,
            bindings: [
              { kind: "attribute", path: [], name: "data-index", read: (_item, index) => index },
              { kind: "text", path: [], read: (item) => item.label },
            ],
          },
          { kind: "conditional", before: 0, test: () => model().error, truthy: errorBranch, falsy: readyBranch },
        ],
        trailing: 1,
        bindings: [
          { kind: "text", segment: 0, sibling: 0, path: [], read: () => model().title },
          { kind: "attribute", segment: 0, sibling: 0, path: [], name: "className", read: () => model().accent ? "accent" : "plain" },
          { kind: "text", segment: 1, sibling: 0, path: [], read: () => ["Rows ", model().items.length] },
          { kind: "attribute", segment: 1, sibling: 0, path: [], name: "data-count", read: () => model().items.length },
          { kind: "text", segment: 3, sibling: 0, path: [], read: () => model().error ? "Blocked" : "Ready" },
          { kind: "style", segment: 3, sibling: 0, path: [], name: "width", read: () => model().accent ? 24 : 12 },
        ],
      });
      const create = () => ({
        kind: "element",
        tag: "div",
        attributes: [{ name: "data-mixed-ranges", value: true }],
        styles: [],
        children: [
          { kind: "element", tag: "header", attributes: [{ name: "className", value: model().accent ? "accent" : "plain" }], styles: [], children: [model().title] },
          ...(model().loading ? [loadingBranch.create()] : []),
          { kind: "element", tag: "i", attributes: [{ name: "data-count", value: model().items.length }], styles: [], children: ["Rows ", model().items.length] },
          ...model().items.map(rowDescriptor),
          model().error ? errorBranch.create() : readyBranch.create(),
          { kind: "element", tag: "footer", attributes: [], styles: [{ name: "width", value: model().accent ? 24 : 12 }], children: [model().error ? "Blocked" : "Ready"] },
        ],
        block: mixedBlock(),
      });
      return React.createElement(
        "section",
        null,
        React.createElement("button", {
          "data-mixed-update": true,
          onClick: () => state[0].set((current) => ({
            title: "Updated header",
            accent: true,
            loading: true,
            error: true,
            items: [{ ...current.items[1], label: "Beta updated" }, current.items[0]],
          })),
        }, "Update mixed ranges"),
        React.createElement(blocks.MixedRanges, {
          id: 0,
          create,
          render: () => React.createElement(
            "div",
            { "data-mixed-ranges": true },
            React.createElement("header", { className: model().accent ? "accent" : "plain" }, model().title),
            model().loading ? React.createElement("p", { "data-loading": true }, "Loading") : null,
            React.createElement("i", { "data-count": model().items.length }, "Rows ", model().items.length),
            ...model().items.map((item, index) => React.createElement("article", { key: item.id, "data-mixed-key": item.id, "data-index": index }, item.label)),
            model().error
              ? React.createElement("strong", { "data-status": "error" }, "Error")
              : React.createElement("span", { "data-status": "ready" }, "Ready"),
            React.createElement("footer", { style: { width: model().accent ? 24 : 12 } }, model().error ? "Blocked" : "Ready"),
          ),
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const mixedRangeContainer = document.createElement("div");
  document.body.append(mixedRangeContainer);
  const mixedRangeRoot = createRoot(mixedRangeContainer);
  flushSync(() => mixedRangeRoot.render(React.createElement(MixedRanges)));
  const initialMixedRangeExecutions = mixedRangeExecutions;
  const originalMixedA = mixedRangeContainer.querySelector('[data-mixed-key="a"]');
  const originalMixedHeader = mixedRangeContainer.querySelector("header");
  mixedRangeContainer.querySelector("[data-mixed-update]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...mixedRangeContainer.querySelectorAll("[data-mixed-key]")].map((row) => row.getAttribute("data-mixed-key")),
    ["b", "a"],
  );
  assert.equal(mixedRangeContainer.querySelector('[data-mixed-key="a"]'), originalMixedA);
  assert.equal(mixedRangeContainer.querySelector("header"), originalMixedHeader);
  assert.equal(originalMixedHeader.textContent, "Updated header");
  assert.equal(originalMixedHeader.getAttribute("class"), "accent");
  assert.equal(mixedRangeContainer.querySelector("i").textContent, "Rows 2");
  assert.equal(mixedRangeContainer.querySelector("i").getAttribute("data-count"), "2");
  assert.equal(mixedRangeContainer.querySelector("footer").textContent, "Blocked");
  assert.equal(mixedRangeContainer.querySelector("footer").style.width, "24px");
  assert.equal(mixedRangeContainer.querySelector('[data-mixed-key="b"]').textContent, "Beta updated");
  assert.equal(mixedRangeContainer.querySelector("[data-loading]").textContent, "Loading");
  assert.equal(mixedRangeContainer.querySelector('[data-status="error"]').textContent, "Error");
  assert.equal(mixedRangeExecutions, initialMixedRangeExecutions);
  flushSync(() => mixedRangeRoot.unmount());

  let setMixedFallbackModel = () => undefined;
  function MixedFallbackCounter() {
    const [count, setCount] = React.useState(0);
    return React.createElement(
      "button",
      { "data-mixed-local-counter": true, onClick: () => setCount((value) => value + 1) },
      "Local: " + count,
    );
  }
  const MixedFallback = createCompiledComponent({
    displayName: "CompatibilityMixedFallback",
    initialize: () => [{ loading: false, items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] }],
    render(_props, state, blocks) {
      const model = () => state[0].get();
      setMixedFallbackModel = (next) => state[0].set(next);
      const loadingBranch = {
        create: () => ({ kind: "element", tag: "p", attributes: [], styles: [], children: ["Loading"] }),
        bindings: [],
      };
      const rowDescriptor = (item) => ({
        kind: "element",
        tag: "article",
        attributes: [{ name: "data-fallback-key", value: item.id }],
        styles: [],
        children: [item.label],
      });
      const create = () => ({
        kind: "element",
        tag: "section",
        attributes: [{ name: "data-mixed-fallback", value: true }],
        styles: [],
        children: [
          { kind: "element", tag: "aside", attributes: [], styles: [], children: [] },
          ...(model().loading ? [loadingBranch.create()] : []),
          { kind: "element", tag: "i", attributes: [], styles: [], children: ["Rows: " + model().items.length] },
          ...model().items.map(rowDescriptor),
        ],
        block: {
          kind: "mixed-ranges",
          id: 0,
          ranges: [
            { kind: "conditional", before: 1, test: () => model().loading, logical: true, truthy: loadingBranch },
            {
              kind: "keyed",
              before: 1,
              items: () => model().items,
              rowKey: (item) => item.id,
              create: rowDescriptor,
              bindings: [{ kind: "text", path: [], read: (item) => item.label }],
            },
          ],
          trailing: 0,
          bindings: [],
        },
      });
      return React.createElement(blocks.MixedRanges, {
        id: 0,
        create,
        render: () => React.createElement(
          "section",
          { "data-mixed-fallback": true },
          React.createElement(
            "aside",
            null,
            React.createElement(MixedFallbackCounter),
            React.createElement("input", { "aria-label": "Mixed draft", defaultValue: "draft" }),
          ),
          model().loading ? React.createElement("p", null, "Loading") : null,
          React.createElement("i", null, "Rows: " + model().items.length),
          ...model().items.map((item) =>
            React.createElement("article", { key: item.id, "data-fallback-key": item.id }, item.label),
          ),
        ),
      });
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const mixedFallbackContainer = document.createElement("div");
  document.body.append(mixedFallbackContainer);
  const mixedFallbackRoot = createRoot(mixedFallbackContainer);
  let mixedFallbackOwner;
  flushSync(() => mixedFallbackRoot.render(React.createElement(MixedFallback, {
    ref: (instance) => { if (instance) mixedFallbackOwner = instance; },
  })));
  await Promise.resolve();
  await Promise.resolve();
  const updateMixedFallback = async (model) => {
    setMixedFallbackModel(model);
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync(() => {});
  };
  const mixedFallbackSurface = mixedFallbackContainer.querySelector("[data-mixed-fallback]");
  const mixedFallbackInput = mixedFallbackContainer.querySelector("[aria-label='Mixed draft']");
  flushSync(() => mixedFallbackContainer.querySelector("[data-mixed-local-counter]").click());
  mixedFallbackInput.value = "typed";
  mixedFallbackInput.focus();
  mixedFallbackInput.setSelectionRange(1, 4, "backward");
  const mixedFallbackListener = mixedFallbackOwner.blockRefreshListeners.get(0);
  await updateMixedFallback({ loading: true, items: [{ id: "b", label: "Beta updated" }, { id: "a", label: "Alpha updated" }] });
  assert.equal(mixedFallbackOwner.blockRefreshListeners.get(0), mixedFallbackListener);
  assert.equal(mixedFallbackContainer.querySelector("[data-mixed-fallback]"), mixedFallbackSurface);
  assert.equal(mixedFallbackContainer.querySelector("[aria-label='Mixed draft']"), mixedFallbackInput);
  assert.equal(mixedFallbackInput.value, "typed");
  assert.equal(mixedFallbackContainer.querySelector("[data-mixed-local-counter]").textContent, "Local: 1");
  assert.equal(document.activeElement, mixedFallbackInput);
  assert.deepEqual(
    [mixedFallbackInput.selectionStart, mixedFallbackInput.selectionEnd, mixedFallbackInput.selectionDirection],
    [1, 4, "backward"],
  );
  await updateMixedFallback({ loading: false, items: [{ id: "duplicate", label: "One" }, { id: "duplicate", label: "Two" }] });
  assert.notEqual(mixedFallbackContainer.querySelector("[aria-label='Mixed draft']"), mixedFallbackInput);
  await updateMixedFallback({ loading: false, items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] });
  const recoveredMixedInput = mixedFallbackContainer.querySelector("[aria-label='Mixed draft']");
  recoveredMixedInput.value = "recovered";
  await updateMixedFallback({ loading: true, items: [{ id: "b", label: "Beta final" }, { id: "a", label: "Alpha final" }] });
  assert.equal(mixedFallbackContainer.querySelector("[aria-label='Mixed draft']"), recoveredMixedInput);
  assert.equal(recoveredMixedInput.value, "recovered");
  flushSync(() => mixedFallbackRoot.unmount());

  let conditionalRangeExecutions = 0;
  const ConditionalRanges = createCompiledComponent({
    displayName: "CompatibilityConditionalRanges",
    initialize: () => [false, true, 0],
    render(_props, state, blocks) {
      conditionalRangeExecutions += 1;
      const branch = (tag, slot, label) => ({
        create: () => ({
          kind: "element",
          tag,
          attributes: [{ name: "data-slot", value: slot }],
          styles: [],
          children: [[label, " ", state[2].get()]],
        }),
        bindings: [
          { kind: "text", path: [], read: () => [label, " ", state[2].get()] },
        ],
      });
      return React.createElement(blocks.ConditionalRanges, {
        id: 0,
        ranges: [
          {
            before: 3,
            logical: true,
            test: () => state[0].get(),
            truthy: branch("p", "loading", "Loading"),
          },
          {
            before: 1,
            test: () => state[1].get(),
            truthy: branch("strong", "status", "Enabled"),
            falsy: branch("span", "status", "Disabled"),
          },
        ],
        trailing: 1,
        render: () =>
          React.createElement(
            "section",
            { "data-count": state[2].get(), "data-owner": "conditional-ranges" },
            React.createElement("header", { "data-static": "header" }, "Header"),
            React.createElement(
              "button",
              { "data-increment": true, onClick: () => state[2].set((value) => Number(value) + 1) },
              "Increment",
            ),
            React.createElement(
              "button",
              { "data-toggle-loading": true, onClick: () => state[0].set((value) => !value) },
              "Toggle loading",
            ),
            state[0].get()
              ? React.createElement("p", { "data-slot": "loading" }, "Loading ", state[2].get())
              : null,
            React.createElement("div", { "data-static": "divider" }, "Divider"),
            state[1].get()
              ? React.createElement("strong", { "data-slot": "status" }, "Enabled ", state[2].get())
              : React.createElement("span", { "data-slot": "status" }, "Disabled ", state[2].get()),
            React.createElement("footer", { "data-static": "footer", ref: blocks.target(0) }, "Count ", state[2].get()),
          ),
      });
    },
    bindings: [
      {
        kind: "attribute",
        path: [],
        dependencies: [2],
        name: "data-count",
        read: (_props, state) => state[2].get(),
      },
      {
        kind: "text",
        path: [5],
        target: 0,
        dependencies: [2],
        read: (_props, state) => ["Count ", state[2].get()],
      },
      { kind: "block", id: 0, dependencies: [0, 1, 2] },
    ],
  });
  const conditionalRangesContainer = document.createElement("div");
  document.body.append(conditionalRangesContainer);
  const conditionalRangesRoot = createRoot(conditionalRangesContainer);
  flushSync(() => conditionalRangesRoot.render(React.createElement(ConditionalRanges)));
  const conditionalRangesHost = conditionalRangesContainer.firstElementChild;
  const conditionalRangesHeader = conditionalRangesContainer.querySelector("[data-static='header']");
  const conditionalRangesStatus = conditionalRangesContainer.querySelector("[data-slot='status']");
  const initialConditionalRangeExecutions = conditionalRangeExecutions;
  conditionalRangesContainer.querySelector("[data-increment]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(conditionalRangesContainer.firstElementChild, conditionalRangesHost);
  assert.equal(conditionalRangesContainer.firstElementChild.dataset.count, "1");
  assert.equal(conditionalRangesContainer.querySelector("[data-static='header']"), conditionalRangesHeader);
  assert.equal(conditionalRangesContainer.querySelector("[data-slot='status']"), conditionalRangesStatus);
  assert.equal(conditionalRangesStatus.textContent, "Enabled 1");
  assert.equal(conditionalRangesContainer.querySelector("[data-static='footer']").textContent, "Count 1");
  conditionalRangesContainer.querySelector("[data-toggle-loading]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(conditionalRangesContainer.querySelector("[data-slot='loading']").textContent, "Loading 1");
  assert.equal(conditionalRangesContainer.firstElementChild, conditionalRangesHost);
  assert.equal(conditionalRangeExecutions, initialConditionalRangeExecutions);
  flushSync(() => conditionalRangesRoot.unmount());

  const explicitListContainer = document.createElement("div");
  document.body.append(explicitListContainer);
  const explicitListRoot = createRoot(explicitListContainer);
  flushSync(() =>
    explicitListRoot.render(
      React.createElement(
        "ul",
        null,
        React.createElement(List, {
          each: [{ id: "a", label: "Alpha" }],
          by: (item) => item.id,
          children: (item) => React.createElement("li", null, item.label),
        }),
      ),
    ),
  );
  assert.equal(explicitListContainer.textContent, "Alpha");
  flushSync(() => explicitListRoot.unmount());

  let keyedExecutions = 0;
  const KeyedBlocks = createCompiledComponent({
    displayName: "CompatibilityKeyedBlocks",
    initialize: () => [[{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }]],
    render(_props, state, blocks) {
      keyedExecutions += 1;
      return React.createElement(
        "section",
        null,
        React.createElement(
          "button",
          { onClick: () => state[0].set((value) => [...value].reverse()) },
          "Reverse",
        ),
        React.createElement(
          "ul",
          null,
          React.createElement(blocks.KeyedList, {
            id: 0,
            render: () =>
              state[0].get().map((item) =>
                React.createElement("li", { key: item.id, "data-key": item.id }, item.label),
              ),
          }),
        ),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const keyedContainer = document.createElement("div");
  document.body.append(keyedContainer);
  const keyedRoot = createRoot(keyedContainer);
  flushSync(() => keyedRoot.render(React.createElement(KeyedBlocks)));
  const initialKeyedExecutions = keyedExecutions;
  const originalAlpha = keyedContainer.querySelector("[data-key='a']");
  keyedContainer.querySelector("button").click();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync(() => {});
  assert.deepEqual(
    [...keyedContainer.querySelectorAll("li")].map((row) => row.getAttribute("data-key")),
    ["b", "a"],
  );
  assert.equal(keyedContainer.querySelector("[data-key='a']"), originalAlpha);
  assert.equal(keyedExecutions, initialKeyedExecutions);
  flushSync(() => keyedRoot.unmount());

  let keyedRowExecutions = 0;
  const KeyedRows = createCompiledComponent({
    displayName: "CompatibilityKeyedRows",
    initialize: () => [["a", "b", "c", "d"]],
    render(_props, state, blocks) {
      keyedRowExecutions += 1;
      const items = () => state[0].get();
      return React.createElement(
        "section",
        null,
        React.createElement(
          "button",
          { onClick: () => state[0].set((value) => [value[3], value[0], value[1], value[2]]) },
          "Rotate",
        ),
        React.createElement(blocks.KeyedRows, {
          id: 0,
          collectionDependency: 0,
          dependencies: [0],
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ol",
              null,
              items().map((item) =>
                React.createElement("li", { key: item, "data-key": item }, item.toUpperCase()),
              ),
            ),
          items,
          rowKey: (item) => item,
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item }],
            styles: [],
            children: [item.toUpperCase()],
          }),
          bindings: [
            { kind: "text", path: [], read: (item) => [item.toUpperCase()] },
          ],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const keyedRowsContainer = document.createElement("div");
  document.body.append(keyedRowsContainer);
  const keyedRowsRoot = createRoot(keyedRowsContainer);
  flushSync(() => keyedRowsRoot.render(React.createElement(KeyedRows)));
  const initialKeyedRowExecutions = keyedRowExecutions;
  const originalA = keyedRowsContainer.querySelector("[data-key='a']");
  const keyedRowsList = keyedRowsContainer.querySelector("ol");
  const originalInsertBefore = keyedRowsList.insertBefore.bind(keyedRowsList);
  let keyedRowMoves = 0;
  keyedRowsList.insertBefore = (node, anchor) => {
    if (node.parentNode === keyedRowsList) keyedRowMoves += 1;
    return originalInsertBefore(node, anchor);
  };
  keyedRowsContainer.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...keyedRowsContainer.querySelectorAll("li")].map((row) => row.getAttribute("data-key")),
    ["d", "a", "b", "c"],
  );
  assert.equal(keyedRowsContainer.querySelector("[data-key='a']"), originalA);
  assert.equal(keyedRowMoves, 1);
  assert.equal(keyedRowExecutions, initialKeyedRowExecutions);
  flushSync(() => keyedRowsRoot.unmount());

  let keyedHostRowExecutions = 0;
  const KeyedHostRows = createCompiledComponent({
    displayName: "CompatibilityKeyedHostRows",
    initialize: () => [[
      { id: "a", label: "Alpha", done: false, detail: false },
      { id: "b", label: "Beta", done: true, detail: true },
      { id: "c", label: "Gamma", done: false, detail: true },
    ]],
    render(_props, state, blocks) {
      keyedHostRowExecutions += 1;
      const items = () => state[0].get();
      const descriptor = (item, index) => {
        const detailBranch = {
          create: () => ({ kind: "element", tag: "small", attributes: [], styles: [], children: [item.label, " detail"] }),
          bindings: [{ kind: "text", path: [], read: () => [item.label, " detail"] }],
        };
        const doneBranch = {
          create: () => ({
            kind: "element",
            tag: "article",
            attributes: [],
            styles: [],
            children: [
              { kind: "element", tag: "strong", attributes: [], styles: [], children: [item.label, " done"] },
              {
                kind: "element",
                tag: "div",
                attributes: [],
                styles: [],
                children: [item.detail ? detailBranch.create() : null],
                block: {
                  kind: "conditional-ranges",
                  id: 2,
                  ranges: [{ before: 0, test: () => item.detail, logical: true, truthy: detailBranch }],
                  trailing: 0,
                },
              },
            ],
          }),
          bindings: [{ kind: "text", path: [0], read: () => [item.label, " done"] }],
        };
        const openBranch = {
          create: () => ({ kind: "element", tag: "aside", attributes: [], styles: [], children: [item.label, " open"] }),
          bindings: [{ kind: "text", path: [], read: () => [item.label, " open"] }],
        };
        return {
          kind: "element",
          tag: "li",
          attributes: [{ name: "data-key", value: item.id }, { name: "data-index", value: index }],
          styles: [],
          children: [
            { kind: "element", tag: "span", attributes: [], styles: [], children: [item.label] },
            {
              kind: "element",
              tag: "div",
              attributes: [{ name: "data-status", value: "" }],
              styles: [],
              children: [
                { kind: "element", tag: "i", attributes: [], styles: [], children: ["State"] },
                item.done ? doneBranch.create() : openBranch.create(),
                { kind: "element", tag: "b", attributes: [], styles: [], children: ["Prepared"] },
              ],
              block: {
                kind: "conditional-ranges",
                id: 1,
                ranges: [{ before: 1, test: () => item.done, truthy: doneBranch, falsy: openBranch }],
                trailing: 1,
              },
            },
          ],
        };
      };
      const row = (item, index) => React.createElement(
        "li",
        { key: item.id, "data-key": item.id, "data-index": index },
        React.createElement("span", null, item.label),
        React.createElement(
          "div",
          { "data-status": true },
          React.createElement("i", null, "State"),
          item.done
            ? React.createElement(
                "article",
                null,
                React.createElement("strong", null, item.label, " done"),
                React.createElement("div", null, item.detail ? React.createElement("small", null, item.label, " detail") : null),
              )
            : React.createElement("aside", null, item.label, " open"),
          React.createElement("b", null, "Prepared"),
        ),
      );
      return React.createElement(
        "section",
        null,
        React.createElement("button", {
          "data-keyed-host-update": true,
          onClick: () => state[0].set((current) => {
            const [a, b, c] = current;
            return [{ ...c, done: true }, a, { ...b, label: "Beta newest", detail: false }];
          }),
        }, "Update keyed host rows"),
        React.createElement(blocks.KeyedRows, {
          id: 0,
          hostBlocks: true,
          items,
          rowKey: (item) => item.id,
          create: descriptor,
          bindings: [
            { kind: "attribute", path: [], name: "data-index", read: (_item, index) => index },
            { kind: "text", path: [0], read: (item) => [item.label] },
          ],
          render: () => React.createElement("ul", null, ...items().map(row)),
        }),
      );
    },
    bindings: [
      { kind: "block", id: 0, dependencies: [0] },
      { kind: "block", id: 1, parent: 0, dependencies: [] },
      { kind: "block", id: 2, parent: 1, dependencies: [] },
    ],
  });
  const keyedHostContainer = document.createElement("div");
  document.body.append(keyedHostContainer);
  const keyedHostRoot = createRoot(keyedHostContainer);
  flushSync(() => keyedHostRoot.render(React.createElement(KeyedHostRows)));
  const initialKeyedHostExecutions = keyedHostRowExecutions;
  const originalKeyedHostB = keyedHostContainer.querySelector('[data-key="b"]');
  const originalKeyedHostBArticle = originalKeyedHostB.querySelector("article");
  const originalKeyedHostBStatic = originalKeyedHostB.querySelector("i");
  keyedHostContainer.querySelector("[data-keyed-host-update]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...keyedHostContainer.querySelectorAll("li")].map((row) => row.getAttribute("data-key")),
    ["c", "a", "b"],
  );
  assert.equal(keyedHostContainer.querySelector('[data-key="b"]'), originalKeyedHostB);
  assert.equal(keyedHostContainer.querySelector('[data-key="b"] article'), originalKeyedHostBArticle);
  assert.equal(keyedHostContainer.querySelector('[data-key="b"] i'), originalKeyedHostBStatic);
  assert.equal(keyedHostContainer.querySelector('[data-key="b"] strong').textContent, "Beta newest done");
  assert.equal(keyedHostContainer.querySelector('[data-key="b"] small'), null);
  assert.equal(keyedHostContainer.querySelector('[data-key="c"] article').textContent, "Gamma doneGamma detail");
  assert.equal(keyedHostRowExecutions, initialKeyedHostExecutions);
  flushSync(() => keyedHostRoot.unmount());

  let nestedKeyedExecutions = 0;
  const NestedKeyedRows = createCompiledComponent({
    displayName: "CompatibilityNestedKeyedRows",
    initialize: () => [[
      { id: "a", name: "Alpha", tasks: [{ id: "a1", title: "Design", tags: [{ id: "a1x", label: "Idea" }] }, { id: "a2", title: "Build", tags: [{ id: "a2x", label: "Ready" }] }] },
      { id: "b", name: "Beta", tasks: [{ id: "b1", title: "Test", tags: [{ id: "b1x", label: "Check" }] }, { id: "b2", title: "Ship", tags: [{ id: "b2x", label: "Next" }, { id: "b2y", label: "Now" }] }] },
    ]],
    render(_props, state, blocks) {
      nestedKeyedExecutions += 1;
      const projects = () => state[0].get();
      const tagDescriptor = (tag, index) => ({
        kind: "element",
        tag: "li",
        attributes: [{ name: "data-tag", value: tag.id }, { name: "data-index", value: index }],
        styles: [],
        children: [tag.label],
      });
      const taskDescriptor = (task, index) => ({
        kind: "element",
        tag: "li",
        attributes: [{ name: "data-task", value: task.id }, { name: "data-index", value: index }],
        styles: [],
        children: [
          { kind: "element", tag: "span", attributes: [], styles: [], children: [task.title] },
          {
            kind: "element",
            tag: "ul",
            attributes: [],
            styles: [],
            children: [
              { kind: "element", tag: "i", attributes: [], styles: [], children: ["Tags"] },
              ...task.tags.map(tagDescriptor),
              { kind: "element", tag: "b", attributes: [], styles: [], children: ["End tags"] },
            ],
            block: {
              kind: "keyed-ranges",
              id: 2,
              ranges: [{
                before: 1,
                items: () => task.tags,
                rowKey: (tag) => tag.id,
                create: tagDescriptor,
                bindings: [
                  { kind: "attribute", path: [], name: "data-index", read: (_tag, tagIndex) => tagIndex },
                  { kind: "text", path: [], read: (tag) => [tag.label] },
                ],
              }],
              trailing: 1,
            },
          },
        ],
      });
      const projectDescriptor = (project, index) => ({
        kind: "element",
        tag: "section",
        attributes: [{ name: "data-project", value: project.id }, { name: "data-index", value: index }],
        styles: [],
        children: [
          { kind: "element", tag: "h3", attributes: [], styles: [], children: [project.name] },
          {
            kind: "element",
            tag: "ul",
            attributes: [],
            styles: [],
            children: [
              { kind: "element", tag: "i", attributes: [], styles: [], children: ["Tasks"] },
              ...project.tasks.map(taskDescriptor),
              { kind: "element", tag: "b", attributes: [], styles: [], children: ["End"] },
            ],
            block: {
              kind: "keyed-ranges",
              id: 1,
              ranges: [{
                before: 1,
                items: () => project.tasks,
                rowKey: (task) => task.id,
                create: taskDescriptor,
                bindings: [
                  { kind: "attribute", path: [], name: "data-index", read: (_task, taskIndex) => taskIndex },
                  { kind: "text", path: [0], read: (task) => [task.title] },
                ],
              }],
              trailing: 1,
            },
          },
        ],
      });
      const projectMarkup = (project, index) => React.createElement(
        "section",
        { key: project.id, "data-project": project.id, "data-index": index },
        React.createElement("h3", null, project.name),
        React.createElement(
          "ul",
          null,
          React.createElement("i", null, "Tasks"),
          ...project.tasks.map((task, taskIndex) =>
            React.createElement(
              "li",
              { key: task.id, "data-task": task.id, "data-index": taskIndex },
              React.createElement("span", null, task.title),
              React.createElement(
                "ul",
                null,
                React.createElement("i", null, "Tags"),
                ...task.tags.map((tag, tagIndex) =>
                  React.createElement("li", { key: tag.id, "data-tag": tag.id, "data-index": tagIndex }, tag.label),
                ),
                React.createElement("b", null, "End tags"),
              ),
            ),
          ),
          React.createElement("b", null, "End"),
        ),
      );
      return React.createElement(
        "main",
        null,
        React.createElement("button", {
          "data-nested-keyed-update": true,
          onClick: () => state[0].set((current) => {
            const [a, b] = current;
            return [
              { ...b, name: "Beta newest", tasks: [{ ...b.tasks[1], title: "Ship now", tags: [{ ...b.tasks[1].tags[1], label: "Now updated" }, b.tasks[1].tags[0]] }, b.tasks[0]] },
              a,
            ];
          }),
        }, "Update nested keyed rows"),
        React.createElement("button", {
          "data-nested-keyed-stable": true,
          onClick: () => state[0].set((current) => current.map((project) => ({
            ...project,
            tasks: project.tasks.map((task) => ({
              ...task, title: task.title + "!",
              tags: task.tags.map((tag) => ({ ...tag, label: tag.label + "!" })),
            })),
          }))),
        }, "Update stable nested rows"),
        React.createElement(blocks.KeyedRows, {
          id: 0,
          hostBlocks: true,
          items: projects,
          rowKey: (project) => project.id,
          create: projectDescriptor,
          bindings: [
            { kind: "attribute", path: [], name: "data-index", read: (_project, index) => index },
            { kind: "text", path: [0], read: (project) => [project.name] },
          ],
          render: () => React.createElement("div", null, ...projects().map(projectMarkup)),
        }),
      );
    },
    bindings: [
      { kind: "block", id: 0, dependencies: [0] },
      { kind: "block", id: 1, parent: 0, dependencies: [] },
      { kind: "block", id: 2, parent: 1, dependencies: [] },
    ],
  });
  const nestedKeyedContainer = document.createElement("div");
  document.body.append(nestedKeyedContainer);
  const nestedKeyedRoot = createRoot(nestedKeyedContainer);
  flushSync(() => nestedKeyedRoot.render(React.createElement(NestedKeyedRows)));
  const initialNestedKeyedExecutions = nestedKeyedExecutions;
  const originalProjectB = nestedKeyedContainer.querySelector('[data-project="b"]');
  const originalTaskB1 = nestedKeyedContainer.querySelector('[data-task="b1"]');
  const originalTaskB2 = nestedKeyedContainer.querySelector('[data-task="b2"]');
  const originalTagB2X = nestedKeyedContainer.querySelector('[data-tag="b2x"]');
  const originalTagB2Y = nestedKeyedContainer.querySelector('[data-tag="b2y"]');
  const originalNestedStatic = originalProjectB.querySelector("ul > i");
  nestedKeyedContainer.querySelector("[data-nested-keyed-update]").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...nestedKeyedContainer.querySelectorAll("[data-project]")].map((row) => row.dataset.project),
    ["b", "a"],
  );
  assert.deepEqual(
    [...originalProjectB.querySelectorAll("[data-task]")].map((row) => row.dataset.task),
    ["b2", "b1"],
  );
  assert.equal(nestedKeyedContainer.querySelector('[data-project="b"]'), originalProjectB);
  assert.equal(nestedKeyedContainer.querySelector('[data-task="b1"]'), originalTaskB1);
  assert.equal(nestedKeyedContainer.querySelector('[data-task="b2"]'), originalTaskB2);
  assert.equal(nestedKeyedContainer.querySelector('[data-tag="b2x"]'), originalTagB2X);
  assert.equal(nestedKeyedContainer.querySelector('[data-tag="b2y"]'), originalTagB2Y);
  assert.deepEqual(
    [...originalTaskB2.querySelectorAll("[data-tag]")].map((row) => row.dataset.tag),
    ["b2y", "b2x"],
  );
  assert.equal(originalProjectB.querySelector("ul > i"), originalNestedStatic);
  assert.equal(originalTaskB2.querySelector(":scope > span").textContent, "Ship now");
  assert.equal(originalTagB2Y.textContent, "Now updated");
  // Stable-order reuse must still update deeper child scopes from the packed runtime.
  const stableNestedNodes = [...nestedKeyedContainer.querySelectorAll("[data-project], [data-task], [data-tag]")];
  for (let round = 1; round <= 2; round += 1) {
    nestedKeyedContainer.querySelector("[data-nested-keyed-stable]").click();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual([...nestedKeyedContainer.querySelectorAll("[data-project], [data-task], [data-tag]")], stableNestedNodes);
    assert.equal(originalTaskB2.querySelector(":scope > span").textContent, "Ship now" + "!".repeat(round));
    assert.equal(originalTagB2Y.textContent, "Now updated" + "!".repeat(round));
    assert.equal(originalProjectB.querySelector("ul > i"), originalNestedStatic);
  }
  assert.equal(nestedKeyedExecutions, initialNestedKeyedExecutions);
  flushSync(() => nestedKeyedRoot.unmount());

  let keyedRangeExecutions = 0;
  let setKeyedRangesModel = () => undefined;
  function KeyedRangeLocalCounter() {
    const [count, setCount] = React.useState(0);
    return React.createElement(
      "button",
      { "data-local-counter": true, onClick: () => setCount((previous) => previous + 1) },
      "Local: " + count,
    );
  }
  const KeyedRanges = createCompiledComponent({
    displayName: "CompatibilityKeyedRanges",
    initialize: () => [{ primary: ["a", "b", "c"], secondary: ["x", "y"] }],
    render(_props, state, blocks) {
      keyedRangeExecutions += 1;
      const model = () => state[0].get();
      setKeyedRangesModel = (next) => state[0].set(next);
      const descriptor = (before, items) => ({
        before,
        items,
        rowKey: (item) => item,
        create: (item, index) => ({
          kind: "element",
          tag: "li",
          attributes: [
            { name: "data-key", value: item },
            { name: "data-index", value: index },
          ],
          styles: [],
          children: [index + ":" + item.toUpperCase()],
        }),
        bindings: [
          { kind: "attribute", path: [], name: "data-index", read: (_item, index) => index },
          { kind: "text", path: [], read: (item, index) => [index, ":", item.toUpperCase()] },
        ],
      });
      return React.createElement(blocks.KeyedRanges, {
        id: 0,
        render: () =>
          React.createElement(
            "ul",
            { "data-count": model().primary.length + model().secondary.length },
            React.createElement(
              "li",
              { "data-static": "header" },
              "Primary ",
              React.createElement(
                "button",
                {
                  onClick: () =>
                    state[0].set((current) => ({
                      primary: [...current.primary].reverse(),
                      secondary: [current.secondary[1], "z", current.secondary[0]],
                    })),
                },
                "Update ranges",
              ),
              React.createElement(KeyedRangeLocalCounter),
              React.createElement("input", { "aria-label": "Range draft", defaultValue: "draft" }),
            ),
              model().primary.map((item, index) =>
                React.createElement(
                  "li",
                  { key: item, "data-key": item, "data-index": index },
                  index + ":" + item.toUpperCase(),
                ),
              ),
              React.createElement("li", { "data-static": "divider" }, "Secondary"),
              model().secondary.map((item, index) =>
                React.createElement(
                  "li",
                  { key: item, "data-key": item, "data-index": index },
                  index + ":" + item.toUpperCase(),
                ),
              ),
              React.createElement("li", { "data-static": "footer" }, "End"),
          ),
        ranges: [
          descriptor(1, () => model().primary),
          descriptor(1, () => model().secondary),
        ],
        trailing: 1,
      });
    },
    bindings: [
      {
        kind: "attribute",
        path: [],
        target: 0,
        dependencies: [0],
        name: "data-count",
        read: (_props, state) => {
          const model = state[0].get();
          return model.primary.length + model.secondary.length;
        },
      },
      { kind: "block", id: 0, dependencies: [0] },
    ],
  });
  const keyedRangesContainer = document.createElement("div");
  document.body.append(keyedRangesContainer);
  const keyedRangesRoot = createRoot(keyedRangesContainer);
  flushSync(() => keyedRangesRoot.render(React.createElement(KeyedRanges)));
  const initialKeyedRangeExecutions = keyedRangeExecutions;
  const rangeHeader = keyedRangesContainer.querySelector("[data-static='header']");
  const rangeDivider = keyedRangesContainer.querySelector("[data-static='divider']");
  const rangeFooter = keyedRangesContainer.querySelector("[data-static='footer']");
  const rangeA = keyedRangesContainer.querySelector("[data-key='a']");
  keyedRangesContainer.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...keyedRangesContainer.querySelectorAll("[data-key]")].map((row) => row.dataset.key),
    ["c", "b", "a", "y", "z", "x"],
  );
  assert.equal(keyedRangesContainer.querySelector("[data-static='header']"), rangeHeader);
  assert.equal(keyedRangesContainer.querySelector("[data-static='divider']"), rangeDivider);
  assert.equal(keyedRangesContainer.querySelector("[data-static='footer']"), rangeFooter);
  assert.equal(keyedRangesContainer.querySelector("[data-key='a']"), rangeA);
  assert.equal(keyedRangesContainer.firstElementChild.tagName, "UL");
  assert.equal(keyedRangesContainer.firstElementChild.dataset.count, "6");
  assert.equal(keyedRangeExecutions, initialKeyedRangeExecutions);

  const updateKeyedRangeModel = async (model) => {
    setKeyedRangesModel(model);
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync(() => {});
  };
  await updateKeyedRangeModel({ primary: ["duplicate", "duplicate"], secondary: ["x"] });
  const duplicateInput = keyedRangesContainer.querySelector("[aria-label='Range draft']");
  await updateKeyedRangeModel({ primary: ["a", "b"], secondary: ["x"] });
  const recoveredList = keyedRangesContainer.querySelector("ul");
  const recoveredInput = keyedRangesContainer.querySelector("[aria-label='Range draft']");
  assert.notEqual(recoveredInput, duplicateInput);
  flushSync(() => keyedRangesContainer.querySelector("[data-local-counter]").click());
  recoveredInput.value = "typed";
  recoveredInput.focus();
  recoveredInput.setSelectionRange(1, 4, "backward");
  await updateKeyedRangeModel({ primary: ["b", "a"], secondary: ["x", "z"] });
  assert.equal(keyedRangesContainer.querySelector("ul"), recoveredList);
  assert.equal(keyedRangesContainer.querySelector("[aria-label='Range draft']"), recoveredInput);
  assert.equal(recoveredInput.value, "typed");
  assert.equal(keyedRangesContainer.querySelector("[data-local-counter]").textContent, "Local: 1");
  assert.equal(document.activeElement, recoveredInput);
  assert.deepEqual(
    [recoveredInput.selectionStart, recoveredInput.selectionEnd, recoveredInput.selectionDirection],
    [1, 4, "backward"],
  );
  await updateKeyedRangeModel({ primary: ["again", "again"], secondary: ["x"] });
  assert.notEqual(keyedRangesContainer.querySelector("[aria-label='Range draft']"), recoveredInput);
  assert.equal(keyedRangesContainer.querySelector("[data-local-counter]").textContent, "Local: 0");
  flushSync(() => keyedRangesRoot.unmount());

  let interactiveRowExecutions = 0;
  let interactiveListRenders = 0;
  let setInteractiveItems = () => undefined;
  const interactiveCalls = [];
  const InteractiveKeyedRows = createCompiledComponent({
    displayName: "CompatibilityInteractiveKeyedRows",
    initialize: () => [[
      { id: "a", label: "Alpha", done: false },
      { id: "b", label: "Beta", done: true },
    ]],
    render(_props, state, blocks) {
      interactiveRowExecutions += 1;
      setInteractiveItems = (next) => state[0].set(next);
      const items = () => state[0].get();
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          id: 0,
          collectionDependency: 0,
          dependencies: [0],
          structureDependencies: [0],
          render: (rowEvent, rowConditional) => {
            interactiveListRenders += 1;
            return React.createElement(
              "ol",
              null,
              items().map((item, index) =>
                React.createElement(
                  "li",
                  { key: item.id, "data-key": item.id },
                  React.createElement("span", null, item.label),
                  React.createElement(
                    "div",
                    { "data-status": true },
                    rowConditional(item, index, 0, (current) =>
                      current.done
                        ? React.createElement("strong", null, current.label + " done")
                        : React.createElement("small", null, "Open"),
                    ),
                  ),
                  React.createElement(
                    "button",
                    {
                      "data-index": index,
                      onClick: rowEvent(item, index, 0),
                      type: "button",
                    },
                    "Update",
                  ),
                ),
              ),
            );
          },
          items,
          rowKey: (item) => item.id,
          create: (item, index) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [
              {
                kind: "element",
                tag: "span",
                attributes: [],
                styles: [],
                children: [item.label],
              },
              {
                kind: "element",
                tag: "div",
                attributes: [{ name: "data-status", value: true }],
                styles: [],
                children: [],
              },
              {
                kind: "element",
                tag: "button",
                attributes: [
                  { name: "data-index", value: index },
                  { name: "type", value: "button" },
                ],
                styles: [],
                children: ["Update"],
              },
            ],
          }),
          bindings: [
            { kind: "text", path: [0], read: (item) => [item.label] },
            { kind: "attribute", path: [2], name: "data-index", read: (_item, index) => index },
          ],
          conditionals: [
            {
              id: 0,
              path: [1],
              logical: false,
              test: (item) => item.done,
              truthy: {
                bindings: [
                  { kind: "text", path: [], read: (item) => [item.label] },
                ],
              },
              falsy: { bindings: [] },
            },
          ],
          events: [
            {
              name: "onClick",
              invoke: (item, index, event) => {
                interactiveCalls.push(item.label + ":" + index + ":" + event.currentTarget.dataset.index);
                state[0].set((current) => {
                  const changedIndices = [];
                  const next = current.map((row, rowIndex) => {
                    const mapped = row.id === item.id
                      ? { ...row, label: item.label + "!", done: !item.done }
                      : row;
                    if (mapped !== row) changedIndices.push(rowIndex);
                    return mapped;
                  });
                  return createCompilerKeyedMapUpdate(current, next, changedIndices);
                });
              },
            },
          ],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });

  const interactiveContainer = document.createElement("div");
  document.body.append(interactiveContainer);
  const interactiveRoot = createRoot(interactiveContainer);
  flushSync(() => interactiveRoot.render(React.createElement(InteractiveKeyedRows)));
  const initialInteractiveExecutions = interactiveRowExecutions;
  const initialInteractiveRenders = interactiveListRenders;
  const interactiveAlpha = interactiveContainer.querySelector("[data-key='a']");
  interactiveAlpha.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(interactiveAlpha.querySelector("span").textContent, "Alpha!");
  assert.equal(interactiveAlpha.querySelector("[data-status]").textContent, "Alpha! done");
  assert.deepEqual(interactiveCalls, ["Alpha:0:0"]);
  assert.equal(interactiveRowExecutions, initialInteractiveExecutions);
  assert.equal(interactiveListRenders, initialInteractiveRenders);

  const interactiveStateButton = interactiveAlpha.querySelector("button");
  interactiveStateButton.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(interactiveAlpha.querySelector("span").textContent, "Alpha!!");
  assert.equal(interactiveAlpha.querySelector("[data-status]").textContent, "Open");
  assert.deepEqual(interactiveCalls, ["Alpha:0:0", "Alpha!:0:0"]);
  assert.equal(interactiveContainer.querySelector("[data-key='a']"), interactiveAlpha);

  setInteractiveItems((current) => [...current].reverse());
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync(() => {});
  assert.deepEqual(
    [...interactiveContainer.querySelectorAll("li")].map((row) => row.getAttribute("data-key")),
    ["b", "a"],
  );
  assert.equal(interactiveContainer.querySelector("[data-key='a']"), interactiveAlpha);
  assert.equal(interactiveListRenders, initialInteractiveRenders + 1);
  interactiveAlpha.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(interactiveAlpha.querySelector("span").textContent, "Alpha!!!");
  assert.equal(interactiveAlpha.querySelector("[data-status]").textContent, "Alpha!!! done");
  assert.deepEqual(interactiveCalls, ["Alpha:0:0", "Alpha!:0:0", "Alpha!!:1:1"]);
  flushSync(() => interactiveRoot.unmount());

  assert.equal(createRequire(import.meta.url)("@farm.js/react/compiler-runtime").keyedRowsAppendOnlyRuntimeFeature.name, "keyed-rows:append-only");
  for (const appendFeature of [keyedRowsHintedRuntimeFeature, keyedRowsAppendOnlyRuntimeFeature]) {
  let appendRows = () => undefined;
  let replaceAppendRows = () => undefined;
  let appendKeyReads = 0;
  const AppendRows = createCompiledComponentWithFeatures({
    displayName: "CompatibilityAppendRows",
    initialize: () => [[{ id: "a", label: "Alpha" }]],
    render(_props, state, blocks) {
      const items = () => state[0].get();
      replaceAppendRows = (next) => state[0].set(next);
      appendRows = (addition) =>
        state[0].set((previous) =>
          createCompilerKeyedArrayAppend(
            previous,
            [...previous, addition],
          ),
        );
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          collectionDependency: 0,
          dependencies: [0],
          id: 0,
          items,
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ul",
              null,
              items().map((item) =>
                React.createElement("li", { "data-key": item.id, key: item.id }, item.label),
              ),
            ),
          rowKey: (item) => {
            appendKeyReads += 1;
            return item.id;
          },
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{ kind: "text", path: [], dependencies: [], read: (item) => [item.label] }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  }, [appendFeature]);
  const appendContainer = document.createElement("div");
  document.body.append(appendContainer);
  const appendRoot = createRoot(appendContainer);
  flushSync(() => appendRoot.render(React.createElement(AppendRows)));
  const appendAlpha = appendContainer.querySelector("[data-key='a']");
  appendKeyReads = 0;
  appendRows({ id: "b", label: "Beta" });
  appendRows({ id: "c", label: "Gamma" });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(appendContainer.textContent, "AlphaBetaGamma");
  assert.equal(appendContainer.querySelector("[data-key='a']"), appendAlpha);
  assert.equal(appendKeyReads, 2);
  replaceAppendRows((rows) => rows.slice(1).map((row) => ({...row, label: row.label + "!"})));
  appendRows({id: "d", label: "Delta"});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(appendContainer.textContent, "Beta!Gamma!Delta");
  flushSync(() => appendRoot.unmount());
  }

  assert.equal(createRequire(import.meta.url)("@farm.js/react/compiler-runtime").keyedRowsFilterOnlyRuntimeFeature.name, "keyed-rows:filter-only");
  for (const filterFeature of [undefined, keyedRowsFilterHintedRuntimeFeature, keyedRowsFilterOnlyRuntimeFeature]) {
  const createFilterComponent = filterFeature
    ? (definition) => createCompiledComponentWithFeatures(definition, [filterFeature])
    : createCompiledComponent;
  let filterRows = () => undefined;
  let filterKeyReads = 0;
  let filterBindingReads = 0;
  const FilterRows = createFilterComponent({
    displayName: "CompatibilityFilterRows",
    initialize: () => [[
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
      { id: "c", label: "Gamma" },
      { id: "d", label: "Delta" },
    ]],
    render(_props, state, blocks) {
      const items = () => state[0].get();
      filterRows = (removedId) =>
        state[0].set((previous) =>
          createCompilerKeyedArrayFilter(
            previous,
            previous.filter,
            (item) => item.id !== removedId,
          ),
        );
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          collectionDependency: 0,
          dependencies: [0],
          filterIndexIndependent: true,
          id: 0,
          items,
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ul",
              null,
              items().map((item) =>
                React.createElement("li", { "data-key": item.id, key: item.id }, item.label),
              ),
            ),
          rowKey: (item) => {
            filterKeyReads += 1;
            return item.id;
          },
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{
            kind: "text",
            path: [],
            dependencies: [],
            read: (item) => {
              filterBindingReads += 1;
              return [item.label];
            },
          }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const filterContainer = document.createElement("div");
  document.body.append(filterContainer);
  const filterRoot = createRoot(filterContainer);
  flushSync(() => filterRoot.render(React.createElement(FilterRows)));
  const filterAlpha = filterContainer.querySelector("[data-key='a']");
  const filterGamma = filterContainer.querySelector("[data-key='c']");
  filterKeyReads = 0;
  filterBindingReads = 0;
  filterRows("b");
  filterRows("d");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(filterContainer.textContent, "AlphaGamma");
  assert.equal(filterContainer.querySelector("[data-key='a']"), filterAlpha);
  assert.equal(filterContainer.querySelector("[data-key='c']"), filterGamma);
  assert.equal(filterKeyReads, 2);
  assert.equal(filterBindingReads, 0);
  flushSync(() => filterRoot.unmount());

  let sliceRows = () => undefined;
  let sliceKeyReads = 0;
  let sliceBindingReads = 0;
  const SliceRows = createFilterComponent({
    displayName: "CompatibilitySliceRows",
    initialize: () => [[
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
      { id: "c", label: "Gamma" },
      { id: "d", label: "Delta" },
    ]],
    render(_props, state, blocks) {
      const items = () => state[0].get();
      sliceRows = (start, end) =>
        state[0].set((previous) =>
          end === undefined
            ? createCompilerKeyedArraySlice(previous, previous.slice, start)
            : createCompilerKeyedArraySlice(previous, previous.slice, start, end),
        );
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          collectionDependency: 0,
          dependencies: [0],
          filterIndexIndependent: true,
          id: 0,
          items,
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ul",
              null,
              items().map((item) =>
                React.createElement("li", { "data-key": item.id, key: item.id }, item.label),
              ),
            ),
          rowKey: (item) => {
            sliceKeyReads += 1;
            return item.id;
          },
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{
            kind: "text",
            path: [],
            dependencies: [],
            read: (item) => {
              sliceBindingReads += 1;
              return [item.label];
            },
          }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const sliceContainer = document.createElement("div");
  document.body.append(sliceContainer);
  const sliceRoot = createRoot(sliceContainer);
  flushSync(() => sliceRoot.render(React.createElement(SliceRows)));
  const sliceGamma = sliceContainer.querySelector("[data-key='c']");
  sliceKeyReads = 0;
  sliceBindingReads = 0;
  sliceRows(1);
  sliceRows(1, -1);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(sliceContainer.textContent, "Gamma");
  assert.equal(sliceContainer.querySelector("[data-key='c']"), sliceGamma);
  assert.equal(sliceKeyReads, 0);
  assert.equal(sliceBindingReads, 0);
  flushSync(() => sliceRoot.unmount());
  }

  assert.equal(createRequire(import.meta.url)("@farm.js/react/compiler-runtime").keyedRowsPrependOnlyRuntimeFeature.name, "keyed-rows:prepend-only");
  for (const prependFeature of [undefined, keyedRowsPrependOnlyRuntimeFeature]) {
  const createPrependComponent = prependFeature
    ? (definition) => createCompiledComponentWithFeatures(definition, [prependFeature])
    : createCompiledComponent;
  let prependRows = () => undefined;
  let refreshPrependRows = () => undefined;
  let prependKeyReads = 0;
  let prependBindingReads = 0;
  const PrependRows = createPrependComponent({
    displayName: "CompatibilityPrependRows",
    initialize: () => [[
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ]],
    render(_props, state, blocks) {
      const items = () => state[0].get();
      prependRows = (addition) =>
        state[0].set((previous) =>
          createCompilerKeyedArrayPrepend(previous, [addition, ...previous]),
        );
      refreshPrependRows = (removedId, addition) => {
        state[0].set((previous) =>
          createCompilerKeyedArrayFilter(
            previous,
            previous.filter,
            (item) => item.id !== removedId,
          ),
        );
        state[0].set((previous) =>
          createCompilerKeyedArrayStructuralPrepend(previous, [addition, ...previous]),
        );
      };
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          collectionDependency: 0,
          dependencies: [0],
          filterIndexIndependent: true,
          prependIndexIndependent: true,
          id: 0,
          items,
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ul",
              null,
              items().map((item) =>
                React.createElement("li", { "data-key": item.id, key: item.id }, item.label),
              ),
            ),
          rowKey: (item) => {
            prependKeyReads += 1;
            return item.id;
          },
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{
            kind: "text",
            path: [],
            dependencies: [],
            read: (item) => {
              prependBindingReads += 1;
              return [item.label];
            },
          }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });
  const prependContainer = document.createElement("div");
  document.body.append(prependContainer);
  const prependRoot = createRoot(prependContainer);
  flushSync(() => prependRoot.render(React.createElement(PrependRows)));
  const prependAlpha = prependContainer.querySelector("[data-key='a']");
  const prependBeta = prependContainer.querySelector("[data-key='b']");
  prependKeyReads = 0;
  prependBindingReads = 0;
  prependRows({ id: "c", label: "Gamma" });
  prependRows({ id: "d", label: "Delta" });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(prependContainer.textContent, "DeltaGammaAlphaBeta");
  assert.equal(prependContainer.querySelector("[data-key='a']"), prependAlpha);
  assert.equal(prependContainer.querySelector("[data-key='b']"), prependBeta);
  assert.equal(prependKeyReads, 2);
  assert.equal(prependBindingReads, 2);
  prependKeyReads = 0;
  prependBindingReads = 0;
  refreshPrependRows("a", { id: "e", label: "Epsilon" });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(prependContainer.textContent, "EpsilonDeltaGammaBeta");
  assert.equal(prependContainer.querySelector("[data-key='a']"), null);
  assert.equal(prependContainer.querySelector("[data-key='b']"), prependBeta);
  assert.equal(prependKeyReads, 4);
  // A hand-authored mixed hint uses complete reconciliation in the narrow runtime.
  assert.equal(prependBindingReads, prependFeature ? 4 : 1);
  flushSync(() => prependRoot.unmount());
  }

  let editableRowExecutions = 0;
  let editableListRenders = 0;
  let setEditableItems = () => undefined;
  const EditableKeyedRows = createCompiledComponent({
    displayName: "CompatibilityEditableKeyedRows",
    initialize: () => [[
      { id: "a", label: "Alpha", done: false },
      { id: "b", label: "Beta", done: true },
    ]],
    render(_props, state, blocks) {
      editableRowExecutions += 1;
      setEditableItems = (next) => state[0].set(next);
      const items = () => state[0].get();
      const update = (id, patch) =>
        state[0].set((current) =>
          current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
        );
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          id: 0,
          render: (rowEvent) => {
            editableListRenders += 1;
            return React.createElement(
              "ul",
              null,
              items().map((item, index) =>
                React.createElement(
                  "li",
                  { key: item.id, "data-key": item.id },
                  React.createElement("input", {
                    "aria-label": "Label " + item.id,
                    onInput: rowEvent(item, index, 0),
                    value: item.label,
                  }),
                  React.createElement("input", {
                    "aria-label": "Done " + item.id,
                    checked: item.done,
                    onChange: rowEvent(item, index, 1),
                    type: "checkbox",
                  }),
                  React.createElement(
                    "output",
                    null,
                    index + ":" + item.label + ":" + (item.done ? "done" : "open"),
                  ),
                ),
              ),
            );
          },
          items,
          rowKey: (item) => item.id,
          create: (item, index) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [
              {
                kind: "element",
                tag: "input",
                attributes: [
                  { name: "aria-label", value: "Label " + item.id },
                  { name: "value", value: item.label },
                ],
                styles: [],
                children: [],
              },
              {
                kind: "element",
                tag: "input",
                attributes: [
                  { name: "aria-label", value: "Done " + item.id },
                  { name: "checked", value: item.done },
                  { name: "type", value: "checkbox" },
                ],
                styles: [],
                children: [],
              },
              {
                kind: "element",
                tag: "output",
                attributes: [],
                styles: [],
                children: [index + ":" + item.label + ":" + (item.done ? "done" : "open")],
              },
            ],
          }),
          bindings: [
            { kind: "attribute", path: [0], name: "value", read: (item) => item.label },
            { kind: "attribute", path: [1], name: "checked", read: (item) => item.done },
            {
              kind: "text",
              path: [2],
              read: (item, index) => [index, ":", item.label, ":", item.done ? "done" : "open"],
            },
          ],
          events: [
            {
              name: "onInput",
              path: [0],
              invoke: (item, _index, event) => update(item.id, { label: event.currentTarget.value }),
            },
            {
              name: "onChange",
              path: [1],
              invoke: (item, _index, event) => update(item.id, { done: event.currentTarget.checked }),
            },
          ],
          delegateEvents: true,
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  });

  const editableContainer = document.createElement("div");
  document.body.append(editableContainer);
  const editableRoot = createRoot(editableContainer);
  flushSync(() => editableRoot.render(React.createElement(EditableKeyedRows)));
  const initialEditableExecutions = editableRowExecutions;
  const initialEditableRenders = editableListRenders;
  const editableAlpha = editableContainer.querySelector("[data-key='a']");
  const editableInput = editableAlpha.querySelector("[aria-label='Label a']");
  editableInput.focus();
  editableInput.value = "AlXpha";
  editableInput.setSelectionRange(3, 3);
  editableInput.dispatchEvent(new dom.window.InputEvent("input", { bubbles: true, data: "X" }));
  editableInput.value = "Alpha";
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(editableInput.value, "AlXpha");
  assert.equal(editableInput.selectionStart, 3);
  assert.equal(editableInput.selectionEnd, 3);
  editableAlpha.querySelector("[aria-label='Done a']").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(editableAlpha.querySelector("[aria-label='Done a']").checked, true);
  assert.equal(editableAlpha.querySelector("output").textContent, "0:AlXpha:done");
  assert.equal(editableRowExecutions, initialEditableExecutions);
  assert.equal(editableListRenders, initialEditableRenders);
  setEditableItems((current) => [...current].reverse());
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync(() => {});
  assert.equal(editableContainer.querySelector("[data-key='a']"), editableAlpha);
  assert.equal(editableContainer.querySelector("[aria-label='Label a']"), editableInput);
  assert.equal(editableAlpha.querySelector("output").textContent, "1:AlXpha:done");
  assert.equal(editableListRenders, initialEditableRenders);
  flushSync(() => editableRoot.unmount());

  const interactiveHydrationContainer = document.createElement("div");
  interactiveHydrationContainer.innerHTML = renderToString(
    React.createElement(InteractiveKeyedRows),
  );
  document.body.append(interactiveHydrationContainer);
  const hydratedInteractiveAlpha = interactiveHydrationContainer.querySelector("[data-key='a']");
  const interactiveHydrationRoot = hydrateRoot(
    interactiveHydrationContainer,
    React.createElement(InteractiveKeyedRows),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    interactiveHydrationContainer.querySelector("[data-key='a']"),
    hydratedInteractiveAlpha,
  );
  hydratedInteractiveAlpha.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(hydratedInteractiveAlpha.querySelector("span").textContent, "Alpha!");
  assert.equal(
    hydratedInteractiveAlpha.querySelector("[data-status]").textContent,
    "Alpha! done",
  );
  flushSync(() => interactiveHydrationRoot.unmount());

  let derivedCollectionExecutions = 0;
  const DerivedCollections = createCompiledComponent({
    displayName: "CompatibilityDerivedCollections",
    initialize: () => [
      [
        { id: "a", label: "Alpha", rank: 1, visible: true },
        { id: "b", label: "Beta", rank: 3, visible: true },
        { id: "c", label: "Gamma", rank: 2, visible: false },
      ],
      0,
    ],
    render(_props, state, blocks) {
      derivedCollectionExecutions += 1;
      const items = () =>
        state[0]
          .get()
          .filter((item) => item.visible && item.rank >= Number(state[1].get()))
          .toSorted((left, right) => left.rank - right.rank)
          .slice(0, 2)
          .toReversed();
      return React.createElement(
        "section",
        null,
        React.createElement(
          "button",
          {
            onClick: () => {
              state[0].set((value) =>
                value.map((item) =>
                  item.id === "b" ? { ...item, label: "Bravo", rank: 4 } : item,
                ),
              );
              state[1].set(2);
            },
          },
          "Update pipeline",
        ),
        React.createElement(blocks.KeyedRows, {
          id: 0,
          render: () =>
            React.createElement(
              "ol",
              null,
              items().map((item) =>
                React.createElement("li", { key: item.id, "data-key": item.id }, item.label),
              ),
            ),
          items,
          rowKey: (item) => item.id,
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{ kind: "text", path: [], read: (item) => [item.label] }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0, 1] }],
  });
  const derivedCollectionContainer = document.createElement("div");
  document.body.append(derivedCollectionContainer);
  const derivedCollectionRoot = createRoot(derivedCollectionContainer);
  flushSync(() => derivedCollectionRoot.render(React.createElement(DerivedCollections)));
  const initialDerivedCollectionExecutions = derivedCollectionExecutions;
  const originalBeta = derivedCollectionContainer.querySelector("[data-key='b']");
  derivedCollectionContainer.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...derivedCollectionContainer.querySelectorAll("li")].map((row) => [
      row.getAttribute("data-key"),
      row.textContent,
    ]),
    [["b", "Bravo"]],
  );
  assert.equal(derivedCollectionContainer.querySelector("[data-key='b']"), originalBeta);
  assert.equal(derivedCollectionExecutions, initialDerivedCollectionExecutions);
  flushSync(() => derivedCollectionRoot.unmount());

  let structuralAppendRows = () => undefined;
  let mappedStructuralAppendRows = () => undefined;
  let mappedRollingRows = () => undefined;
  let structuralAppendExecutions = 0;
  const StructuralAppendRows = createCompiledComponentWithFeatures({
    displayName: "CompatibilityStructuralAppendRows",
    initialize: () => [[
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
      { id: "c", label: "Gamma" },
    ]],
    render(_props, state, blocks) {
      structuralAppendExecutions += 1;
      const items = () => state[0].get();
      structuralAppendRows = () => {
        state[0].set((previous) =>
          createCompilerKeyedArrayFilter(
            previous,
            previous.filter,
            (item) => item.id !== "a",
          ),
        );
        state[0].set((previous) =>
          createCompilerKeyedArrayStructuralAppend(previous, [
            ...previous,
            { id: "d", label: "Delta" },
          ]),
        );
        state[0].set((previous) =>
          createCompilerKeyedArrayStructuralAppendMapPipeline(
            previous,
            (current, applyMap) =>
              applyMap(current, current.map, (item) =>
                item.id === "c" ? { ...item, label: "Gamma edited" } : item,
              ),
          ),
        );
      };
      mappedStructuralAppendRows = () => {
        state[0].set((previous) =>
          createCompilerKeyedArrayFilter(
            previous,
            previous.filter,
            (item) => item.id !== "b",
          ),
        );
        state[0].set((previous) =>
          createCompilerKeyedArrayMapPipeline(
            previous,
            previous.map,
            (item) => item.id === "c" ? { ...item, label: "Gamma mapped first" } : item,
          ),
        );
        state[0].set((previous) =>
          createCompilerKeyedArrayMappedStructuralAppend(previous, [
            ...previous,
            { id: "e", label: "Epsilon" },
          ]),
        );
      };
      mappedRollingRows = () => {
        state[0].set((previous) =>
          createCompilerKeyedArrayQueuedMapPipeline(previous, (current, applyMap) =>
            applyMap(current, current.map, (item) =>
              item.id === "d" ? { ...item, label: "Delta mapped first" } : item,
            ),
          ),
        );
        state[0].set((previous) => {
          const retained = createCompilerKeyedArraySlice(previous, previous.slice, 1);
          const structural = finalizeCompilerKeyedArrayMappedStructuralUpdate(retained);
          return createCompilerKeyedArrayMappedStructuralAppend(structural, [
            ...retained,
            { id: "f", label: "Phi" },
          ]);
        });
        state[0].set((previous) =>
          createCompilerKeyedArrayStructuralAppendMapPipeline(
            previous,
            (current, applyMap) =>
              applyMap(current, current.map, (item) =>
                item.id === "d" ? { ...item, label: "Delta mapped twice" } : item,
              ),
          ),
        );
      };
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          collectionDependency: 0,
          dependencies: [0],
          filterIndexIndependent: true,
          id: 0,
          items,
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ol",
              null,
              items().map((item) =>
                React.createElement("li", { key: item.id, "data-key": item.id }, item.label),
              ),
            ),
          rowKey: (item) => item.id,
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{ kind: "text", path: [], dependencies: [], read: (item) => [item.label] }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  }, [keyedRowsStructuralAppendMapHintedRuntimeFeature]);
  const structuralAppendContainer = document.createElement("div");
  document.body.append(structuralAppendContainer);
  const structuralAppendRoot = createRoot(structuralAppendContainer);
  flushSync(() => structuralAppendRoot.render(React.createElement(StructuralAppendRows)));
  const structuralBeta = structuralAppendContainer.querySelector("[data-key='b']");
  const structuralGamma = structuralAppendContainer.querySelector("[data-key='c']");
  const structuralAlpha = structuralAppendContainer.querySelector("[data-key='a']");
  structuralAppendRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...structuralAppendContainer.querySelectorAll("li")].map((row) => row.textContent),
    ["Beta", "Gamma edited", "Delta"],
  );
  assert.equal(structuralAppendContainer.querySelector("[data-key='b']"), structuralBeta);
  assert.equal(structuralAppendContainer.querySelector("[data-key='c']"), structuralGamma);
  assert.equal(structuralAlpha.isConnected, false);
  assert.equal(structuralAppendExecutions, 1);
  mappedStructuralAppendRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...structuralAppendContainer.querySelectorAll("li")].map((row) => row.textContent),
    ["Gamma mapped first", "Delta", "Epsilon"],
  );
  assert.equal(structuralAppendContainer.querySelector("[data-key='c']"), structuralGamma);
  assert.equal(structuralBeta.isConnected, false);
  assert.equal(structuralAppendExecutions, 1);
  const structuralDelta = structuralAppendContainer.querySelector("[data-key='d']");
  mappedRollingRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...structuralAppendContainer.querySelectorAll("li")].map((row) => row.textContent),
    ["Delta mapped twice", "Epsilon", "Phi"],
  );
  assert.equal(structuralAppendContainer.querySelector("[data-key='d']"), structuralDelta);
  assert.equal(structuralGamma.isConnected, false);
  assert.equal(structuralAppendExecutions, 1);
  flushSync(() => structuralAppendRoot.unmount());

  let mappedRollingChainRows = () => undefined;
  let mappedRollingChainExecutions = 0;
  const MappedRollingChainRows = createCompiledComponentWithFeatures({
    displayName: "CompatibilityMappedRollingChainRows",
    initialize: () => [[
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
      { id: "c", label: "Gamma" },
      { id: "d", label: "Delta" },
    ]],
    render(_props, state, blocks) {
      mappedRollingChainExecutions += 1;
      const items = () => state[0].get();
      const map = (previous, mapper) =>
        createCompilerKeyedArrayRollingWindowMapPipeline(previous, (current, applyMap) =>
          applyMap(current, current.map, mapper),
        );
      const roll = (previous, incoming) => {
        const retained = createCompilerKeyedArraySlice(previous, previous.slice, 1);
        return createCompilerKeyedArrayMappedRollingWindow(previous, retained, [
          ...retained,
          incoming,
        ]);
      };
      mappedRollingChainRows = () => {
        state[0].set((previous) =>
          map(previous, (item) =>
            item.id === "c" ? { ...item, label: "Gamma before" } : item,
          ),
        );
        state[0].set((previous) => roll(previous, { id: "e", label: "Epsilon" }));
        state[0].set((previous) =>
          map(previous, (item) =>
            item.id === "c"
              ? { ...item, label: "Gamma middle" }
              : item.id === "e"
                ? { ...item, label: "Epsilon middle" }
                : item,
          ),
        );
        state[0].set((previous) => roll(previous, { id: "f", label: "Phi" }));
        state[0].set((previous) =>
          map(previous, (item) =>
            item.id === "c"
              ? { ...item, label: "Gamma after" }
              : item.id === "f"
                ? { ...item, label: "Phi after" }
                : item,
          ),
        );
      };
      return React.createElement(
        "section",
        null,
        React.createElement(blocks.KeyedRows, {
          collectionDependency: 0,
          dependencies: [0],
          filterIndexIndependent: true,
          id: 0,
          items,
          structureDependencies: [0],
          render: () =>
            React.createElement(
              "ol",
              null,
              items().map((item) =>
                React.createElement("li", { key: item.id, "data-key": item.id }, item.label),
              ),
            ),
          rowKey: (item) => item.id,
          create: (item) => ({
            kind: "element",
            tag: "li",
            attributes: [{ name: "data-key", value: item.id }],
            styles: [],
            children: [item.label],
          }),
          bindings: [{ kind: "text", path: [], dependencies: [], read: (item) => [item.label] }],
        }),
      );
    },
    bindings: [{ kind: "block", id: 0, dependencies: [0] }],
  }, [keyedRowsMappedRollingWindowHintedRuntimeFeature]);
  const mappedRollingChainContainer = document.createElement("div");
  document.body.append(mappedRollingChainContainer);
  const mappedRollingChainRoot = createRoot(mappedRollingChainContainer);
  flushSync(() => mappedRollingChainRoot.render(React.createElement(MappedRollingChainRows)));
  const mappedRollingChainGamma = mappedRollingChainContainer.querySelector("[data-key='c']");
  mappedRollingChainRows();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    [...mappedRollingChainContainer.querySelectorAll("li")].map((row) => row.textContent),
    ["Gamma after", "Delta", "Epsilon middle", "Phi after"],
  );
  assert.equal(
    mappedRollingChainContainer.querySelector("[data-key='c']"),
    mappedRollingChainGamma,
  );
  assert.equal(mappedRollingChainExecutions, 1);
  flushSync(() => mappedRollingChainRoot.unmount());

  let islandExecutions = 0;
  let islandChildExecutions = 0;
  function IslandChild({ value }) {
    islandChildExecutions += 1;
    const [selected, setSelected] = React.useState(false);
    return React.createElement(
      "button",
      { "data-island": true, onClick: () => setSelected((current) => !current) },
      value,
      ":",
      selected ? "selected" : "idle",
    );
  }
  const ComponentIslands = createCompiledComponent({
    displayName: "CompatibilityComponentIslands",
    initialize: () => [0],
    render(_props, state, blocks) {
      islandExecutions += 1;
      return React.createElement(
        "section",
        null,
        React.createElement(
          "button",
          { "data-update": true, onClick: () => state[0].set((value) => Number(value) + 1) },
          "Update",
        ),
        React.createElement(
          "output",
          { ref: blocks.target(0) },
          Number(state[0].get()),
        ),
        React.createElement(blocks.Component, {
          id: 0,
          render: () => React.createElement(IslandChild, { value: Number(state[0].get()) }),
        }),
      );
    },
    bindings: [
      {
        kind: "text",
        path: [1],
        target: 0,
        dependencies: [0],
        read: (_props, state) => state[0].get(),
      },
      { kind: "block", id: 0, dependencies: [0] },
    ],
  });
  const islandContainer = document.createElement("div");
  document.body.append(islandContainer);
  const islandRoot = createRoot(islandContainer);
  flushSync(() => islandRoot.render(React.createElement(ComponentIslands)));
  islandContainer.querySelector("[data-island]").click();
  flushSync(() => {});
  islandContainer.querySelector("[data-update]").click();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync(() => {});
  assert.equal(islandContainer.querySelector("output").textContent, "1");
  assert.equal(islandContainer.querySelector("[data-island]").textContent, "1:selected");
  assert.equal(islandExecutions, 1);
  assert.equal(islandChildExecutions, 3);
  flushSync(() => islandRoot.unmount());

  const hydrationContainer = document.createElement("div");
  hydrationContainer.innerHTML = renderToString(React.createElement(Counter));
  document.body.append(hydrationContainer);
  const hydrationRoot = hydrateRoot(hydrationContainer, React.createElement(Counter));
  await new Promise((resolve) => setTimeout(resolve, 0));
  hydrationContainer.querySelector("button").click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(hydrationContainer.textContent, "Count: 1");
  flushSync(() => hydrationRoot.unmount());

  assert.equal(React.version.startsWith(${JSON.stringify(reactVersion.split(".", 1)[0])}), true);
  console.log("@farm.js/react compatibility passed with React " + React.version);
`;

try {
  execFileSync("pnpm", ["pack", "--pack-destination", temporaryRoot], {
    cwd: packageRoot,
    stdio: "inherit",
  });
  const packageArchive = readdirSync(temporaryRoot).find((file) => file.endsWith(".tgz"));
  if (!packageArchive) throw new Error("pnpm pack did not produce an archive");

  writeFileSync(
    join(temporaryRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "farm-react-compatibility-test",
        private: true,
        type: "module",
        packageManager: "pnpm@8.12.1",
        dependencies: {
          "@farm.js/react": `file:${join(temporaryRoot, packageArchive)}`,
          jsdom: "25.0.1",
          react: reactVersion,
          "react-dom": reactVersion,
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(temporaryRoot, "compatibility.mjs"), testSource);
  execFileSync(
    "pnpm",
    [
      "install",
      "--ignore-workspace",
      "--no-frozen-lockfile",
      "--ignore-scripts",
      "--config.auto-install-peers=false",
    ],
    {
      cwd: temporaryRoot,
      stdio: "inherit",
    },
  );
  execFileSync(process.execPath, ["compatibility.mjs"], {
    cwd: temporaryRoot,
    stdio: "inherit",
  });
} finally {
  rmSync(temporaryRoot, { force: true, recursive: true });
}
