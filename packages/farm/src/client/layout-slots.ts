/**
 * Route slots of the layouts the browser renders, as source. The production client entry
 * (nitro/universal-build.ts) and the `farm dev` client entry (vite.ts) both include it, next to
 * `isSameFarmSlotPage` (navigation-slots.ts).
 *
 * The server passes each slot to its layout as an element. A layout that hydrates needs the same
 * element in the browser, or React removes the slot. React owns only that element: what is in it is
 * the server's HTML or the root of a client slot. It stays the same object while the slot shows the
 * same page, so React leaves it alone.
 */
export function createFarmLayoutSlotsSource(options: {
  /** How the entry handles client slots. Undefined for an app without them. */
  clientSlots?: {
    /** The entry's function that names a slot in `routeSlotRoots`. */
    key: string;
    /** Statements that hydrate or render `slot` in its element, by `mode`. */
    render: string;
    /** In `farm dev`, React warns about a root in an element whose HTML it set. */
    development?: boolean;
  };
  /** Islands mode, where a slot that shows the same page keeps its islands. */
  carriesIslands: boolean;
  isolatedHydration: boolean;
}): string {
  const { clientSlots } = options;
  return `let farmLayoutSlotCount = 0;

// A page's slots, with the element of each: what source (its HTML) holds for the slot, or the
// element on screen (current) while the slot shows the same page.
function createFarmLayoutSlots(source, slots, current) {
  const containers = Array.from(source.querySelectorAll("[data-farm-route-slot]"));
  const next = new Map();
  for (const slot of slots || []) {
    const container = containers.find(function(candidate) { return candidate.id === slot.containerId; });
    const html = container ? container.innerHTML : "";
    // The server's attributes, too: Solid names on them the id the slot hydrates with.
    const attributes = {};
    for (const attribute of container ? container.attributes : []) attributes[attribute.name] = attribute.value;
    const shown = current && current.get(slot.containerId);
    const same = shown && shown.view.container && shown.view.container.isConnected && isSameFarmSlotPage(shown.slot, slot);
    const keeps = same && (${clientSlots ? "hasRouteSlotRoot(shown.view.container) || " : ""}shown.view.html === html);
    next.set(slot.containerId, {
      slot: slot,
      view: keeps ? shown.view : createFarmLayoutSlotView(slot, html, attributes${options.carriesIslands ? ", same ? shown.view.container : null" : ""}),
    });
  }
  return next;
}

function createFarmLayoutSlotView(slot, html, attributes${options.carriesIslands ? ", previous" : ""}) {
  const view = { slot: slot, html: html, container: null, shown: false };
  farmLayoutSlotCount += 1;
  view.element = React.createElement("div", {
    ...attributes,
    key: "farm-slot-" + farmLayoutSlotCount,
    id: slot.containerId,
    "data-farm-route-slot": slot.name,
    "data-farm-slot-owner": slot.ownerPattern,
    suppressHydrationWarning: true,
    dangerouslySetInnerHTML: { __html: html },
    ref: function(container) {
      if (container) showFarmLayoutSlot(view, container${options.carriesIslands ? ", previous" : ""});
      else hideFarmLayoutSlot(view);
    },
  });
  return view;
}

// The slots a layout receives, by name.
function getFarmLayoutSlotProps(slots, pattern) {
  const props = {};
  for (const { slot, view } of slots ? slots.values() : []) {
    if ((slot.ownerDirectory || slot.ownerPattern) === pattern) props[slot.name] = view.element;
  }
  return props;
}

// Before React renders these slots: the client slots that stay take their new props.
function updateFarmLayoutSlots(slots) {
  for (const { slot, view } of slots ? slots.values() : []) {
    if (view.slot === slot) continue;
    view.slot = slot;${
      clientSlots
        ? `
    if (view.container && hasRouteSlotRoot(view.container)) renderFarmLayoutClientSlot(slot, "hydrate");`
        : ""
    }
  }
}
${
  clientSlots
    ? `
function renderFarmLayoutClientSlot(slot, mode) {
  ${clientSlots.render}
}
`
    : ""
}
function showFarmLayoutSlot(view, container${options.carriesIslands ? ", previous" : ""}) {
  if (view.container === container) return;
  view.container = container;${
    clientSlots
      ? `${
          clientSlots.development
            ? "\n  // The HTML in it is the slot's own, so React needs no warning about a root there.\n  container.__reactWarnedAboutChildrenConflict = true;"
            : ""
        }
  const key = ${clientSlots.key}(view.slot);
  const root = routeSlotRoots.get(key);
  if (root && routeSlotContainers.get(key) !== container) {
    routeSlotRoots.delete(key);
    // React runs this while it commits, when another root can't unmount.
    queueMicrotask(function() { root.unmount(); });
  }
  // On a page load the slot's root can be there before the layout's. A slot shown again starts
  // over, and one the layout left out on the server has no HTML to hydrate.
  if (!hasRouteSlotRoot(container)) {
    renderFarmLayoutClientSlot(view.slot, view.shown || !view.html ? "render" : "hydrate");
  }
  view.shown = true;`
      : ""
  }${options.carriesIslands ? "\n  if (previous && previous !== container) farmIsolatedHydrationRuntime.carryOver(previous, container);" : ""}${
    options.isolatedHydration
      ? `
  hydrateFarmIsolatedClientBoundaries(container).catch(function(error) {
    console.error("[Farm.js] Hydrating a route slot's islands failed:", error);
  });`
      : ""
  }
}

function hideFarmLayoutSlot(view) {
  const container = view.container;
  queueMicrotask(function() {
    // React detaches a ref from an element it only hides, too.
    if (container.isConnected) return;
    if (view.container === container) view.container = null;${
      clientSlots
        ? `
    const key = ${clientSlots.key}(view.slot);
    if (routeSlotRoots.has(key) && routeSlotContainers.get(key) === container) unmountRouteSlot(key);`
        : ""
    }${options.isolatedHydration ? "\n    disposeFarmIsolatedClientBoundaries(container);" : ""}
  });
}
`;
}
