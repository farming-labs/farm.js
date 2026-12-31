/**
 * React hydrates what is inside `<Suspense>` after the root around it, and a `lazy()` component
 * there once its code has loaded. Its server HTML is on screen and clickable meanwhile. React drops
 * a click there, and does not stop a form from posting.
 */

/** How long an interaction waits for its part of the page, whose code may never load. */
const FARM_DEHYDRATED_TIMEOUT_MS = 10_000;

/** What React stores on a DOM node under a key with a random suffix, once it owns the node. */
function readReactValue(node: Element, prefix: string): unknown {
  for (const key of Object.keys(node)) {
    if (key.startsWith(prefix)) return (node as unknown as Record<string, unknown>)[key];
  }
  return undefined;
}

/** Whether `node` follows the start of a Suspense boundary, `<!--$-->`, that its parent holds. */
function isBelowBoundaryStart(node: Element): boolean {
  let closed = 0;
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
    if (sibling.nodeType !== 8) continue;
    const { data } = sibling as Comment;
    if (data === "/$") closed++;
    else if (/^\$[?!~]?$/.test(data) && closed-- === 0) return true;
  }
  return false;
}

/** Whether `target` is server HTML that a React root on the page has yet to hydrate. */
export function isFarmDehydrated(target: Element): boolean {
  let below = false;
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (readReactValue(node, "__reactContainer$")) return below;
    const props = readReactValue(node, "__reactProps$") as Record<string, unknown> | undefined;
    // React leaves the HTML it was given as it is: a server page below a layout that hydrates.
    if (props) return below && !props.dangerouslySetInnerHTML;
    below ||= isBelowBoundaryStart(node);
  }
  return false;
}

/** Runs `callback` once React has hydrated `target`, at once if it has. */
export function whenFarmHydrated(target: Element, callback: () => void): void {
  const deadline = Date.now() + FARM_DEHYDRATED_TIMEOUT_MS;
  const check = () => {
    // React rendered this part again, without the server's node.
    if (!target.isConnected) return;
    if (isFarmDehydrated(target) && Date.now() < deadline) requestAnimationFrame(check);
    else callback();
  };
  check();
}
