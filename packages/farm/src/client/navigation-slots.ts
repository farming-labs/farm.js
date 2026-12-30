/** Tells whether a slot shows the same page, for the source here and in layout-slots.ts. */
export const FARM_SAME_SLOT_PAGE_SOURCE = `// Whether a slot shows the same page as before. Its client components then keep their state.
function isSameFarmSlotPage(current, next) {
  const page = function(slot) {
    const params = (slot.props && slot.props.params) || {};
    return JSON.stringify([slot.pattern, slot.modulePath, slot.fallback === true, slot.interception === true, params]);
  };
  return Boolean(current && next) && page(current) === page(next);
}
`;

/**
 * Route slots on a client navigation, as source. The production client entry
 * (nitro/universal-build.ts) and the `farm dev` client entry (vite.ts) both include it.
 *
 * A layout both pages share stays on screen, and its slots stay inside it. Each slot is a page of
 * its own, though, so it shows what the server rendered for the next URL.
 */
export function createFarmNavigationSlotsSource(options: {
  /** Islands mode, where a slot that shows the same page keeps its islands. */
  carriesIslands: boolean;
  isolatedHydration: boolean;
  /** The entry's function that runs the scripts of nodes a navigation adds. */
  activateScripts: string;
}): string {
  return `// The slots of the layouts around a navigation's target, by the id of their element.
function listFarmRouteSlots(root, target) {
  const slots = new Map();
  for (const slot of root.querySelectorAll("[data-farm-route-slot]")) {
    if (!target.contains(slot)) slots.set(slot.id, slot);
  }
  return slots;
}

// A layout stays only with the slots it shows: one that comes or goes changes what it renders.
function hasSameFarmRouteSlots(current, next) {
  return current.size === next.size && Array.from(current.keys()).every(function(id) { return next.has(id); });
}

// The slots that take new content, each with it. One a client component renders in a live root
// (hasRoot) takes its props there instead.
function listFarmChangedSlots(current, next, hasRoot, readMarkup) {
  return Array.from(current).filter(function([id, slot]) {
    return !hasRoot(slot) &&
      readMarkup(slot.cloneNode(true)) !== readMarkup(next.get(id).cloneNode(true));
  }).map(function([id, slot]) { return [slot, next.get(id)]; });
}

// Puts the next page's content into the slots of the layouts that stay.
function swapFarmRouteSlots(changed, nextSlots, refresh) {
  for (const [slot, next] of changed) {${
    options.carriesIslands
      ? `
    const find = function(slots) {
      return (slots || []).find(function(candidate) { return candidate.containerId === slot.id; });
    };
    // The same page keeps its islands, with their state and new props.
    if (refresh || isSameFarmSlotPage(find(window.__FARM_ROUTE_SLOTS__), find(nextSlots))) {
      farmIsolatedHydrationRuntime.carryOver(slot, next);
    }`
      : ""
  }${options.isolatedHydration ? "\n    disposeFarmIsolatedClientBoundaries(slot);" : ""}
    // Solid names on the element the id its content hydrates with.
    for (const attribute of Array.from(next.attributes)) slot.setAttribute(attribute.name, attribute.value);
    slot.replaceChildren(...next.childNodes);
    ${options.activateScripts}(slot);${
      options.isolatedHydration
        ? `
    hydrateFarmIsolatedClientBoundaries(slot).catch(function(error) {
      console.error("[Farm.js] Hydrating a route slot's islands failed:", error);
    });`
        : ""
    }
  }
}
`;
}
