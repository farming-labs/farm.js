# Let layouts size the page

Status: Implemented.

## Problem

A layout can provide a fixed-height slot and a page can fill it with a toolbar and a flexible
pane. An intermediate block with automatic height makes the page's percentage height indefinite.
The pane then gets only the height of its content. The same block groups siblings into one item
in a grid or flex layout, even when the page returns a fragment.

## Decision

Keep the page element as the target for hydration and navigation. Give it the same
`display: contents` style as a layout boundary. Apply it when rendering a page and when a
client layout reconstructs that page, including server HTML rendered under a client layout.
Keep the page ID, attributes, ownership of the subtree and renderer interfaces unchanged.
The Flight renderer already inserts pages directly into layouts. Its native tree marker is
outside the browser layout contract.

## Alternatives

A fixed height on the marker would impose a size on ordinary pages. Removing the marker would
lose the root used for hydration and page replacement. Computing styles after mount would
change sizes after first paint.

## Consequences

The marker has no box of its own. An app that needs a single grid item, a scroll container or
a background for a group of page children should put that box on a page element it owns.
Selectors that depend on DOM ancestry still see the marker. Visibility scheduling must observe
the page content when the marker has no box.

## Verification

Exercise a percentage-height page in a sized slot through first render, interaction and
navigation. Compare development and production HTML, client and server layouts, docs
pages, visible hydration and pages with normal document flow. Confirm that the route node
remains addressable and that hydration retains the server DOM.
