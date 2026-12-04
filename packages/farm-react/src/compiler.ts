import { transformAsync, traverse, types as t, type NodePath, type PluginObj } from "@babel/core";
import type { NormalizedReactCompilerOptions } from "./index";

export interface CompilerDiagnostic {
  component: string;
  reason: string;
  selected: boolean;
}

export interface CompileReactModuleResult {
  code: string;
  map: unknown;
  compiled: readonly string[];
  diagnostics: readonly CompilerDiagnostic[];
  optimizations: {
    keyedArrayAppendHints: number;
    keyedArrayFilterHints: number;
    keyedArrayPrependHints: number;
    keyedArrayPositionHints: number;
    keyedArrayReorderHints: number;
    keyedArraySortHints: number;
    keyedArrayMappedRollingWindowChainHints: number;
    keyedArrayRollingWindowHints: number;
    keyedArraySliceHints: number;
    keyedCollectionUpdateHints: number;
    keyedIdentityTargets: number;
    keyedMapLookupTargets: number;
    keyedMembershipTargets: number;
    keyedMapUpdateHints: number;
  };
}

type HelperIdentifier = () => t.Identifier;

interface StateBinding {
  valueName: string;
  setterName: string;
  index: number;
  initialValue?: t.Expression;
  /** A useRef object: a cell that is never set, read only by handlers and ref attributes. */
  ref?: true;
}

interface HandlerBinding {
  name: string;
  value: t.ArrowFunctionExpression | t.FunctionExpression;
}

interface LocalBinding {
  kind: "derived" | "handler";
  name: string;
  value: t.Expression;
  /** useState declarations that precede this binding in the component body. */
  statesBefore: number;
}

interface PropsPlan {
  definitionParameter: t.Identifier;
  wrapperProps?: t.Expression;
  destructuredNames: ReadonlySet<string>;
}

interface PropBinding {
  localName: string;
  valueName: string;
  index: number;
}

interface PendingDomBinding {
  kind: "text" | "attribute" | "style";
  tracking?: "dynamic";
  path: number[];
  target?: number;
  dependencies: number[];
  name?: string;
  value: t.Expression;
}

interface PendingConditionalBlockBinding {
  kind: "block";
  id: number;
  parent?: number;
  dependencies: number[];
}

type PendingBinding = PendingDomBinding | PendingConditionalBlockBinding;

interface ConditionalBlockPlan {
  kind: "conditional";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.Expression;
}

interface KeyedListPlan {
  kind: "keyed-list";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.Expression;
  syntax: "map" | "list";
}

interface PendingKeyedRowBinding {
  kind: "text" | "attribute" | "style";
  path: number[];
  name?: string;
  dependencies?: number[];
  identityTarget?: {
    dependency: number;
    value: t.Expression;
  };
  membershipTarget?: {
    dependency: number;
    value: t.Expression;
  };
  mapLookupTarget?: {
    dependency: number;
    value: t.Expression;
  };
  value: t.Expression;
}

interface PendingStaticRangeBinding extends PendingKeyedRowBinding {
  /** Static segment before range N, or the trailing segment at ranges.length. */
  segment: number;
  /** Direct host sibling inside the static segment. */
  sibling: number;
}

interface PendingKeyedRowEvent {
  id: number;
  /**
   * Static host-element path from the row root, by which the rows container finds the element.
   * Absent in host-block rows: the runtime records each element's events when it mounts the row.
   */
  path?: number[];
  /** The element's location from forEachKeyedRowElement, which names it in any clone of the row. */
  location: string;
  name: string;
  value: t.ArrowFunctionExpression | t.FunctionExpression;
}

interface PendingKeyedRowConditional {
  id: number;
  path: number[];
  test: t.Expression;
  logical: boolean;
  truthy?: t.JSXElement;
  falsy?: t.JSXElement;
  truthyBindings: PendingKeyedRowBinding[];
  falsyBindings: PendingKeyedRowBinding[];
}

interface HostConditionalPlan {
  kind: "host-conditional";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  test: t.Expression;
  logical: boolean;
  truthy?: t.JSXElement;
  falsy?: t.JSXElement;
  truthyBindings: PendingKeyedRowBinding[];
  falsyBindings: PendingKeyedRowBinding[];
  descriptorBlocks?: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>;
  nestedPlans?: HostDescriptorBlockPlan[];
}

interface ConditionalRangePlan {
  before: number;
  source: t.Expression;
  test: t.Expression;
  logical: boolean;
  truthy?: t.JSXElement;
  falsy?: t.JSXElement;
  truthyBindings: PendingKeyedRowBinding[];
  falsyBindings: PendingKeyedRowBinding[];
}

interface ConditionalRangesPlan {
  kind: "conditional-ranges";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  ranges: ConditionalRangePlan[];
  trailing: number;
  staticBindings: PendingStaticRangeBinding[];
  descriptorBlocks?: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>;
}

interface KeyedRowsPlan {
  kind: "keyed-rows";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  collection: t.Expression;
  collectionDependency?: number;
  structureDependencies: number[];
  keyCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  renderCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  row: t.JSXElement;
  bindings: PendingKeyedRowBinding[];
  events: PendingKeyedRowEvent[];
  conditionals: PendingKeyedRowConditional[];
  descriptorBlocks?: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>;
  /** Host-block row elements that carry events, with their event ids. */
  eventElements?: ReadonlyMap<t.JSXElement, readonly number[]>;
  syntax: "map" | "list";
}

// onChange is not delegated: React derives it from the target's own fiber (its value tracker
// and element type), so it never fires for a row the compiled runtime created after mount, such
// as an appended todo. Rows with onChange stay React-owned, so React creates every row.
const DELEGATABLE_KEYED_ROW_EVENTS = new Set([
  "onBeforeInput",
  "onBlur",
  "onClick",
  "onCompositionEnd",
  "onCompositionStart",
  "onCompositionUpdate",
  "onContextMenu",
  "onCopy",
  "onCut",
  "onDoubleClick",
  "onDrag",
  "onDragEnd",
  "onDragEnter",
  "onDragExit",
  "onDragLeave",
  "onDragOver",
  "onDragStart",
  "onDrop",
  "onFocus",
  "onInput",
  "onKeyDown",
  "onKeyPress",
  "onKeyUp",
  "onMouseDown",
  "onMouseMove",
  "onMouseOut",
  "onMouseOver",
  "onMouseUp",
  "onPaste",
  "onPointerCancel",
  "onPointerDown",
  "onPointerMove",
  "onPointerOut",
  "onPointerOver",
  "onPointerUp",
  "onReset",
  "onSubmit",
  "onTouchCancel",
  "onTouchEnd",
  "onTouchMove",
  "onTouchStart",
  "onWheel",
]);

function canDelegateKeyedRowEvents(
  plan: Pick<KeyedRowsPlan, "events" | "conditionals" | "source">,
  // React derives onChange from the row's own fiber, so only a root without React DOM, which
  // maps onChange to native events itself, can delegate it.
  withoutReact = false,
): boolean {
  if (plan.events.length === 0 || plan.conditionals.length > 0) return false;
  if (
    plan.source.openingElement.attributes.some(
      (attribute) =>
        t.isJSXAttribute(attribute) &&
        t.isJSXIdentifier(attribute.name) &&
        /^on[A-Z]/.test(attribute.name.name),
    )
  ) {
    return false;
  }
  return plan.events.every((event) => {
    const name = event.name.replace(/Capture$/, "");
    return DELEGATABLE_KEYED_ROW_EVENTS.has(name) || (withoutReact && name === "onChange");
  });
}

interface KeyedRangePlan {
  before: number;
  source: t.Expression | t.JSXElement;
  collection: t.Expression;
  keyCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  renderCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  row: t.JSXElement;
  bindings: PendingKeyedRowBinding[];
  /** Delegatable row events; only top-level keyed ranges carry them. */
  events?: PendingKeyedRowEvent[];
  syntax: "map" | "list";
}

interface KeyedRangesPlan {
  kind: "keyed-ranges";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  ranges: KeyedRangePlan[];
  trailing: number;
  staticBindings: PendingStaticRangeBinding[];
}

type MixedRangePlan =
  | ({ rangeKind: "conditional" } & ConditionalRangePlan)
  | ({ rangeKind: "keyed" } & KeyedRangePlan);

interface MixedRangesPlan {
  kind: "mixed-ranges";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  ranges: MixedRangePlan[];
  trailing: number;
  staticBindings: PendingStaticRangeBinding[];
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>;
}

interface NestedHostConditionalRangesPlan {
  kind: "nested-host-conditional-ranges";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  ranges: ConditionalRangePlan[];
  trailing: number;
  staticBindings: PendingStaticRangeBinding[];
}

interface NestedHostKeyedRangesPlan {
  kind: "nested-host-keyed-ranges";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  ranges: KeyedRangePlan[];
  trailing: number;
  staticBindings: PendingStaticRangeBinding[];
}

interface NestedHostMixedRangesPlan {
  kind: "nested-host-mixed-ranges";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
  ranges: MixedRangePlan[];
  trailing: number;
  staticBindings: PendingStaticRangeBinding[];
}

type HostDescriptorBlockPlan =
  | NestedHostConditionalRangesPlan
  | NestedHostKeyedRangesPlan
  | NestedHostMixedRangesPlan;

interface ComponentIslandPlan {
  kind: "component";
  id: number;
  parent?: number;
  dependencies: number[];
  source: t.JSXElement;
}

type ComposableBlockPlan =
  | ConditionalBlockPlan
  | HostConditionalPlan
  | ConditionalRangesPlan
  | KeyedListPlan
  | KeyedRowsPlan
  | KeyedRangesPlan
  | MixedRangesPlan
  | NestedHostConditionalRangesPlan
  | NestedHostKeyedRangesPlan
  | NestedHostMixedRangesPlan
  | ComponentIslandPlan;

type CompilerRuntimeFeatureName =
  | "conditional"
  | "host-conditional"
  | "conditional-ranges"
  | "keyed-list"
  | "keyed-rows"
  | "keyed-rows-plain"
  | "keyed-rows-identity"
  | "keyed-rows-membership"
  | "keyed-rows-map-lookup"
  | "keyed-rows-hinted"
  | "keyed-rows-append-only"
  | "keyed-rows-position-hinted"
  | "keyed-rows-plain-position-hinted"
  | "keyed-rows-batch-position-hinted"
  | "keyed-rows-window-position-hinted"
  | "keyed-rows-reorder-hinted"
  | "keyed-rows-plain-reorder-hinted"
  | "keyed-rows-plain-map-reorder-hinted"
  | "keyed-rows-map-reorder-hinted"
  | "keyed-rows-all-hinted"
  | "keyed-rows-mapped-rolling-window-hinted"
  | "keyed-rows-every-hinted"
  | "keyed-rows-batch-every-hinted"
  | "keyed-rows-window-every-hinted"
  | "keyed-rows-filter-hinted"
  | "keyed-rows-filter-only"
  | "keyed-rows-identity-filter-hinted"
  | "keyed-rows-identity-filter-only"
  | "keyed-rows-structural-append-hinted"
  | "keyed-rows-structural-append-map-hinted"
  | "keyed-rows-structural-prepend-hinted"
  | "keyed-rows-structural-prepend-map-hinted"
  | "keyed-rows-prepend-hinted"
  | "keyed-rows-prepend-only"
  | "keyed-rows-filter-prepend-hinted"
  | "keyed-rows-conditional"
  | "keyed-rows-conditional-hinted"
  | "keyed-rows-conditional-position-hinted"
  | "keyed-rows-conditional-batch-position-hinted"
  | "keyed-rows-conditional-window-position-hinted"
  | "keyed-rows-conditional-reorder-hinted"
  | "keyed-rows-conditional-all-hinted"
  | "keyed-rows-conditional-mapped-rolling-window-hinted"
  | "keyed-rows-conditional-every-hinted"
  | "keyed-rows-conditional-batch-every-hinted"
  | "keyed-rows-conditional-window-every-hinted"
  | "keyed-rows-conditional-filter-hinted"
  | "keyed-rows-conditional-structural-append-hinted"
  | "keyed-rows-conditional-structural-append-map-hinted"
  | "keyed-rows-conditional-structural-prepend-hinted"
  | "keyed-rows-conditional-structural-prepend-map-hinted"
  | "keyed-rows-conditional-prepend-hinted"
  | "keyed-rows-conditional-filter-prepend-hinted"
  | "effects"
  | "keyed-rows-host"
  | "keyed-rows-host-hinted"
  | "keyed-rows-host-position-hinted"
  | "keyed-rows-host-batch-position-hinted"
  | "keyed-rows-host-window-position-hinted"
  | "keyed-rows-host-reorder-hinted"
  | "keyed-rows-host-all-hinted"
  | "keyed-rows-host-mapped-rolling-window-hinted"
  | "keyed-rows-host-every-hinted"
  | "keyed-rows-host-batch-every-hinted"
  | "keyed-rows-host-window-every-hinted"
  | "keyed-rows-host-filter-hinted"
  | "keyed-rows-host-structural-append-hinted"
  | "keyed-rows-host-structural-append-map-hinted"
  | "keyed-rows-host-structural-prepend-hinted"
  | "keyed-rows-host-structural-prepend-map-hinted"
  | "keyed-rows-host-prepend-hinted"
  | "keyed-rows-host-filter-prepend-hinted"
  | "keyed-rows-complete"
  | "keyed-rows-complete-hinted"
  | "keyed-rows-complete-position-hinted"
  | "keyed-rows-complete-batch-position-hinted"
  | "keyed-rows-complete-window-position-hinted"
  | "keyed-rows-complete-reorder-hinted"
  | "keyed-rows-complete-all-hinted"
  | "keyed-rows-complete-mapped-rolling-window-hinted"
  | "keyed-rows-complete-every-hinted"
  | "keyed-rows-complete-batch-every-hinted"
  | "keyed-rows-complete-window-every-hinted"
  | "keyed-rows-complete-filter-hinted"
  | "keyed-rows-complete-structural-append-hinted"
  | "keyed-rows-complete-structural-append-map-hinted"
  | "keyed-rows-complete-structural-prepend-hinted"
  | "keyed-rows-complete-structural-prepend-map-hinted"
  | "keyed-rows-complete-prepend-hinted"
  | "keyed-rows-complete-filter-prepend-hinted"
  | "keyed-ranges"
  | "mixed-ranges"
  | "component";

const COMPILER_RUNTIME_FEATURE_EXPORTS: Record<CompilerRuntimeFeatureName, string> = {
  conditional: "conditionalRuntimeFeature",
  "host-conditional": "hostConditionalRuntimeFeature",
  "conditional-ranges": "conditionalRangesRuntimeFeature",
  "keyed-list": "keyedListRuntimeFeature",
  "keyed-rows": "keyedRowsRuntimeFeature",
  "keyed-rows-plain": "keyedRowsPlainRuntimeFeature",
  "keyed-rows-identity": "keyedRowsIdentityRuntimeFeature",
  "keyed-rows-membership": "keyedRowsMembershipRuntimeFeature",
  "keyed-rows-map-lookup": "keyedRowsMapLookupRuntimeFeature",
  "keyed-rows-hinted": "keyedRowsHintedRuntimeFeature",
  "keyed-rows-append-only": "keyedRowsAppendOnlyRuntimeFeature",
  "keyed-rows-position-hinted": "keyedRowsPositionHintedRuntimeFeature",
  "keyed-rows-plain-position-hinted": "keyedRowsPlainPositionHintedRuntimeFeature",
  "keyed-rows-batch-position-hinted": "keyedRowsBatchPositionHintedRuntimeFeature",
  "keyed-rows-window-position-hinted": "keyedRowsWindowPositionHintedRuntimeFeature",
  "keyed-rows-reorder-hinted": "keyedRowsReorderHintedRuntimeFeature",
  "keyed-rows-plain-reorder-hinted": "keyedRowsPlainReorderHintedRuntimeFeature",
  "keyed-rows-plain-map-reorder-hinted": "keyedRowsPlainMapReorderHintedRuntimeFeature",
  "keyed-rows-map-reorder-hinted": "keyedRowsMapReorderHintedRuntimeFeature",
  "keyed-rows-all-hinted": "keyedRowsAllHintedRuntimeFeature",
  "keyed-rows-mapped-rolling-window-hinted": "keyedRowsMappedRollingWindowHintedRuntimeFeature",
  "keyed-rows-every-hinted": "keyedRowsEveryHintedRuntimeFeature",
  "keyed-rows-batch-every-hinted": "keyedRowsBatchEveryHintedRuntimeFeature",
  "keyed-rows-window-every-hinted": "keyedRowsWindowEveryHintedRuntimeFeature",
  "keyed-rows-filter-hinted": "keyedRowsFilterHintedRuntimeFeature",
  "keyed-rows-filter-only": "keyedRowsFilterOnlyRuntimeFeature",
  "keyed-rows-identity-filter-hinted": "keyedRowsIdentityFilterHintedRuntimeFeature",
  "keyed-rows-identity-filter-only": "keyedRowsIdentityFilterOnlyRuntimeFeature",
  "keyed-rows-structural-append-hinted": "keyedRowsStructuralAppendHintedRuntimeFeature",
  "keyed-rows-structural-append-map-hinted": "keyedRowsStructuralAppendMapHintedRuntimeFeature",
  "keyed-rows-structural-prepend-hinted": "keyedRowsStructuralPrependHintedRuntimeFeature",
  "keyed-rows-structural-prepend-map-hinted": "keyedRowsStructuralPrependMapHintedRuntimeFeature",
  "keyed-rows-prepend-hinted": "keyedRowsPrependHintedRuntimeFeature",
  "keyed-rows-prepend-only": "keyedRowsPrependOnlyRuntimeFeature",
  "keyed-rows-filter-prepend-hinted": "keyedRowsFilterPrependHintedRuntimeFeature",
  "keyed-rows-conditional": "keyedRowsConditionalRuntimeFeature",
  "keyed-rows-conditional-hinted": "keyedRowsConditionalHintedRuntimeFeature",
  "keyed-rows-conditional-position-hinted": "keyedRowsConditionalPositionHintedRuntimeFeature",
  "keyed-rows-conditional-batch-position-hinted":
    "keyedRowsConditionalBatchPositionHintedRuntimeFeature",
  "keyed-rows-conditional-window-position-hinted":
    "keyedRowsConditionalWindowPositionHintedRuntimeFeature",
  "keyed-rows-conditional-reorder-hinted": "keyedRowsConditionalReorderHintedRuntimeFeature",
  "keyed-rows-conditional-all-hinted": "keyedRowsConditionalAllHintedRuntimeFeature",
  "keyed-rows-conditional-mapped-rolling-window-hinted":
    "keyedRowsConditionalMappedRollingWindowHintedRuntimeFeature",
  "keyed-rows-conditional-every-hinted": "keyedRowsConditionalEveryHintedRuntimeFeature",
  "keyed-rows-conditional-batch-every-hinted": "keyedRowsConditionalBatchEveryHintedRuntimeFeature",
  "keyed-rows-conditional-window-every-hinted":
    "keyedRowsConditionalWindowEveryHintedRuntimeFeature",
  "keyed-rows-conditional-filter-hinted": "keyedRowsConditionalFilterHintedRuntimeFeature",
  "keyed-rows-conditional-structural-append-hinted":
    "keyedRowsConditionalStructuralAppendHintedRuntimeFeature",
  "keyed-rows-conditional-structural-append-map-hinted":
    "keyedRowsConditionalStructuralAppendMapHintedRuntimeFeature",
  "keyed-rows-conditional-structural-prepend-hinted":
    "keyedRowsConditionalStructuralPrependHintedRuntimeFeature",
  "keyed-rows-conditional-structural-prepend-map-hinted":
    "keyedRowsConditionalStructuralPrependMapHintedRuntimeFeature",
  "keyed-rows-conditional-prepend-hinted": "keyedRowsConditionalPrependHintedRuntimeFeature",
  "keyed-rows-conditional-filter-prepend-hinted":
    "keyedRowsConditionalFilterPrependHintedRuntimeFeature",
  "keyed-rows-host": "keyedRowsHostRuntimeFeature",
  "keyed-rows-host-hinted": "keyedRowsHostHintedRuntimeFeature",
  "keyed-rows-host-position-hinted": "keyedRowsHostPositionHintedRuntimeFeature",
  "keyed-rows-host-batch-position-hinted": "keyedRowsHostBatchPositionHintedRuntimeFeature",
  "keyed-rows-host-window-position-hinted": "keyedRowsHostWindowPositionHintedRuntimeFeature",
  "keyed-rows-host-reorder-hinted": "keyedRowsHostReorderHintedRuntimeFeature",
  "keyed-rows-host-all-hinted": "keyedRowsHostAllHintedRuntimeFeature",
  "keyed-rows-host-mapped-rolling-window-hinted":
    "keyedRowsHostMappedRollingWindowHintedRuntimeFeature",
  "keyed-rows-host-every-hinted": "keyedRowsHostEveryHintedRuntimeFeature",
  "keyed-rows-host-batch-every-hinted": "keyedRowsHostBatchEveryHintedRuntimeFeature",
  "keyed-rows-host-window-every-hinted": "keyedRowsHostWindowEveryHintedRuntimeFeature",
  "keyed-rows-host-filter-hinted": "keyedRowsHostFilterHintedRuntimeFeature",
  "keyed-rows-host-structural-append-hinted": "keyedRowsHostStructuralAppendHintedRuntimeFeature",
  "keyed-rows-host-structural-append-map-hinted":
    "keyedRowsHostStructuralAppendMapHintedRuntimeFeature",
  "keyed-rows-host-structural-prepend-hinted": "keyedRowsHostStructuralPrependHintedRuntimeFeature",
  "keyed-rows-host-structural-prepend-map-hinted":
    "keyedRowsHostStructuralPrependMapHintedRuntimeFeature",
  "keyed-rows-host-prepend-hinted": "keyedRowsHostPrependHintedRuntimeFeature",
  "keyed-rows-host-filter-prepend-hinted": "keyedRowsHostFilterPrependHintedRuntimeFeature",
  "keyed-rows-complete": "keyedRowsCompleteRuntimeFeature",
  "keyed-rows-complete-hinted": "keyedRowsCompleteHintedRuntimeFeature",
  "keyed-rows-complete-position-hinted": "keyedRowsCompletePositionHintedRuntimeFeature",
  "keyed-rows-complete-batch-position-hinted": "keyedRowsCompleteBatchPositionHintedRuntimeFeature",
  "keyed-rows-complete-window-position-hinted":
    "keyedRowsCompleteWindowPositionHintedRuntimeFeature",
  "keyed-rows-complete-reorder-hinted": "keyedRowsCompleteReorderHintedRuntimeFeature",
  "keyed-rows-complete-all-hinted": "keyedRowsCompleteAllHintedRuntimeFeature",
  "keyed-rows-complete-mapped-rolling-window-hinted":
    "keyedRowsCompleteMappedRollingWindowHintedRuntimeFeature",
  "keyed-rows-complete-every-hinted": "keyedRowsCompleteEveryHintedRuntimeFeature",
  "keyed-rows-complete-batch-every-hinted": "keyedRowsCompleteBatchEveryHintedRuntimeFeature",
  "keyed-rows-complete-window-every-hinted": "keyedRowsCompleteWindowEveryHintedRuntimeFeature",
  "keyed-rows-complete-filter-hinted": "keyedRowsCompleteFilterHintedRuntimeFeature",
  "keyed-rows-complete-structural-append-hinted":
    "keyedRowsCompleteStructuralAppendHintedRuntimeFeature",
  "keyed-rows-complete-structural-append-map-hinted":
    "keyedRowsCompleteStructuralAppendMapHintedRuntimeFeature",
  "keyed-rows-complete-structural-prepend-hinted":
    "keyedRowsCompleteStructuralPrependHintedRuntimeFeature",
  "keyed-rows-complete-structural-prepend-map-hinted":
    "keyedRowsCompleteStructuralPrependMapHintedRuntimeFeature",
  "keyed-rows-complete-prepend-hinted": "keyedRowsCompletePrependHintedRuntimeFeature",
  "keyed-rows-complete-filter-prepend-hinted": "keyedRowsCompleteFilterPrependHintedRuntimeFeature",
  "keyed-ranges": "keyedRangesRuntimeFeature",
  "mixed-ranges": "mixedRangesRuntimeFeature",
  component: "componentRuntimeFeature",
  effects: "effectsRuntimeFeature",
};

function runtimeFeaturesForPlans(
  plans: readonly ComposableBlockPlan[],
  keyedUpdateHints: boolean,
  keyedArrayFilterHints: boolean,
  keyedArrayStructuralAppendHints: boolean,
  keyedArrayStructuralAppendMapHints: boolean,
  keyedArrayPrependHints: boolean,
  keyedArrayStructuralPrependHints: boolean,
  keyedArrayStructuralPrependMapHints: boolean,
  keyedArrayPositionHints: boolean,
  keyedArrayBatchInsertHints: boolean,
  keyedArrayWindowReplaceHints: boolean,
  keyedArrayReorderHints: boolean,
  keyedArrayMapReorderHints: boolean,
  keyedArrayMappedRollingWindowChainHints: boolean,
  keyedArrayRollingWindowHints: boolean,
  keyedMapOrAppendHints: boolean,
  keyedArrayAppendOnlyHints: boolean,
): CompilerRuntimeFeatureName[] {
  const features = new Set<CompilerRuntimeFeatureName>();
  let keyedRowsHaveConditionals = false;
  let keyedRowsHaveHostBlocks = false;
  const keyedTargetKinds = new Set<"identity" | "membership" | "map-lookup">();
  for (const plan of plans) {
    if (plan.kind === "keyed-rows") {
      keyedRowsHaveConditionals ||= plan.conditionals.length > 0;
      keyedRowsHaveHostBlocks ||= Boolean(plan.descriptorBlocks?.size);
      for (const binding of plan.bindings) {
        if (binding.identityTarget) keyedTargetKinds.add("identity");
        if (binding.membershipTarget) keyedTargetKinds.add("membership");
        if (binding.mapLookupTarget) keyedTargetKinds.add("map-lookup");
      }
      continue;
    }
    if (plan.kind in COMPILER_RUNTIME_FEATURE_EXPORTS) {
      features.add(plan.kind as CompilerRuntimeFeatureName);
    }
  }
  if (plans.some((plan) => plan.kind === "keyed-rows")) {
    const keyedRowsFeature =
      keyedRowsHaveConditionals && keyedRowsHaveHostBlocks
        ? "keyed-rows-complete"
        : keyedRowsHaveConditionals
          ? "keyed-rows-conditional"
          : keyedRowsHaveHostBlocks
            ? "keyed-rows-host"
            : "keyed-rows";
    const arrayRangeHints =
      keyedArrayRollingWindowHints || keyedArrayFilterHints || keyedArrayPrependHints;
    const needsCombinedStructuralPrependRuntime =
      keyedArrayStructuralPrependHints &&
      (keyedArrayStructuralAppendMapHints ||
        keyedArrayStructuralAppendHints ||
        keyedArrayWindowReplaceHints ||
        keyedArrayBatchInsertHints ||
        keyedArrayPositionHints ||
        keyedArrayReorderHints ||
        keyedArrayRollingWindowHints);
    const hintSuffix = keyedArrayMappedRollingWindowChainHints
      ? "-mapped-rolling-window-hinted"
      : keyedArrayStructuralPrependMapHints
        ? "-structural-prepend-map-hinted"
        : needsCombinedStructuralPrependRuntime
          ? "-structural-prepend-hinted"
          : keyedArrayStructuralAppendMapHints
            ? "-structural-append-map-hinted"
            : keyedArrayStructuralAppendHints
              ? "-structural-append-hinted"
              : keyedArrayWindowReplaceHints
                ? arrayRangeHints || keyedArrayReorderHints
                  ? "-window-every-hinted"
                  : "-window-position-hinted"
                : keyedArrayBatchInsertHints
                  ? arrayRangeHints || keyedArrayReorderHints
                    ? "-batch-every-hinted"
                    : "-batch-position-hinted"
                  : (keyedArrayPositionHints && (arrayRangeHints || keyedArrayReorderHints)) ||
                      (keyedArrayReorderHints && arrayRangeHints)
                    ? "-every-hinted"
                    : keyedArrayRollingWindowHints
                      ? "-all-hinted"
                      : keyedArrayPositionHints
                        ? "-position-hinted"
                        : keyedArrayMapReorderHints && keyedRowsFeature === "keyed-rows"
                          ? "-map-reorder-hinted"
                          : keyedArrayReorderHints
                            ? "-reorder-hinted"
                            : keyedArrayFilterHints && keyedArrayPrependHints
                              ? "-filter-prepend-hinted"
                              : keyedArrayFilterHints
                                ? "-filter-hinted"
                                : keyedArrayPrependHints
                                  ? "-prepend-hinted"
                                  : keyedUpdateHints
                                    ? "-hinted"
                                    : "";
    if (
      keyedRowsFeature === "keyed-rows" &&
      hintSuffix === "-hinted" &&
      keyedTargetKinds.size === 0 &&
      keyedArrayAppendOnlyHints
    ) {
      // Select from accepted rewrites and all keyed plans, not just one list.
      // The suffix excludes structural hints; opaque updates still reconcile.
      features.add("keyed-rows-append-only");
    } else if (
      keyedRowsFeature === "keyed-rows" &&
      hintSuffix === "-filter-hinted" &&
      keyedTargetKinds.size === 0 &&
      !keyedMapOrAppendHints
    ) {
      // Filter and slice share removal hints. Every keyed plan must be plain
      // and target-free; opaque updates still use complete reconciliation.
      features.add("keyed-rows-filter-only");
    } else if (
      keyedRowsFeature === "keyed-rows" &&
      hintSuffix === "-prepend-hinted" &&
      keyedTargetKinds.size === 0 &&
      !keyedMapOrAppendHints
    ) {
      // All keyed plans must be plain and target-free. Mixed/structural hints
      // retain their broader runtime; opaque updates still fully reconcile.
      features.add("keyed-rows-prepend-only");
    } else if (
      keyedRowsFeature === "keyed-rows" &&
      hintSuffix === "-position-hinted" &&
      keyedTargetKinds.size === 0
    ) {
      // Every keyed plan must be target-free. Keep position, map, append,
      // and complete-reconciliation capabilities; broader hints stay separate.
      features.add("keyed-rows-plain-position-hinted");
    } else if (
      keyedRowsFeature === "keyed-rows" &&
      hintSuffix === "-reorder-hinted" &&
      keyedTargetKinds.size === 0
    ) {
      // Every keyed plan must be target-free. Keep the existing reorder,
      // map, append, and complete-reconciliation capabilities.
      features.add("keyed-rows-plain-reorder-hinted");
    } else if (
      keyedRowsFeature === "keyed-rows" &&
      hintSuffix === "-map-reorder-hinted" &&
      keyedTargetKinds.size === 0
    ) {
      // Every keyed plan must be target-free. Preserve mapped/queued reorder
      // hints, standalone map/append updates, and complete reconciliation.
      features.add("keyed-rows-plain-map-reorder-hinted");
    } else if (
      keyedRowsFeature === "keyed-rows" &&
      hintSuffix === "-filter-hinted" &&
      keyedTargetKinds.size === 1 &&
      keyedTargetKinds.has("identity")
    ) {
      // Features are shared by every keyed list in this component. Keep map
      // and append support when any accepted rewrite needs either capability.
      features.add(
        keyedMapOrAppendHints
          ? "keyed-rows-identity-filter-hinted"
          : "keyed-rows-identity-filter-only",
      );
    } else {
      features.add(
        keyedTargetKinds.size <= 1 && keyedRowsFeature === "keyed-rows" && hintSuffix === ""
          ? (`keyed-rows-${[...keyedTargetKinds][0] ?? "plain"}` as CompilerRuntimeFeatureName)
          : (`${keyedRowsFeature}${hintSuffix}` as CompilerRuntimeFeatureName),
      );
    }
  }
  return [...features].sort();
}

interface Candidate {
  name: string;
  path: NodePath<t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression>;
  statementPath: NodePath;
  explicitlySelected: boolean;
}

const SAFE_GLOBAL_CALLS = new Set(["Boolean", "Number", "String"]);
const SAFE_MATH_CALLS = new Set(["abs", "ceil", "floor", "max", "min", "round", "sign", "trunc"]);

function isComponentName(name: string): boolean {
  return /^[A-Z]/.test(name);
}

function isHostElement(element: t.JSXElement): boolean {
  const name = element.openingElement.name;
  return t.isJSXIdentifier(name) && /^[a-z]/.test(name.name);
}

function directiveValues(node: { directives?: readonly t.Directive[] | null }): string[] {
  return (node.directives || []).map((directive) => directive.value.value);
}

function isUseStateCall(
  expression: t.Node | null | undefined,
  useStateNames: ReadonlySet<string>,
  reactNames: ReadonlySet<string>,
): expression is t.CallExpression {
  if (!t.isCallExpression(expression)) return false;
  if (t.isIdentifier(expression.callee)) return useStateNames.has(expression.callee.name);
  return (
    t.isMemberExpression(expression.callee) &&
    !expression.callee.computed &&
    t.isIdentifier(expression.callee.object) &&
    reactNames.has(expression.callee.object.name) &&
    t.isIdentifier(expression.callee.property, { name: "useState" })
  );
}

type MemoHook = "useMemo" | "useCallback";
type EffectHook = "useEffect" | "useLayoutEffect";
/** Hooks that read a context, or with `use` a promise; the compiled wrapper calls them as written. */
type ContextHook = "useContext" | "use";
type ReactHook = MemoHook | "useRef" | EffectHook | ContextHook;

/** The local hook name a call uses, whether imported from react or called on React. */
function reactHookCall(
  expression: t.Node | null | undefined,
  hookNames: ReadonlyMap<string, ReactHook>,
  reactNames: ReadonlySet<string>,
): ReactHook | undefined {
  if (!t.isCallExpression(expression)) return undefined;
  const callee = expression.callee;
  if (t.isIdentifier(callee)) return hookNames.get(callee.name);
  return t.isMemberExpression(callee) &&
    !callee.computed &&
    t.isIdentifier(callee.object) &&
    reactNames.has(callee.object.name) &&
    t.isIdentifier(callee.property) &&
    (callee.property.name === "useMemo" ||
      callee.property.name === "useCallback" ||
      callee.property.name === "useRef" ||
      callee.property.name === "useEffect" ||
      callee.property.name === "useLayoutEffect" ||
      callee.property.name === "useContext" ||
      callee.property.name === "use")
    ? (callee.property.name as ReactHook)
    : undefined;
}

/** Whether an expression names a binding of the module, such as an imported or top-level context. */
function isModuleReference(expression: t.Node, path: NodePath): boolean {
  let root = expression;
  while (t.isMemberExpression(root) && !root.computed) root = root.object;
  if (!t.isIdentifier(root)) return false;
  return Boolean(path.scope.getBinding(root.name)?.scope.path.isProgram());
}

/** A single-field selector on a store whose factory import can be verified in this module. */
function isFarmStoreFieldRead(expression: t.Node | null | undefined, path: NodePath): boolean {
  if (!t.isCallExpression(expression) || expression.arguments.length !== 1) return false;
  const field = expression.arguments[0];
  if (!t.isStringLiteral(field) && !t.isNumericLiteral(field)) return false;
  const method = expression.callee;
  if (
    !t.isMemberExpression(method) ||
    method.computed ||
    !t.isIdentifier(method.property, { name: "use" }) ||
    !t.isIdentifier(method.object)
  )
    return false;
  const binding = path.scope.getBinding(method.object.name);
  if (
    binding?.kind !== "const" ||
    !binding.scope.path.isProgram() ||
    !binding.path.isVariableDeclarator() ||
    !t.isIdentifier(binding.path.node.id)
  )
    return false;
  const init = binding.path.get("init");
  return (
    init.isCallExpression() &&
    init.node.arguments.length === 1 &&
    init.get("callee").referencesImport("@farm.js/core/client", "createStore")
  );
}

function isLiteralDefault(expression: t.Expression): boolean {
  return (
    t.isStringLiteral(expression) ||
    t.isNumericLiteral(expression) ||
    t.isBooleanLiteral(expression) ||
    t.isNullLiteral(expression) ||
    (t.isTemplateLiteral(expression) && expression.expressions.length === 0) ||
    (t.isUnaryExpression(expression, { operator: "-" }) && t.isNumericLiteral(expression.argument))
  );
}

/** Whether a call reads a context with useContext or use and one module-level argument. */
function isContextRead(
  expression: t.Node | null | undefined,
  path: NodePath,
  hookNames: ReadonlyMap<string, ReactHook>,
  reactNames: ReadonlySet<string>,
): expression is t.CallExpression {
  const hook = reactHookCall(expression, hookNames, reactNames);
  if (hook !== "useContext" && hook !== "use") return false;
  const { arguments: args } = expression as t.CallExpression;
  return args.length === 1 && isModuleReference(args[0]!, path);
}

/** Whether an expression evaluates without calls, writes, or functions, so it has no side effects. */
function isSideEffectFree(expression: t.Node): boolean {
  let pure = true;
  t.traverseFast(expression, (node) => {
    if (
      t.isCallExpression(node) ||
      t.isOptionalCallExpression(node) ||
      t.isNewExpression(node) ||
      t.isTaggedTemplateExpression(node) ||
      t.isAssignmentExpression(node) ||
      t.isUpdateExpression(node) ||
      t.isAwaitExpression(node) ||
      t.isYieldExpression(node) ||
      t.isFunction(node) ||
      t.isClass(node) ||
      t.isJSX(node) ||
      t.isUnaryExpression(node, { operator: "delete" })
    ) {
      pure = false;
    }
  });
  return pure;
}

/**
 * Why a call to a custom hook cannot stand in for a context read, or undefined when it can. The
 * compiled wrapper calls it where the component did, and that keeps React's behavior only when
 * the hook reads context and nothing else: a hook with state or effects would change their order
 * against the component's own. So the hook must be defined in this module and never reassigned,
 * take no parameters, and only read context with useContext or use, check the value (throwing
 * when it is missing), and return it, without calls that could have side effects.
 */
function customContextHookReason(
  call: t.CallExpression,
  path: NodePath,
  hookNames: ReadonlyMap<string, ReactHook>,
  reactNames: ReadonlySet<string>,
): string | undefined {
  const name = (call.callee as t.Identifier).name;
  const reason = `custom hook ${name} must be defined in this module, take no parameters, and only read context`;
  if (call.arguments.length > 0) return reason;
  const binding = path.scope.getBinding(name);
  if (!binding?.constant || !binding.scope.path.isProgram()) return reason;
  let hookPath: NodePath<t.Function> | undefined;
  if (binding.path.isFunctionDeclaration()) hookPath = binding.path;
  else if (binding.path.isVariableDeclarator()) {
    const init = binding.path.get("init");
    if (init.isArrowFunctionExpression() || init.isFunctionExpression()) hookPath = init;
  }
  if (!hookPath) return reason;
  const hook = hookPath.node;
  if (hook.params.length > 0 || hook.async || hook.generator) return reason;
  if (!t.isBlockStatement(hook.body)) {
    return isContextRead(hook.body, hookPath, hookNames, reactNames) ? undefined : reason;
  }
  const statements = hook.body.body;
  for (const [index, statement] of statements.entries()) {
    const last = index === statements.length - 1;
    if (t.isReturnStatement(statement) && last) {
      const value = statement.argument;
      if (
        !value ||
        !(isContextRead(value, hookPath, hookNames, reactNames) || isSideEffectFree(value))
      ) {
        return reason;
      }
      continue;
    }
    if (
      t.isVariableDeclaration(statement, { kind: "const" }) &&
      statement.declarations.length === 1 &&
      t.isIdentifier(statement.declarations[0]!.id) &&
      isContextRead(statement.declarations[0]!.init, hookPath, hookNames, reactNames)
    ) {
      continue;
    }
    if (
      t.isIfStatement(statement) &&
      !statement.alternate &&
      isSideEffectFree(statement.test) &&
      (t.isThrowStatement(statement.consequent) ||
        (t.isBlockStatement(statement.consequent) &&
          statement.consequent.body.length === 1 &&
          t.isThrowStatement(statement.consequent.body[0])))
    ) {
      continue;
    }
    return reason;
  }
  return t.isReturnStatement(statements.at(-1)) ? undefined : reason;
}

/**
 * The names a context read binds, or why it cannot compile: `const pattern = useContext(Context)`,
 * `use(Context)`, or a call to a custom hook that only reads context. The compiled wrapper, which
 * is the component's own function, runs the declaration as written, so React reads the context
 * (or, for `use`, a promise, suspending the same component) and the names reach the compiled
 * component as props. Destructuring defaults must be literals, since the wrapper cannot read the
 * component body's locals.
 */
function contextDeclarationNames(
  declaration: t.VariableDeclarator,
  label: string,
): string[] | string {
  const names: string[] = [];
  const collect = (pattern: t.LVal | t.PatternLike): string | undefined => {
    if (t.isIdentifier(pattern)) {
      names.push(pattern.name);
      return undefined;
    }
    if (t.isAssignmentPattern(pattern)) {
      if (!isLiteralDefault(pattern.right)) {
        return `${label} destructuring defaults must be literals`;
      }
      return collect(pattern.left);
    }
    if (t.isRestElement(pattern)) return collect(pattern.argument);
    if (t.isArrayPattern(pattern)) {
      for (const element of pattern.elements) {
        const reason = element ? collect(element) : undefined;
        if (reason) return reason;
      }
      return undefined;
    }
    if (t.isObjectPattern(pattern)) {
      for (const property of pattern.properties) {
        if (t.isObjectProperty(property) && property.computed) {
          return `computed ${label} destructuring is not supported yet`;
        }
        const reason = collect(
          t.isRestElement(property) ? property : (property.value as t.PatternLike),
        );
        if (reason) return reason;
      }
      return undefined;
    }
    return `${label} values must be bound to names`;
  };
  return collect(declaration.id) ?? names;
}

/**
 * The value a useMemo or useCallback call stands for, when a compiled component can use it in
 * place of the call: useMemo's computed expression is read as a derived value, recomputed where
 * it is read, and useCallback's function is a handler. Memoization is a performance hint, so this
 * holds only when the dependency list names every reactive value the callback reads (checked by
 * the caller); undefined means the declaration is not such a call.
 */
function memoHookValue(
  expression: t.Expression,
  hookNames: ReadonlyMap<string, ReactHook>,
  reactNames: ReadonlySet<string>,
): { hook: MemoHook; value: t.Expression; dependencies?: string[] } | string | undefined {
  const hook = reactHookCall(expression, hookNames, reactNames);
  if (hook !== "useMemo" && hook !== "useCallback") return undefined;
  if (!t.isCallExpression(expression)) return undefined;
  const [callback, dependencyList, ...rest] = expression.arguments;
  if (
    rest.length > 0 ||
    (!t.isArrowFunctionExpression(callback) && !t.isFunctionExpression(callback)) ||
    callback.async ||
    callback.generator
  ) {
    return `${hook} needs one inline synchronous callback`;
  }
  let dependencies: string[] | undefined;
  if (dependencyList) {
    if (
      !t.isArrayExpression(dependencyList) ||
      !dependencyList.elements.every((element) => t.isIdentifier(element))
    ) {
      return `${hook} dependencies must be an array of names`;
    }
    dependencies = dependencyList.elements.map((element) => (element as t.Identifier).name);
  }
  if (hook === "useCallback") return { hook, value: callback, dependencies };
  if (callback.params.length > 0) return "useMemo callbacks take no parameters";
  const body = callback.body;
  const value = t.isExpression(body)
    ? body
    : body.body.length === 1 && t.isReturnStatement(body.body[0]) && body.body[0].argument
      ? body.body[0].argument
      : undefined;
  if (!value) return "useMemo callbacks must return one expression";
  return { hook, value, dependencies };
}

/**
 * The component's render scope for its effects: its props, state and refs read from the cells,
 * its derived values and handlers, then each effect callback with its dependency values. Effects
 * close over these as React's close over a render, stale closures included.
 */
function effectScope(
  path: NodePath<t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression>,
  effects: ReadonlyArray<{
    callback: t.ArrowFunctionExpression | t.FunctionExpression;
    dependencies?: t.ArrayExpression;
    layout: boolean;
  }>,
  statesByValue: ReadonlyMap<string, StateBinding>,
  locals: readonly LocalBinding[],
  propsParameter: t.Identifier,
  stateParameter: t.Identifier,
  wrapperNames: readonly string[] = [],
): t.BlockStatement {
  const cell = (index: number, member: "get" | "set") =>
    t.memberExpression(
      t.memberExpression(t.cloneNode(stateParameter), t.numericLiteral(index), true),
      t.identifier(member),
    );
  const statements: t.Statement[] = [];
  const parameter = path.node.params[0];
  if (parameter && !t.isIdentifier(parameter)) {
    statements.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(t.cloneNode(parameter, true) as t.LVal, t.cloneNode(propsParameter)),
      ]),
    );
  }
  // Store field and context reads run in the wrapper, which passes their values in as props.
  if (wrapperNames.length > 0) {
    statements.push(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          t.objectPattern(
            wrapperNames.map((name) =>
              t.objectProperty(t.identifier(name), t.identifier(name), false, true),
            ),
          ),
          t.cloneNode(propsParameter),
        ),
      ]),
    );
  }
  const localsByName = new Map(locals.map((local) => [local.name, local]));
  for (const statement of (path.node.body as t.BlockStatement).body) {
    if (t.isFunctionDeclaration(statement)) {
      statements.push(t.cloneNode(statement, true));
      continue;
    }
    if (!t.isVariableDeclaration(statement)) continue;
    const id = statement.declarations[0].id;
    if (t.isArrayPattern(id)) {
      const [value, setter] = id.elements as [t.Identifier, t.Identifier];
      const index = statesByValue.get(value.name)!.index;
      statements.push(
        t.variableDeclaration("const", [
          t.variableDeclarator(t.identifier(value.name), t.callExpression(cell(index, "get"), [])),
          t.variableDeclarator(t.identifier(setter.name), cell(index, "set")),
        ]),
      );
      continue;
    }
    if (!t.isIdentifier(id)) continue;
    const ref = statesByValue.get(id.name);
    const local = localsByName.get(id.name);
    const value = ref?.ref
      ? t.callExpression(cell(ref.index, "get"), [])
      : local
        ? t.cloneNode(local.value, true)
        : undefined;
    if (value) {
      statements.push(
        t.variableDeclaration("const", [t.variableDeclarator(t.identifier(id.name), value)]),
      );
    }
  }
  statements.push(
    t.returnStatement(
      t.arrayExpression(
        effects.map((effect) =>
          t.arrayExpression([
            t.cloneNode(effect.callback, true),
            effect.dependencies
              ? t.cloneNode(effect.dependencies, true)
              : t.identifier("undefined"),
            ...(effect.layout ? [t.booleanLiteral(true)] : []),
          ]),
        ),
      ),
    ),
  );
  return t.blockStatement(statements);
}

/** A ref the JSX reads outside a handler or a ref attribute, if there is one. */
function refReadDuringRender(
  root: t.JSXElement,
  refNames: ReadonlySet<string>,
): string | undefined {
  let read: string | undefined;
  traverse(expressionFile(cloneExpression(root)), {
    Identifier(path) {
      if (read || !refNames.has(path.node.name) || !path.isReferencedIdentifier()) return;
      if (path.findParent((parent) => parent.isFunction())) return;
      const attribute = path.parentPath?.isJSXExpressionContainer()
        ? path.parentPath.parentPath
        : undefined;
      if (attribute?.isJSXAttribute() && jsxAttributeName(attribute.node) === "ref") return;
      read = path.node.name;
      path.stop();
    },
  });
  return read;
}

function cloneExpression<T extends t.Expression>(expression: T): T {
  return t.cloneNode(expression, true) as T;
}

// These detached trees omit the enclosing component's bindings. When resolving
// a known component local, only bindings inside the expression can shadow it;
// Babel's implicit globals (Math, NaN, undefined, etc.) must not count as locals.
function expressionFile(expression: t.Expression): t.File {
  return t.file(t.program([t.expressionStatement(expression)]));
}

function collectStateDependencies(
  expression: t.Expression,
  statesByValue: ReadonlyMap<string, StateBinding>,
): number[] {
  if (statesByValue.size === 0) return [];
  // Most static expressions cannot reference a reactive local. Reject only
  // proven misses before cloning and building scopes; possible matches still
  // use Babel's full reference/shadowing analysis below. JSX names count too.
  let possible = false;
  t.traverseFast(expression, (node) => {
    if ((t.isIdentifier(node) || t.isJSXIdentifier(node)) && statesByValue.has(node.name)) {
      possible = true;
      return t.traverseFast.stop;
    }
  });
  if (!possible) return [];

  const dependencies = new Set<number>();
  const file = expressionFile(cloneExpression(expression));
  traverse(file, {
    ReferencedIdentifier(path) {
      const state = statesByValue.get(path.node.name);
      if (state && !path.scope.hasBinding(path.node.name, { noGlobals: true }))
        dependencies.add(state.index);
    },
  });
  return [...dependencies].sort((left, right) => left - right);
}

function referencesIdentifier(expression: t.Expression, name: string): boolean {
  // Only proven misses bypass scope analysis. Matching properties, bindings,
  // and JSX names still need the existing reference/shadowing checks below.
  let possible = false;
  t.traverseFast(expression, (node) => {
    if ((t.isIdentifier(node) || t.isJSXIdentifier(node)) && node.name === name) {
      possible = true;
      return t.traverseFast.stop;
    }
  });
  if (!possible) return false;

  let referenced = false;
  traverse(expressionFile(cloneExpression(expression)), {
    ReferencedIdentifier(path) {
      if (path.node.name === name && !path.scope.hasBinding(name, { noGlobals: true })) {
        referenced = true;
      }
    },
  });
  return referenced;
}

function rewriteFreeIdentifierNames<T extends t.Expression>(
  expression: T,
  replacements: ReadonlyMap<string, t.Identifier>,
): T {
  if (replacements.size === 0) return cloneExpression(expression);
  const file = expressionFile(cloneExpression(expression));
  traverse(file, {
    ReferencedIdentifier(path) {
      if (path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      const replacement = replacements.get(path.node.name);
      if (!replacement) return;
      path.replaceWith(t.cloneNode(replacement));
      path.skip();
    },
  });
  return (file.program.body[0] as t.ExpressionStatement).expression as T;
}

function keyedIdentityTarget(
  binding: PendingKeyedRowBinding,
  keyCallback: t.ArrowFunctionExpression | t.FunctionExpression,
  renderCallback: t.ArrowFunctionExpression | t.FunctionExpression,
  reactiveByValue: ReadonlyMap<string, StateBinding>,
  structureDependencies: ReadonlySet<number>,
): PendingKeyedRowBinding["identityTarget"] {
  const dependencies = binding.dependencies || [];
  if (dependencies.length !== 1 || structureDependencies.has(dependencies[0])) return undefined;
  const keyExpression = returnedExpression(keyCallback);
  const keyItem = keyCallback.params[0];
  const rowItem = renderCallback.params[0];
  if (!keyExpression || !t.isIdentifier(keyItem) || !t.isIdentifier(rowItem)) return undefined;

  const replacements = new Map<string, t.Identifier>([[keyItem.name, rowItem]]);
  const keyIndex = keyCallback.params[1];
  const rowIndex = renderCallback.params[1];
  if (t.isIdentifier(keyIndex) && t.isIdentifier(rowIndex)) {
    replacements.set(keyIndex.name, rowIndex);
  }
  const rowKeyExpression = rewriteFreeIdentifierNames(keyExpression, replacements);
  const file = expressionFile(cloneExpression(binding.value));
  let target: StateBinding | undefined;
  let valid = true;
  let comparisons = 0;
  traverse(file, {
    ReferencedIdentifier(path) {
      if (!valid || path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      const reactive = reactiveByValue.get(path.node.name);
      if (!reactive) return;
      if (reactive.index !== dependencies[0] || (target && target !== reactive)) {
        valid = false;
        path.stop();
        return;
      }
      const parent = path.parentPath;
      if (
        !parent.isBinaryExpression() ||
        (parent.node.operator !== "===" && parent.node.operator !== "!==")
      ) {
        valid = false;
        path.stop();
        return;
      }
      const other = parent.node.left === path.node ? parent.node.right : parent.node.left;
      if (!t.isExpression(other) || !t.isNodesEquivalent(other, rowKeyExpression)) {
        valid = false;
        path.stop();
        return;
      }
      target = reactive;
      comparisons += 1;
    },
  });
  return valid && target && comparisons > 0
    ? { dependency: target.index, value: t.identifier(target.valueName) }
    : undefined;
}

function isPotentialKeyedMembershipCall(
  expression: t.CallExpression,
  reactiveByValue: ReadonlyMap<string, StateBinding>,
): boolean {
  if (
    expression.arguments.length !== 1 ||
    !t.isExpression(expression.arguments[0]) ||
    !t.isMemberExpression(expression.callee) ||
    expression.callee.computed ||
    !t.isIdentifier(expression.callee.object) ||
    !t.isIdentifier(expression.callee.property, { name: "has" })
  ) {
    return false;
  }
  const reactive = reactiveByValue.get(expression.callee.object.name);
  return Boolean(reactive?.setterName);
}

function containsPotentialKeyedMembershipCall(
  expression: t.Expression,
  reactiveByValue: ReadonlyMap<string, StateBinding>,
): boolean {
  // Presence is syntactic only; keyedMembershipTarget still proves scope and ownership.
  let found = false;
  t.traverseFast(expression, (node) => {
    if (!t.isCallExpression(node) || !isPotentialKeyedMembershipCall(node, reactiveByValue)) return;
    found = true;
    return t.traverseFast.stop;
  });
  return found;
}

function isPotentialKeyedMapLookupCall(
  expression: t.CallExpression,
  reactiveByValue: ReadonlyMap<string, StateBinding>,
): boolean {
  if (
    expression.arguments.length !== 1 ||
    !t.isExpression(expression.arguments[0]) ||
    !t.isMemberExpression(expression.callee) ||
    expression.callee.computed ||
    !t.isIdentifier(expression.callee.object) ||
    !t.isIdentifier(expression.callee.property, { name: "get" })
  ) {
    return false;
  }
  const reactive = reactiveByValue.get(expression.callee.object.name);
  return Boolean(reactive?.setterName);
}

function containsPotentialKeyedMapLookupCall(
  expression: t.Expression,
  reactiveByValue: ReadonlyMap<string, StateBinding>,
): boolean {
  // Presence is syntactic only; keyedMapLookupTarget still proves scope and ownership.
  let found = false;
  t.traverseFast(expression, (node) => {
    if (!t.isCallExpression(node) || !isPotentialKeyedMapLookupCall(node, reactiveByValue)) return;
    found = true;
    return t.traverseFast.stop;
  });
  return found;
}

function keyedMembershipTarget(
  binding: PendingKeyedRowBinding,
  keyCallback: t.ArrowFunctionExpression | t.FunctionExpression,
  renderCallback: t.ArrowFunctionExpression | t.FunctionExpression,
  reactiveByValue: ReadonlyMap<string, StateBinding>,
  structureDependencies: ReadonlySet<number>,
): PendingKeyedRowBinding["membershipTarget"] {
  const dependencies = binding.dependencies || [];
  if (dependencies.length !== 1 || structureDependencies.has(dependencies[0])) return undefined;
  const keyExpression = returnedExpression(keyCallback);
  const keyItem = keyCallback.params[0];
  const rowItem = renderCallback.params[0];
  if (!keyExpression || !t.isIdentifier(keyItem) || !t.isIdentifier(rowItem)) return undefined;

  const replacements = new Map<string, t.Identifier>([[keyItem.name, rowItem]]);
  const keyIndex = keyCallback.params[1];
  const rowIndex = renderCallback.params[1];
  if (t.isIdentifier(keyIndex) && t.isIdentifier(rowIndex)) {
    replacements.set(keyIndex.name, rowIndex);
  }
  const rowKeyExpression = rewriteFreeIdentifierNames(keyExpression, replacements);
  const file = expressionFile(cloneExpression(binding.value));
  let target: StateBinding | undefined;
  let valid = true;
  let calls = 0;
  traverse(file, {
    ReferencedIdentifier(path) {
      if (!valid || path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      const reactive = reactiveByValue.get(path.node.name);
      if (!reactive) return;
      const member = path.parentPath;
      const call = member.parentPath;
      if (
        !reactive.setterName ||
        reactive.index !== dependencies[0] ||
        (target && target !== reactive) ||
        !member.isMemberExpression() ||
        member.node.object !== path.node ||
        member.node.computed ||
        !t.isIdentifier(member.node.property, { name: "has" }) ||
        !call ||
        !call.isCallExpression() ||
        call.node.callee !== member.node ||
        call.node.arguments.length !== 1 ||
        !t.isExpression(call.node.arguments[0]) ||
        !t.isNodesEquivalent(call.node.arguments[0], rowKeyExpression)
      ) {
        valid = false;
        path.stop();
        return;
      }
      target = reactive;
      calls += 1;
    },
  });
  return valid && target && calls > 0
    ? { dependency: target.index, value: t.identifier(target.valueName) }
    : undefined;
}

function keyedMapLookupTarget(
  binding: PendingKeyedRowBinding,
  keyCallback: t.ArrowFunctionExpression | t.FunctionExpression,
  renderCallback: t.ArrowFunctionExpression | t.FunctionExpression,
  reactiveByValue: ReadonlyMap<string, StateBinding>,
  structureDependencies: ReadonlySet<number>,
): PendingKeyedRowBinding["mapLookupTarget"] {
  const dependencies = binding.dependencies || [];
  if (dependencies.length !== 1 || structureDependencies.has(dependencies[0])) return undefined;
  const keyExpression = returnedExpression(keyCallback);
  const keyItem = keyCallback.params[0];
  const rowItem = renderCallback.params[0];
  if (!keyExpression || !t.isIdentifier(keyItem) || !t.isIdentifier(rowItem)) return undefined;

  const replacements = new Map<string, t.Identifier>([[keyItem.name, rowItem]]);
  const keyIndex = keyCallback.params[1];
  const rowIndex = renderCallback.params[1];
  if (t.isIdentifier(keyIndex) && t.isIdentifier(rowIndex)) {
    replacements.set(keyIndex.name, rowIndex);
  }
  const rowKeyExpression = rewriteFreeIdentifierNames(keyExpression, replacements);
  const file = expressionFile(cloneExpression(binding.value));
  let target: StateBinding | undefined;
  let valid = true;
  let calls = 0;
  traverse(file, {
    ReferencedIdentifier(path) {
      if (!valid || path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      const reactive = reactiveByValue.get(path.node.name);
      if (!reactive) return;
      const member = path.parentPath;
      const call = member.parentPath;
      if (
        !reactive.setterName ||
        reactive.index !== dependencies[0] ||
        (target && target !== reactive) ||
        !member.isMemberExpression() ||
        member.node.object !== path.node ||
        member.node.computed ||
        !t.isIdentifier(member.node.property, { name: "get" }) ||
        !call ||
        !call.isCallExpression() ||
        call.node.callee !== member.node ||
        call.node.arguments.length !== 1 ||
        !t.isExpression(call.node.arguments[0]) ||
        !t.isNodesEquivalent(call.node.arguments[0], rowKeyExpression)
      ) {
        valid = false;
        path.stop();
        return;
      }
      target = reactive;
      calls += 1;
    },
  });
  return valid && target && calls > 0
    ? { dependency: target.index, value: t.identifier(target.valueName) }
    : undefined;
}

function collectReferencedLocals(expression: t.Expression, names: ReadonlySet<string>): string[] {
  if (names.size === 0) return [];
  // Only proven misses bypass cloning and scope construction. Matching binding,
  // property, and JSX names still require the full reference analysis below.
  let possible = false;
  t.traverseFast(expression, (node) => {
    if ((t.isIdentifier(node) || t.isJSXIdentifier(node)) && names.has(node.name)) {
      possible = true;
      return t.traverseFast.stop;
    }
  });
  if (!possible) return [];

  const references = new Set<string>();
  traverse(expressionFile(cloneExpression(expression)), {
    ReferencedIdentifier(path) {
      if (
        names.has(path.node.name) &&
        !path.scope.hasBinding(path.node.name, { noGlobals: true })
      ) {
        references.add(path.node.name);
      }
    },
  });
  return [...references];
}

function rewriteDerivedAccess<T extends t.Expression>(
  expression: T,
  derivedByName: ReadonlyMap<string, t.Expression>,
): T {
  if (derivedByName.size === 0) return cloneExpression(expression);
  const file = expressionFile(cloneExpression(expression));
  traverse(file, {
    ReferencedIdentifier(path) {
      if (path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      const derived = derivedByName.get(path.node.name);
      if (!derived) return;
      path.replaceWith(cloneExpression(derived));
      path.skip();
    },
  });
  return (file.program.body[0] as t.ExpressionStatement).expression as T;
}

function rewriteDestructuredPropAccess<T extends t.Expression>(
  expression: T,
  names: ReadonlySet<string>,
  propsParameter: t.Identifier,
): T {
  if (names.size === 0) return cloneExpression(expression);
  const file = expressionFile(cloneExpression(expression));
  traverse(file, {
    ReferencedIdentifier(path) {
      if (!names.has(path.node.name) || path.scope.hasBinding(path.node.name, { noGlobals: true }))
        return;
      if (path.parentPath.isJSXOpeningElement() || path.parentPath.isJSXClosingElement()) return;
      path.replaceWith(
        t.memberExpression(t.cloneNode(propsParameter), t.identifier(path.node.name)),
      );
      path.skip();
    },
  });
  return (file.program.body[0] as t.ExpressionStatement).expression as T;
}

function collectDestructuredPropNames(
  expression: t.Expression,
  names: ReadonlySet<string>,
  propsParameter: t.Identifier,
): Set<string> {
  const referenced = new Set<string>();
  if (names.size === 0) return referenced;
  traverse(expressionFile(cloneExpression(expression)), {
    MemberExpression(path) {
      const { object, property, computed } = path.node;
      if (
        computed ||
        !t.isIdentifier(object, { name: propsParameter.name }) ||
        !t.isIdentifier(property) ||
        !names.has(property.name)
      ) {
        return;
      }
      referenced.add(property.name);
    },
  });
  return referenced;
}

function rewriteTrackedPropAccess<T extends t.Expression>(
  expression: T,
  propsParameter: t.Identifier,
  bindingsByName: ReadonlyMap<string, PropBinding>,
): T {
  if (bindingsByName.size === 0) return cloneExpression(expression);
  const file = expressionFile(cloneExpression(expression));
  traverse(file, {
    MemberExpression(path) {
      const { object, property, computed } = path.node;
      if (
        computed ||
        !t.isIdentifier(object, { name: propsParameter.name }) ||
        !t.isIdentifier(property)
      ) {
        return;
      }
      const binding = bindingsByName.get(property.name);
      if (!binding) return;
      path.replaceWith(t.identifier(binding.valueName));
      path.skip();
    },
  });
  return (file.program.body[0] as t.ExpressionStatement).expression as T;
}

function rewriteHandlerAccess(
  root: t.JSXElement,
  handlersByName: ReadonlyMap<string, HandlerBinding>,
): { root?: t.JSXElement; reason?: string } {
  if (handlersByName.size === 0) return { root: t.cloneNode(root, true) };
  const file = expressionFile(t.cloneNode(root, true));
  let reason: string | undefined;
  traverse(file, {
    ReferencedIdentifier(path) {
      if (reason || path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      const handler = handlersByName.get(path.node.name);
      if (!handler) return;
      const container = path.parentPath;
      const attribute = container.parentPath;
      const eventName = attribute?.isJSXAttribute() && jsxAttributeName(attribute.node);
      if (
        container.isJSXExpressionContainer() &&
        container.node.expression === path.node &&
        eventName &&
        /^on[A-Z]/.test(eventName)
      ) {
        path.replaceWith(t.cloneNode(handler.value, true));
        path.skip();
        return;
      }

      const call =
        container.isCallExpression() && container.node.callee === path.node ? container : null;
      const event = call && findContainingEvent(call);
      const eventExpression =
        event?.node.value &&
        t.isJSXExpressionContainer(event.node.value) &&
        event.node.value.expression;
      const isInsideInlineHandler =
        eventExpression &&
        (t.isArrowFunctionExpression(eventExpression) || t.isFunctionExpression(eventExpression)) &&
        Boolean(call?.findParent((parent) => parent.node === eventExpression));
      if (!call || !event || !isInsideInlineHandler) {
        reason = `event handler ${handler.name} must be passed directly to a JSX event or called inside its inline handler`;
        path.stop();
        return;
      }
      path.replaceWith(t.cloneNode(handler.value, true));
      path.skip();
    },
  });
  return reason
    ? { reason }
    : {
        root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
      };
}

function isSafeCompilerCall(
  expression: t.CallExpression,
  safeGlobals: ReadonlySet<string>,
): boolean {
  if (t.isIdentifier(expression.callee)) {
    return safeGlobals.has(expression.callee.name) && SAFE_GLOBAL_CALLS.has(expression.callee.name);
  }
  if (!t.isMemberExpression(expression.callee) || expression.callee.computed) return false;
  const { object, property } = expression.callee;
  if (!t.isIdentifier(object) || !t.isIdentifier(property) || !safeGlobals.has(object.name)) {
    return false;
  }
  // JSON.stringify reads its value like String() does (calling toJSON where String calls
  // toString); a replacer function or array argument is rejected with the other arguments.
  if (object.name === "JSON") return property.name === "stringify";
  return object.name === "Math" && SAFE_MATH_CALLS.has(property.name);
}

function validateDerivedExpression(
  expression: t.Expression,
  safeGlobals: ReadonlySet<string>,
  additionalSafeCall?: (expression: t.CallExpression) => boolean,
): string | undefined {
  let unsupported: string | undefined;
  const reject = (reason: string, path: NodePath) => {
    unsupported = reason;
    path.stop();
  };

  traverse(expressionFile(cloneExpression(expression)), {
    ArrayExpression: (path) => reject("array literals", path),
    AssignmentExpression: (path) => reject("assignments", path),
    AwaitExpression: (path) => reject("await expressions", path),
    CallExpression(path) {
      if (isSafeCompilerCall(path.node, safeGlobals) || additionalSafeCall?.(path.node)) return;
      // The length of a safe collection pipeline (`items.filter((item) => item.done).length`) is a
      // pure number: the pipeline and its callbacks pass the same checks as a derived collection.
      if (isCollectionPipelineLength(path)) {
        const unsupported = validateCollectionPipeline(path.node, safeGlobals);
        if (unsupported) reject(unsupported, path);
        else path.skip();
        return;
      }
      reject("function calls", path);
    },
    ClassExpression: (path) => reject("class expressions", path),
    Function: (path) => reject("function expressions", path),
    JSXElement: (path) => reject("JSX", path),
    JSXFragment: (path) => reject("JSX", path),
    NewExpression: (path) => reject("constructor calls", path),
    ObjectExpression: (path) => reject("object literals", path),
    OptionalCallExpression: (path) => reject("function calls", path),
    TaggedTemplateExpression: (path) => reject("tagged templates", path),
    ThisExpression: (path) => reject("this expressions", path),
    UnaryExpression(path) {
      if (path.node.operator === "delete") reject("delete expressions", path);
    },
    UpdateExpression: (path) => reject("update expressions", path),
    YieldExpression: (path) => reject("yield expressions", path),
  });

  return unsupported;
}

function findContainingEvent(path: NodePath): NodePath<t.JSXAttribute> | null {
  const attribute = path.findParent((parent) => parent.isJSXAttribute());
  if (!attribute?.isJSXAttribute() || !t.isJSXIdentifier(attribute.node.name)) return null;
  return /^on[A-Z]/.test(attribute.node.name.name) ? attribute : null;
}

function validateSetterUsage(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
): string | undefined {
  const file = expressionFile(t.cloneNode(root, true));
  let reason: string | undefined;
  traverse(file, {
    ReferencedIdentifier(path) {
      if (reason) return;
      const state = statesBySetter.get(path.node.name);
      if (!state || path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      const parent = path.parentPath;
      if (
        !parent.isCallExpression() ||
        parent.node.callee !== path.node ||
        !findContainingEvent(parent)
      ) {
        reason = `${state.setterName} must be called inside a JSX event handler`;
      }
    },
  });
  return reason;
}

function isUnchangedMapItem(expression: t.Expression, item: t.Identifier): boolean {
  return t.isIdentifier(expression, { name: item.name });
}

function isSafeKeyedMapReplacement(
  expression: t.Expression,
  item: t.Identifier,
  safeGlobals: ReadonlySet<string>,
): boolean {
  if (!t.isObjectExpression(expression)) return false;
  let spreadsItem = false;
  for (const property of expression.properties) {
    if (t.isSpreadElement(property)) {
      if (!t.isIdentifier(property.argument, { name: item.name })) return false;
      spreadsItem = true;
      continue;
    }
    if (!t.isObjectProperty(property) || property.computed || !t.isExpression(property.value)) {
      return false;
    }
    if (validateDerivedExpression(property.value, safeGlobals)) return false;
  }
  return spreadsItem;
}

type SafeKeyedMapBranchProof = { replacement: boolean; unchanged: boolean };

function mergeSafeKeyedMapBranchProofs(
  left: SafeKeyedMapBranchProof,
  right: SafeKeyedMapBranchProof,
): SafeKeyedMapBranchProof {
  return {
    replacement: left.replacement || right.replacement,
    unchanged: left.unchanged || right.unchanged,
  };
}

function proveSafeKeyedMapExpression(
  expression: t.Expression,
  item: t.Identifier,
  safeGlobals: ReadonlySet<string>,
): SafeKeyedMapBranchProof | undefined {
  if (isUnchangedMapItem(expression, item)) return { replacement: false, unchanged: true };
  if (isSafeKeyedMapReplacement(expression, item, safeGlobals)) {
    return { replacement: true, unchanged: false };
  }
  if (!t.isConditionalExpression(expression)) return undefined;
  if (validateDerivedExpression(expression.test, safeGlobals)) return undefined;
  const consequent = proveSafeKeyedMapExpression(expression.consequent, item, safeGlobals);
  const alternate = proveSafeKeyedMapExpression(expression.alternate, item, safeGlobals);
  return consequent && alternate ? mergeSafeKeyedMapBranchProofs(consequent, alternate) : undefined;
}

function proveSafeKeyedMapStatement(
  statement: t.Statement,
  item: t.Identifier,
  safeGlobals: ReadonlySet<string>,
): SafeKeyedMapBranchProof | undefined {
  return t.isBlockStatement(statement)
    ? proveSafeKeyedMapStatements(statement.body, item, safeGlobals)
    : proveSafeKeyedMapStatements([statement], item, safeGlobals);
}

function isSafeKeyedMapConstDeclaration(
  statement: t.VariableDeclaration,
  item: t.Identifier,
  safeGlobals: ReadonlySet<string>,
): boolean {
  return (
    statement.kind === "const" &&
    statement.declarations.length > 0 &&
    statement.declarations.every(
      (declaration) =>
        t.isIdentifier(declaration.id) &&
        declaration.id.name !== item.name &&
        !safeGlobals.has(declaration.id.name) &&
        declaration.init != null &&
        t.isExpression(declaration.init) &&
        !validateDerivedExpression(declaration.init, safeGlobals),
    )
  );
}

function proveSafeKeyedMapSwitchStatement(
  statement: t.SwitchStatement,
  item: t.Identifier,
  safeGlobals: ReadonlySet<string>,
): SafeKeyedMapBranchProof | undefined {
  if (
    validateDerivedExpression(statement.discriminant, safeGlobals) ||
    statement.cases.filter((switchCase) => switchCase.test === null).length !== 1
  ) {
    return undefined;
  }

  let proof: SafeKeyedMapBranchProof | undefined;
  for (const [index, switchCase] of statement.cases.entries()) {
    if (switchCase.test && validateDerivedExpression(switchCase.test, safeGlobals)) {
      return undefined;
    }
    if (switchCase.consequent.length === 0) {
      if (index === statement.cases.length - 1) return undefined;
      continue;
    }
    const branch =
      switchCase.consequent.length === 1 && t.isBlockStatement(switchCase.consequent[0])
        ? proveSafeKeyedMapStatement(switchCase.consequent[0], item, safeGlobals)
        : proveSafeKeyedMapStatements(switchCase.consequent, item, safeGlobals);
    if (!branch) return undefined;
    proof = proof ? mergeSafeKeyedMapBranchProofs(proof, branch) : branch;
  }
  return proof;
}

function proveSafeKeyedMapStatements(
  statements: readonly t.Statement[],
  item: t.Identifier,
  safeGlobals: ReadonlySet<string>,
): SafeKeyedMapBranchProof | undefined {
  const [statement, ...remaining] = statements;
  if (!statement) return undefined;
  if (t.isReturnStatement(statement)) {
    if (remaining.length > 0 || !statement.argument || !t.isExpression(statement.argument)) {
      return undefined;
    }
    return proveSafeKeyedMapExpression(statement.argument, item, safeGlobals);
  }
  if (t.isVariableDeclaration(statement)) {
    return isSafeKeyedMapConstDeclaration(statement, item, safeGlobals)
      ? proveSafeKeyedMapStatements(remaining, item, safeGlobals)
      : undefined;
  }
  if (t.isSwitchStatement(statement)) {
    return remaining.length === 0
      ? proveSafeKeyedMapSwitchStatement(statement, item, safeGlobals)
      : undefined;
  }
  if (!t.isIfStatement(statement) || validateDerivedExpression(statement.test, safeGlobals)) {
    return undefined;
  }

  const consequent = proveSafeKeyedMapStatement(statement.consequent, item, safeGlobals);
  const alternate = statement.alternate
    ? remaining.length === 0
      ? proveSafeKeyedMapStatement(statement.alternate, item, safeGlobals)
      : undefined
    : proveSafeKeyedMapStatements(remaining, item, safeGlobals);
  return consequent && alternate ? mergeSafeKeyedMapBranchProofs(consequent, alternate) : undefined;
}

function isSafeKeyedMapBody(
  body: t.BlockStatement | t.Expression,
  item: t.Identifier,
  safeGlobals: ReadonlySet<string>,
): boolean {
  const proof = t.isBlockStatement(body)
    ? proveSafeKeyedMapStatements(body.body, item, safeGlobals)
    : proveSafeKeyedMapExpression(body, item, safeGlobals);
  return Boolean(proof?.replacement && proof.unchanged);
}

function keyedMapUpdatePipeline(
  expression: t.Expression,
  parameterName: string,
  safeGlobals: ReadonlySet<string>,
): readonly t.ArrowFunctionExpression[] | undefined {
  const outerCallbacks: t.ArrowFunctionExpression[] = [];
  let current = expression;
  while (
    t.isCallExpression(current) &&
    current.arguments.length === 1 &&
    t.isMemberExpression(current.callee) &&
    !current.callee.computed &&
    t.isIdentifier(current.callee.property, { name: "map" }) &&
    t.isExpression(current.callee.object)
  ) {
    const callback = current.arguments[0];
    if (
      !t.isArrowFunctionExpression(callback) ||
      callback.async ||
      callback.generator ||
      callback.params.length === 0 ||
      callback.params.length > 3 ||
      callback.params.some((parameter) => !t.isIdentifier(parameter)) ||
      !isSafeKeyedMapBody(callback.body, callback.params[0] as t.Identifier, safeGlobals)
    ) {
      return undefined;
    }
    outerCallbacks.push(callback);
    current = current.callee.object;
  }
  if (!t.isIdentifier(current, { name: parameterName }) || outerCallbacks.length === 0) {
    return undefined;
  }
  return outerCallbacks.reverse();
}

// Hint passes may borrow the unchanged root when their eligibility set is empty.
// Callers adopt a returned root only after a positive rewrite count and successful
// reanalysis. Any pass that can mutate still clones before traversing.
function rewriteKeyedMapUpdateHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): { root: t.JSXElement; count: number } {
  if (hintedStateIndices.size === 0) return { root, count: 0 };
  const file = expressionFile(t.cloneNode(root, true));
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const updateExpression = returnedExpression(updater);
      if (!updateExpression) return;
      const callbacks = keyedMapUpdatePipeline(
        updateExpression,
        updater.params[0].name,
        safeGlobals,
      );
      if (!callbacks) return;

      const previous = t.cloneNode(updater.params[0]);
      const pipelineValue = path.scope.generateUidIdentifier("farmMapValue");
      const applyMap = path.scope.generateUidIdentifier("farmApplyMap");
      const statements: t.Statement[] = [];
      let current: t.Expression = t.cloneNode(pipelineValue);
      for (let index = 0; index < callbacks.length; index += 1) {
        const method = path.scope.generateUidIdentifier(`farmMap${index + 1}`);
        const nextValue = path.scope.generateUidIdentifier(`farmMappedItems${index + 1}`);
        statements.push(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(method),
              t.memberExpression(t.cloneNode(current), t.identifier("map")),
            ),
          ]),
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(nextValue),
              t.callExpression(t.cloneNode(applyMap), [
                t.cloneNode(current),
                t.cloneNode(method),
                t.cloneNode(callbacks[index], true),
              ]),
            ),
          ]),
        );
        current = nextValue;
      }
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.callExpression(t.cloneNode(helperIdentifier()), [
          t.cloneNode(previous),
          t.arrowFunctionExpression(
            [t.cloneNode(pipelineValue), t.cloneNode(applyMap)],
            t.blockStatement([...statements, t.returnStatement(t.cloneNode(current))]),
          ),
        ]),
      );
      count += callbacks.length;
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
  };
}

function rewriteKeyedArrayAppendHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): { root: t.JSXElement; count: number } {
  if (hintedStateIndices.size === 0) return { root, count: 0 };
  const file = expressionFile(t.cloneNode(root, true));
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const updateExpression = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !t.isArrayExpression(updateExpression) ||
        updateExpression.elements.length < 2 ||
        updateExpression.elements.some((element) => element === null) ||
        !t.isSpreadElement(updateExpression.elements[0]) ||
        !t.isIdentifier(updateExpression.elements[0].argument, {
          name: updater.params[0].name,
        })
      ) {
        return;
      }
      const safeAppendValue = (value: t.Expression): boolean => {
        if (t.isArrayExpression(value)) {
          return value.elements.every(
            (element) =>
              element !== null &&
              !t.isJSXNamespacedName(element) &&
              !t.isArgumentPlaceholder(element) &&
              safeAppendValue(t.isSpreadElement(element) ? element.argument : element),
          );
        }
        if (t.isObjectExpression(value)) {
          return value.properties.every((property) => {
            if (t.isSpreadElement(property)) return safeAppendValue(property.argument);
            if (!t.isObjectProperty(property) || !t.isExpression(property.value)) return false;
            return (
              (!property.computed ||
                (t.isExpression(property.key) && safeAppendValue(property.key))) &&
              safeAppendValue(property.value)
            );
          });
        }
        return validateDerivedExpression(value, safeGlobals) === undefined;
      };
      if (
        updateExpression.elements.slice(1).some((element) => {
          if (!element || t.isJSXNamespacedName(element) || t.isArgumentPlaceholder(element)) {
            return true;
          }
          return !safeAppendValue(t.isSpreadElement(element) ? element.argument : element);
        })
      ) {
        return;
      }

      const previous = t.cloneNode(updater.params[0]);
      const nextValue = path.scope.generateUidIdentifier("farmNextItems");
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(t.cloneNode(nextValue), t.cloneNode(updateExpression, true)),
          ]),
          t.returnStatement(
            t.callExpression(t.cloneNode(helperIdentifier()), [
              t.cloneNode(previous),
              t.cloneNode(nextValue),
            ]),
          ),
        ]),
      );
      count += 1;
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
  };
}

function rewriteKeyedArrayPrependHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): { root: t.JSXElement; count: number; stateIndices: ReadonlySet<number> } {
  if (hintedStateIndices.size === 0) {
    return { root, count: 0, stateIndices: new Set() };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const updateExpression = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !t.isArrayExpression(updateExpression) ||
        updateExpression.elements.length < 2 ||
        updateExpression.elements.some((element) => element === null)
      ) {
        return;
      }
      const suffix = updateExpression.elements[updateExpression.elements.length - 1];
      if (
        !t.isSpreadElement(suffix) ||
        !t.isIdentifier(suffix.argument, { name: updater.params[0].name })
      ) {
        return;
      }
      const safePrependValue = (value: t.Expression): boolean => {
        if (t.isArrayExpression(value)) {
          return value.elements.every(
            (element) =>
              element !== null &&
              !t.isJSXNamespacedName(element) &&
              !t.isArgumentPlaceholder(element) &&
              safePrependValue(t.isSpreadElement(element) ? element.argument : element),
          );
        }
        if (t.isObjectExpression(value)) {
          return value.properties.every((property) => {
            if (t.isSpreadElement(property)) return safePrependValue(property.argument);
            if (!t.isObjectProperty(property) || !t.isExpression(property.value)) return false;
            return (
              (!property.computed ||
                (t.isExpression(property.key) && safePrependValue(property.key))) &&
              safePrependValue(property.value)
            );
          });
        }
        return validateDerivedExpression(value, safeGlobals) === undefined;
      };
      if (
        updateExpression.elements.slice(0, -1).some((element) => {
          if (!element || t.isJSXNamespacedName(element) || t.isArgumentPlaceholder(element)) {
            return true;
          }
          return !safePrependValue(t.isSpreadElement(element) ? element.argument : element);
        })
      ) {
        return;
      }

      const previous = t.cloneNode(updater.params[0]);
      const nextValue = path.scope.generateUidIdentifier("farmNextItems");
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(t.cloneNode(nextValue), t.cloneNode(updateExpression, true)),
          ]),
          t.returnStatement(
            t.callExpression(t.cloneNode(helperIdentifier()), [
              t.cloneNode(previous),
              t.cloneNode(nextValue),
            ]),
          ),
        ]),
      );
      count += 1;
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
    stateIndices,
  };
}

function rewriteKeyedArrayRollingWindowHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  sliceHelperIdentifier: HelperIdentifier,
  rollingWindowHelperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): { root: t.JSXElement; count: number; stateIndices: ReadonlySet<number> } {
  if (hintedStateIndices.size === 0) {
    return { root, count: 0, stateIndices: new Set() };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const updateExpression = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !t.isArrayExpression(updateExpression) ||
        updateExpression.elements.length < 2 ||
        updateExpression.elements.some((element) => element === null)
      ) {
        return;
      }
      const retainedSpread = updateExpression.elements[0];
      if (
        !t.isSpreadElement(retainedSpread) ||
        !t.isCallExpression(retainedSpread.argument) ||
        retainedSpread.argument.arguments.length !== 1 ||
        !t.isMemberExpression(retainedSpread.argument.callee) ||
        retainedSpread.argument.callee.computed ||
        !t.isIdentifier(retainedSpread.argument.callee.object, {
          name: updater.params[0].name,
        }) ||
        !t.isIdentifier(retainedSpread.argument.callee.property, { name: "slice" }) ||
        !t.isExpression(retainedSpread.argument.arguments[0])
      ) {
        return;
      }
      const retainedStart = retainedSpread.argument.arguments[0];
      if (
        validateKeyedArrayPositionExpression(retainedStart, safeGlobals) !== undefined ||
        staticSliceIndex(retainedStart) === 0
      ) {
        return;
      }

      const safeIncomingValue = (value: t.Expression): boolean => {
        if (t.isArrayExpression(value)) {
          return value.elements.every(
            (element) =>
              element !== null &&
              !t.isJSXNamespacedName(element) &&
              !t.isArgumentPlaceholder(element) &&
              safeIncomingValue(t.isSpreadElement(element) ? element.argument : element),
          );
        }
        if (t.isObjectExpression(value)) {
          return value.properties.every((property) => {
            if (t.isSpreadElement(property)) return safeIncomingValue(property.argument);
            if (!t.isObjectProperty(property) || !t.isExpression(property.value)) return false;
            return (
              (!property.computed ||
                (t.isExpression(property.key) && safeIncomingValue(property.key))) &&
              safeIncomingValue(property.value)
            );
          });
        }
        return validateDerivedExpression(value, safeGlobals) === undefined;
      };
      if (
        updateExpression.elements.slice(1).some((element) => {
          if (!element || t.isJSXNamespacedName(element) || t.isArgumentPlaceholder(element)) {
            return true;
          }
          return !safeIncomingValue(t.isSpreadElement(element) ? element.argument : element);
        })
      ) {
        return;
      }

      const previous = t.cloneNode(updater.params[0]);
      const sliceMethod = path.scope.generateUidIdentifier("farmSlice");
      const retained = path.scope.generateUidIdentifier("farmRetainedItems");
      const nextValue = path.scope.generateUidIdentifier("farmNextItems");
      const nextElements = t.cloneNode(updateExpression, true).elements;
      nextElements[0] = t.spreadElement(t.cloneNode(retained));
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(sliceMethod),
              t.memberExpression(t.cloneNode(previous), t.identifier("slice")),
            ),
            t.variableDeclarator(
              t.cloneNode(retained),
              t.callExpression(t.cloneNode(sliceHelperIdentifier()), [
                t.cloneNode(previous),
                t.cloneNode(sliceMethod),
                t.cloneNode(retainedStart, true),
              ]),
            ),
            t.variableDeclarator(t.cloneNode(nextValue), t.arrayExpression(nextElements)),
          ]),
          t.returnStatement(
            t.callExpression(t.cloneNode(rollingWindowHelperIdentifier()), [
              t.cloneNode(previous),
              t.cloneNode(retained),
              t.cloneNode(nextValue),
            ]),
          ),
        ]),
      );
      count += 1;
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
    stateIndices,
  };
}

function staticSliceIndex(expression: t.Node): number | undefined {
  if (t.isNumericLiteral(expression) && Number.isSafeInteger(expression.value)) {
    return expression.value;
  }
  if (
    t.isUnaryExpression(expression) &&
    (expression.operator === "+" || expression.operator === "-") &&
    t.isNumericLiteral(expression.argument)
  ) {
    const value =
      expression.operator === "-" ? -expression.argument.value : expression.argument.value;
    return Number.isSafeInteger(value) ? value : undefined;
  }
  return undefined;
}

function validateKeyedArrayPositionExpression(
  expression: t.Expression,
  safeGlobals: ReadonlySet<string>,
): string | undefined {
  const isNumericLiteral =
    t.isNumericLiteral(expression) ||
    (t.isUnaryExpression(expression) &&
      (expression.operator === "+" || expression.operator === "-") &&
      t.isNumericLiteral(expression.argument));
  if (isNumericLiteral && staticSliceIndex(expression) === undefined) {
    return "non-safe-integer position literals";
  }
  return validateDerivedExpression(expression, safeGlobals);
}

function rewriteKeyedArrayPositionHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
  batchInsertHelperIdentifier: HelperIdentifier,
  windowReplaceHelperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): {
  root: t.JSXElement;
  count: number;
  batchInsertCount: number;
  windowReplaceCount: number;
  stateIndices: ReadonlySet<number>;
} {
  if (hintedStateIndices.size === 0) {
    return {
      root,
      count: 0,
      batchInsertCount: 0,
      windowReplaceCount: 0,
      stateIndices: new Set(),
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let count = 0;
  let batchInsertCount = 0;
  let windowReplaceCount = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const returned = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !returned ||
        !t.isCallExpression(returned) ||
        !t.isMemberExpression(returned.callee) ||
        returned.callee.computed ||
        !t.isIdentifier(returned.callee.object, { name: updater.params[0].name }) ||
        !t.isIdentifier(returned.callee.property)
      ) {
        return;
      }

      const methodName = returned.callee.property.name;
      const args = returned.arguments;
      const deleteCountExpression =
        methodName === "toSpliced" && args.length >= 2 && t.isExpression(args[1])
          ? args[1]
          : undefined;
      const toSplicedDeleteCount = deleteCountExpression
        ? staticSliceIndex(deleteCountExpression)
        : undefined;
      const hasRuntimeDeleteCount =
        deleteCountExpression !== undefined &&
        toSplicedDeleteCount === undefined &&
        validateKeyedArrayPositionExpression(deleteCountExpression, safeGlobals) === undefined;
      const isBatchInsert =
        methodName === "toSpliced" &&
        args.length >= 3 &&
        t.isNumericLiteral(args[1], { value: 0 }) &&
        (args.length > 3 || t.isSpreadElement(args[2]));
      const isWindowReplace =
        methodName === "toSpliced" &&
        ((args.length >= 3 &&
          toSplicedDeleteCount !== undefined &&
          Number.isSafeInteger(toSplicedDeleteCount) &&
          toSplicedDeleteCount > 0 &&
          (toSplicedDeleteCount !== 1 || args.length > 3 || t.isSpreadElement(args[2]))) ||
          hasRuntimeDeleteCount);
      const kind = isBatchInsert
        ? "batch-insert"
        : isWindowReplace
          ? "window-replace"
          : methodName === "with" && args.length === 2
            ? "replace"
            : methodName === "toSpliced" &&
                args.length === 3 &&
                t.isNumericLiteral(args[1], { value: 0 })
              ? "insert"
              : methodName === "toSpliced" &&
                  args.length === 3 &&
                  t.isNumericLiteral(args[1], { value: 1 })
                ? "replace"
                : args.length === 2 &&
                    toSplicedDeleteCount !== undefined &&
                    Number.isSafeInteger(toSplicedDeleteCount) &&
                    toSplicedDeleteCount > 0
                  ? "remove"
                  : undefined;
      if (!kind || !t.isExpression(args[0])) return;
      const position = args[0];
      const incoming =
        kind === "batch-insert" || kind === "window-replace" ? args.slice(2) : [args.at(-1)];
      if (
        validateKeyedArrayPositionExpression(position, safeGlobals) !== undefined ||
        (kind === "window-replace" &&
          (!deleteCountExpression ||
            validateKeyedArrayPositionExpression(deleteCountExpression, safeGlobals) !==
              undefined)) ||
        (kind !== "remove" &&
          incoming.some((item) => {
            const expression = t.isSpreadElement(item) ? item.argument : item;
            return (
              !expression ||
              !t.isExpression(expression) ||
              validateDerivedExpression(expression, safeGlobals) !== undefined
            );
          }))
      ) {
        return;
      }

      const previous = t.cloneNode(updater.params[0]);
      const method = path.scope.generateUidIdentifier(
        methodName === "with" ? "farmWith" : "farmToSpliced",
      );
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(method),
              t.memberExpression(t.cloneNode(previous), t.identifier(methodName)),
            ),
          ]),
          t.returnStatement(
            kind === "batch-insert"
              ? t.callExpression(t.cloneNode(batchInsertHelperIdentifier()), [
                  t.cloneNode(previous),
                  t.cloneNode(method),
                  t.cloneNode(position, true),
                  ...args.slice(2).map((argument) => t.cloneNode(argument, true)),
                ])
              : kind === "window-replace"
                ? t.callExpression(t.cloneNode(windowReplaceHelperIdentifier()), [
                    t.cloneNode(previous),
                    t.cloneNode(method),
                    t.cloneNode(position, true),
                    t.cloneNode(args[1], true),
                    ...args.slice(2).map((argument) => t.cloneNode(argument, true)),
                  ])
                : t.callExpression(t.cloneNode(helperIdentifier()), [
                    t.cloneNode(previous),
                    t.cloneNode(method),
                    t.stringLiteral(kind),
                    ...args.map((argument) => t.cloneNode(argument, true)),
                  ]),
          ),
        ]),
      );
      count += 1;
      if (kind === "batch-insert") batchInsertCount += 1;
      if (kind === "window-replace") windowReplaceCount += 1;
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
    batchInsertCount,
    windowReplaceCount,
    stateIndices,
  };
}

function rewriteKeyedArrayReorderHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
): { root: t.JSXElement; count: number; stateIndices: ReadonlySet<number> } {
  if (hintedStateIndices.size === 0) {
    return { root, count: 0, stateIndices: new Set() };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const returned = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !returned ||
        !t.isCallExpression(returned) ||
        returned.arguments.length !== 0 ||
        !t.isMemberExpression(returned.callee) ||
        returned.callee.computed ||
        !t.isIdentifier(returned.callee.object, { name: updater.params[0].name }) ||
        !t.isIdentifier(returned.callee.property, { name: "toReversed" })
      ) {
        return;
      }

      const previous = t.cloneNode(updater.params[0]);
      const method = path.scope.generateUidIdentifier("farmToReversed");
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(method),
              t.memberExpression(t.cloneNode(previous), t.identifier("toReversed")),
            ),
          ]),
          t.returnStatement(
            t.callExpression(t.cloneNode(helperIdentifier()), [
              t.cloneNode(previous),
              t.cloneNode(method),
            ]),
          ),
        ]),
      );
      count += 1;
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
    stateIndices,
  };
}

type KeyedArrayReorderPipelineStep =
  | {
      readonly kind: "filter";
      readonly predicate: t.ArrowFunctionExpression;
    }
  | {
      readonly callback: t.ArrowFunctionExpression;
      readonly kind: "map";
    }
  | {
      readonly bounds: readonly t.Expression[];
      readonly kind: "slice";
    }
  | { readonly kind: "reverse" }
  | {
      readonly comparator?: t.ArrowFunctionExpression | t.FunctionExpression;
      readonly kind: "sort";
    };

function normalizeSafeKeyedFilterPredicate(
  predicate: t.Node | null | undefined,
  safeGlobals: ReadonlySet<string>,
): t.ArrowFunctionExpression | undefined {
  if (
    !t.isArrowFunctionExpression(predicate) ||
    predicate.async ||
    predicate.generator ||
    predicate.params.length !== 1 ||
    !t.isIdentifier(predicate.params[0]) ||
    (t.isBlockStatement(predicate.body) && predicate.body.directives.length > 0)
  ) {
    return undefined;
  }
  const returned = returnedExpression(predicate);
  if (!returned || validateDerivedExpression(returned, safeGlobals) !== undefined) {
    return undefined;
  }
  const normalized = t.cloneNode(predicate, true);
  normalized.body = t.cloneNode(returned, true);
  return normalized;
}

function keyedArrayReorderPipeline(
  expression: t.Expression,
  parameterName: string,
  safeGlobals: ReadonlySet<string>,
): readonly KeyedArrayReorderPipelineStep[] | undefined {
  const outerSteps: KeyedArrayReorderPipelineStep[] = [];
  let current = expression;
  while (
    t.isCallExpression(current) &&
    t.isMemberExpression(current.callee) &&
    !current.callee.computed &&
    t.isIdentifier(current.callee.property) &&
    t.isExpression(current.callee.object)
  ) {
    const methodName = current.callee.property.name;
    if (methodName === "map") {
      if (current.arguments.length !== 1) return undefined;
      const callback = current.arguments[0];
      if (
        !t.isArrowFunctionExpression(callback) ||
        callback.async ||
        callback.generator ||
        callback.params.length === 0 ||
        callback.params.length > 3 ||
        callback.params.some((parameter) => !t.isIdentifier(parameter)) ||
        !isSafeKeyedMapBody(callback.body, callback.params[0] as t.Identifier, safeGlobals)
      ) {
        return undefined;
      }
      outerSteps.push({ callback, kind: "map" });
    } else if (methodName === "filter") {
      if (current.arguments.length !== 1) return undefined;
      const predicate = normalizeSafeKeyedFilterPredicate(current.arguments[0], safeGlobals);
      if (!predicate) return undefined;
      outerSteps.push({ kind: "filter", predicate });
    } else if (methodName === "slice") {
      if (current.arguments.length < 1 || current.arguments.length > 2) return undefined;
      const bounds: t.Expression[] = [];
      for (const argument of current.arguments) {
        if (!t.isExpression(argument)) return undefined;
        if (validateKeyedArrayPositionExpression(argument, safeGlobals) !== undefined) {
          return undefined;
        }
        bounds.push(argument);
      }
      if (bounds.length === 1 && staticSliceIndex(bounds[0]) === 0) return undefined;
      outerSteps.push({ bounds, kind: "slice" });
    } else if (methodName === "toReversed") {
      if (current.arguments.length !== 0) return undefined;
      outerSteps.push({ kind: "reverse" });
    } else if (methodName === "toSorted") {
      if (current.arguments.length > 1) return undefined;
      const comparator = current.arguments[0];
      if (
        comparator &&
        !t.isArrowFunctionExpression(comparator) &&
        !t.isFunctionExpression(comparator)
      ) {
        return undefined;
      }
      if (comparator && validateCollectionCallback(comparator, "toSorted", safeGlobals)) {
        return undefined;
      }
      outerSteps.push({ kind: "sort", ...(comparator ? { comparator } : {}) });
    } else {
      return undefined;
    }
    current = current.callee.object;
  }
  if (!t.isIdentifier(current, { name: parameterName }) || outerSteps.length < 2) {
    return undefined;
  }
  const steps = outerSteps.reverse();
  let mapSteps = 0;
  let structuralSteps = 0;
  let reorderSteps = 0;
  let reachedReorder = false;
  for (const step of steps) {
    if (step.kind === "map") {
      if (reachedReorder && structuralSteps > 0) return undefined;
      mapSteps += 1;
    } else if (step.kind === "filter" || step.kind === "slice") {
      if (reachedReorder) return undefined;
      structuralSteps += 1;
    } else {
      reachedReorder = true;
      reorderSteps += 1;
    }
  }
  if (reorderSteps < 1) {
    return structuralSteps > 0 && mapSteps > 0 ? steps : undefined;
  }
  if (mapSteps > 0 && reorderSteps >= 1) return steps;
  if (structuralSteps < 1 && reorderSteps < 2) return undefined;
  return steps;
}

function rewriteKeyedArrayReorderPipelineHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  filterHelperIdentifier: HelperIdentifier,
  mapHelperIdentifier: HelperIdentifier,
  mapReorderHelperIdentifier: HelperIdentifier,
  mappedStructuralHelperIdentifier: HelperIdentifier,
  reorderHelperIdentifier: HelperIdentifier,
  structuralReorderHelperIdentifier: HelperIdentifier,
  sliceHelperIdentifier: HelperIdentifier,
  sortHelperIdentifier: HelperIdentifier,
  structuralSortHelperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
  allowMapPipelines: boolean,
): {
  filterCount: number;
  mapCount: number;
  mapReorderCount: number;
  mapSortCount: number;
  root: t.JSXElement;
  reorderCount: number;
  sliceCount: number;
  sortCount: number;
  structuralReorderCount: number;
  terminalStructuralPipelineCount: number;
  structuralSortCount: number;
  stateIndices: ReadonlySet<number>;
} {
  if (hintedStateIndices.size === 0) {
    return {
      root,
      filterCount: 0,
      mapCount: 0,
      mapReorderCount: 0,
      mapSortCount: 0,
      reorderCount: 0,
      sliceCount: 0,
      sortCount: 0,
      structuralReorderCount: 0,
      terminalStructuralPipelineCount: 0,
      structuralSortCount: 0,
      stateIndices: new Set(),
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let filterCount = 0;
  let mapCount = 0;
  let mapReorderCount = 0;
  let mapSortCount = 0;
  let reorderCount = 0;
  let sliceCount = 0;
  let sortCount = 0;
  let structuralReorderCount = 0;
  let terminalStructuralPipelineCount = 0;
  let structuralSortCount = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const updateExpression = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !updateExpression
      ) {
        return;
      }
      const steps = keyedArrayReorderPipeline(
        updateExpression,
        updater.params[0].name,
        safeGlobals,
      );
      if (!steps) return;
      const structuralPipeline = steps.some(
        (step) => step.kind === "filter" || step.kind === "slice",
      );
      const mapPipeline = steps.some((step) => step.kind === "map");
      if (mapPipeline && !allowMapPipelines) return;
      const terminalStructuralPipeline =
        mapPipeline &&
        structuralPipeline &&
        steps.every((step) => step.kind !== "reverse" && step.kind !== "sort");

      const previous = t.cloneNode(updater.params[0]);
      const statements: t.Statement[] = [];
      let value: t.Expression = t.cloneNode(previous);
      let hasMappedLineage = false;
      for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
        const step = steps[stepIndex];
        if (step.kind === "map") {
          let mapEnd = stepIndex + 1;
          while (steps[mapEnd]?.kind === "map") mapEnd += 1;
          if (mapEnd - stepIndex > 1) {
            const pipelineValue = path.scope.generateUidIdentifier("farmMapValue");
            const applyMap = path.scope.generateUidIdentifier("farmApplyMap");
            const pipelineStatements: t.Statement[] = [];
            let current: t.Expression = t.cloneNode(pipelineValue);
            for (let mapIndex = stepIndex; mapIndex < mapEnd; mapIndex += 1) {
              const mapStep = steps[mapIndex];
              if (mapStep.kind !== "map") break;
              const method = path.scope.generateUidIdentifier(`farmMap${mapIndex + 1}`);
              const result = path.scope.generateUidIdentifier(`farmMappedItems${mapIndex + 1}`);
              pipelineStatements.push(
                t.variableDeclaration("const", [
                  t.variableDeclarator(
                    t.cloneNode(method),
                    t.memberExpression(t.cloneNode(current), t.identifier("map")),
                  ),
                ]),
                t.variableDeclaration("const", [
                  t.variableDeclarator(
                    t.cloneNode(result),
                    t.callExpression(t.cloneNode(applyMap), [
                      t.cloneNode(current),
                      t.cloneNode(method),
                      t.cloneNode(mapStep.callback, true),
                    ]),
                  ),
                ]),
              );
              current = t.cloneNode(result);
            }
            const result = path.scope.generateUidIdentifier("farmPipelineValue");
            statements.push(
              t.variableDeclaration("const", [
                t.variableDeclarator(
                  t.cloneNode(result),
                  t.callExpression(t.cloneNode(mapHelperIdentifier()), [
                    t.cloneNode(value),
                    t.arrowFunctionExpression(
                      [t.cloneNode(pipelineValue), t.cloneNode(applyMap)],
                      t.blockStatement([
                        ...pipelineStatements,
                        t.returnStatement(t.cloneNode(current)),
                      ]),
                    ),
                  ]),
                ),
              ]),
            );
            value = t.cloneNode(result);
            mapCount += mapEnd - stepIndex;
            hasMappedLineage = true;
            stepIndex = mapEnd - 1;
            continue;
          }
        }
        const methodName =
          step.kind === "map"
            ? "map"
            : step.kind === "filter"
              ? "filter"
              : step.kind === "slice"
                ? "slice"
                : step.kind === "reverse"
                  ? "toReversed"
                  : "toSorted";
        const method = path.scope.generateUidIdentifier(
          step.kind === "filter"
            ? "farmFilter"
            : step.kind === "map"
              ? "farmMap"
              : step.kind === "slice"
                ? "farmSlice"
                : step.kind === "reverse"
                  ? "farmToReversed"
                  : "farmToSorted",
        );
        const result = path.scope.generateUidIdentifier("farmPipelineValue");
        const helper =
          step.kind === "map"
            ? mapHelperIdentifier
            : step.kind === "filter"
              ? filterHelperIdentifier
              : step.kind === "slice"
                ? sliceHelperIdentifier
                : step.kind === "reverse"
                  ? structuralPipeline
                    ? structuralReorderHelperIdentifier
                    : hasMappedLineage
                      ? mapReorderHelperIdentifier
                      : reorderHelperIdentifier
                  : structuralPipeline
                    ? structuralSortHelperIdentifier
                    : hasMappedLineage
                      ? mapReorderHelperIdentifier
                      : sortHelperIdentifier;
        const args =
          step.kind === "map"
            ? [t.cloneNode(step.callback, true)]
            : step.kind === "filter"
              ? [t.cloneNode(step.predicate, true)]
              : step.kind === "slice"
                ? step.bounds.map((bound) => t.cloneNode(bound, true))
                : step.kind === "sort" && step.comparator
                  ? [t.cloneNode(step.comparator, true)]
                  : [];
        statements.push(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(method),
              t.memberExpression(t.cloneNode(value), t.identifier(methodName)),
            ),
          ]),
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(result),
              t.callExpression(t.cloneNode(helper()), [
                t.cloneNode(value),
                t.cloneNode(method),
                ...args,
              ]),
            ),
          ]),
        );
        value = t.cloneNode(result);
        if (step.kind === "map") {
          mapCount += 1;
          hasMappedLineage = true;
        } else if (step.kind === "filter") filterCount += 1;
        else if (step.kind === "slice") sliceCount += 1;
        else if (step.kind === "reverse") {
          reorderCount += 1;
          if (hasMappedLineage && !structuralPipeline) mapReorderCount += 1;
          if (structuralPipeline) structuralReorderCount += 1;
        } else {
          sortCount += 1;
          if (hasMappedLineage && !structuralPipeline) mapSortCount += 1;
          if (structuralPipeline) structuralSortCount += 1;
        }
      }
      statements.push(
        t.returnStatement(
          terminalStructuralPipeline
            ? t.callExpression(t.cloneNode(mappedStructuralHelperIdentifier()), [
                t.cloneNode(value),
              ])
            : t.cloneNode(value),
        ),
      );
      if (terminalStructuralPipeline) terminalStructuralPipelineCount += 1;
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement(statements),
      );
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    filterCount,
    mapCount,
    mapReorderCount,
    mapSortCount,
    reorderCount,
    sliceCount,
    sortCount,
    structuralReorderCount,
    terminalStructuralPipelineCount,
    structuralSortCount,
    stateIndices,
  };
}

function rewriteQueuedKeyedArrayReorderMapHints(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  mapUpdateIdentifier: HelperIdentifier,
  queuedMapPipelineIdentifier: HelperIdentifier,
  mapReorderIdentifier: HelperIdentifier,
  reorderIdentifier: HelperIdentifier,
  sortIdentifier: HelperIdentifier,
  structuralReorderIdentifier: HelperIdentifier,
  structuralSortIdentifier: HelperIdentifier,
  allowed: boolean,
): { root: t.JSXElement; mapCount: number } {
  if (!allowed) return { root, mapCount: 0 };
  const file = expressionFile(t.cloneNode(root, true));
  let mapCount = 0;

  const containsHelperCall = (
    updater: t.ArrowFunctionExpression,
    helperNames: ReadonlySet<string>,
  ): boolean => {
    let found = false;
    t.traverseFast(updater.body, (node) => {
      if (
        !found &&
        t.isCallExpression(node) &&
        t.isIdentifier(node.callee) &&
        helperNames.has(node.callee.name)
      ) {
        found = true;
      }
    });
    return found;
  };
  const reorderHelperNames = new Set([
    mapReorderIdentifier().name,
    reorderIdentifier().name,
    sortIdentifier().name,
  ]);
  const structuralHelperNames = new Set([
    structuralReorderIdentifier().name,
    structuralSortIdentifier().name,
  ]);

  traverse(file, {
    BlockStatement(path) {
      let queuedReorderState: number | undefined;
      const statements = path.get("body") as NodePath<t.Statement>[];
      for (const statementPath of statements) {
        const statement = statementPath.node;
        if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
          queuedReorderState = undefined;
          continue;
        }
        const setterCall = statement.expression;
        if (
          !t.isIdentifier(setterCall.callee) ||
          statementPath.scope.hasBinding(setterCall.callee.name, { noGlobals: true }) ||
          setterCall.arguments.length !== 1
        ) {
          queuedReorderState = undefined;
          continue;
        }
        const state = statesBySetter.get(setterCall.callee.name);
        const updater = setterCall.arguments[0];
        if (
          !state ||
          !t.isArrowFunctionExpression(updater) ||
          updater.async ||
          updater.generator ||
          updater.params.length !== 1 ||
          !t.isIdentifier(updater.params[0])
        ) {
          queuedReorderState = undefined;
          continue;
        }

        if (
          containsHelperCall(updater, reorderHelperNames) &&
          !containsHelperCall(updater, structuralHelperNames)
        ) {
          queuedReorderState = state.index;
          continue;
        }

        if (
          queuedReorderState !== state.index ||
          !t.isCallExpression(updater.body) ||
          !t.isIdentifier(updater.body.callee, { name: mapUpdateIdentifier().name }) ||
          updater.body.arguments.length !== 2
        ) {
          queuedReorderState = undefined;
          continue;
        }
        const pipeline = updater.body.arguments[1];
        if (
          !t.isArrowFunctionExpression(pipeline) ||
          pipeline.params.length !== 2 ||
          !t.isIdentifier(pipeline.params[1])
        ) {
          queuedReorderState = undefined;
          continue;
        }
        let pipelineMapCount = 0;
        const applyMapName = pipeline.params[1].name;
        t.traverseFast(pipeline.body, (node) => {
          if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: applyMapName })) {
            pipelineMapCount += 1;
          }
        });
        if (pipelineMapCount === 0) {
          queuedReorderState = undefined;
          continue;
        }

        updater.body.callee = t.cloneNode(queuedMapPipelineIdentifier());
        mapCount += pipelineMapCount;
      }
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    mapCount,
  };
}

function countKeyedArrayMapPipeline(
  updater: t.ArrowFunctionExpression,
  mapUpdateIdentifier: HelperIdentifier,
): number {
  if (
    !t.isCallExpression(updater.body) ||
    !t.isIdentifier(updater.body.callee, { name: mapUpdateIdentifier().name }) ||
    updater.body.arguments.length !== 2
  ) {
    return 0;
  }
  const pipeline = updater.body.arguments[1];
  if (
    !t.isArrowFunctionExpression(pipeline) ||
    pipeline.params.length !== 2 ||
    !t.isIdentifier(pipeline.params[1])
  ) {
    return 0;
  }
  const applyMapName = pipeline.params[1].name;
  let count = 0;
  t.traverseFast(pipeline.body, (node) => {
    if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: applyMapName })) {
      count += 1;
    }
  });
  return count;
}

function rewriteQueuedKeyedArrayMappedStructuralHints(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  mapUpdateIdentifier: HelperIdentifier,
  queuedMapPipelineIdentifier: HelperIdentifier,
  mappedStructuralIdentifier: HelperIdentifier,
  filterIdentifier: HelperIdentifier,
  sliceIdentifier: HelperIdentifier,
  allowed: boolean,
): {
  root: t.JSXElement;
  mapCount: number;
  structuralCount: number;
  stateIndices: ReadonlySet<number>;
} {
  if (!allowed) {
    return {
      root,
      mapCount: 0,
      structuralCount: 0,
      stateIndices: new Set(),
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  let mapCount = 0;
  let structuralCount = 0;
  const stateIndices = new Set<number>();

  const terminalStructuralReturn = (
    updater: t.ArrowFunctionExpression,
  ): t.ReturnStatement | undefined => {
    if (!t.isBlockStatement(updater.body)) return undefined;
    const statement = updater.body.body.at(-1);
    if (
      !t.isReturnStatement(statement) ||
      !statement.argument ||
      !t.isCallExpression(statement.argument) ||
      !t.isIdentifier(statement.argument.callee) ||
      (statement.argument.callee.name !== filterIdentifier().name &&
        statement.argument.callee.name !== sliceIdentifier().name)
    ) {
      return undefined;
    }
    return statement;
  };

  traverse(file, {
    BlockStatement(path) {
      let mappedStructuralState: number | undefined;
      let pendingMaps: Array<{
        count: number;
        stateIndex: number;
        updater: t.ArrowFunctionExpression & { body: t.CallExpression };
      }> = [];
      const statements = path.get("body") as NodePath<t.Statement>[];
      for (const statementPath of statements) {
        const statement = statementPath.node;
        if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
          mappedStructuralState = undefined;
          pendingMaps = [];
          continue;
        }
        const setterCall = statement.expression;
        if (
          !t.isIdentifier(setterCall.callee) ||
          statementPath.scope.hasBinding(setterCall.callee.name, { noGlobals: true }) ||
          setterCall.arguments.length !== 1
        ) {
          mappedStructuralState = undefined;
          pendingMaps = [];
          continue;
        }
        const state = statesBySetter.get(setterCall.callee.name);
        const updater = setterCall.arguments[0];
        if (
          !state ||
          !t.isArrowFunctionExpression(updater) ||
          updater.async ||
          updater.generator ||
          updater.params.length !== 1 ||
          !t.isIdentifier(updater.params[0])
        ) {
          mappedStructuralState = undefined;
          pendingMaps = [];
          continue;
        }

        const pipelineMapCount = countKeyedArrayMapPipeline(updater, mapUpdateIdentifier);
        if (pipelineMapCount > 0) {
          // A later pass handles maps after an already structural result. End this pass's
          // map-before-structural segment without rewriting that map here.
          if (mappedStructuralState !== undefined) {
            mappedStructuralState = undefined;
            pendingMaps = [];
            continue;
          }
          const candidate = {
            count: pipelineMapCount,
            stateIndex: state.index,
            updater: updater as t.ArrowFunctionExpression & { body: t.CallExpression },
          };
          pendingMaps =
            pendingMaps[0]?.stateIndex === state.index ? [...pendingMaps, candidate] : [candidate];
          continue;
        }

        const structuralReturn = terminalStructuralReturn(updater);
        const hasPendingMaps = pendingMaps.length > 0 && pendingMaps[0].stateIndex === state.index;
        if (!structuralReturn || (!hasPendingMaps && mappedStructuralState !== state.index)) {
          mappedStructuralState = undefined;
          pendingMaps = [];
          continue;
        }

        if (hasPendingMaps) {
          for (const candidate of pendingMaps) {
            candidate.updater.body.callee = t.cloneNode(queuedMapPipelineIdentifier());
            mapCount += candidate.count;
          }
        }
        const structuralValue = structuralReturn.argument;
        if (!t.isExpression(structuralValue)) {
          mappedStructuralState = undefined;
          pendingMaps = [];
          continue;
        }
        structuralReturn.argument = t.callExpression(t.cloneNode(mappedStructuralIdentifier()), [
          t.cloneNode(structuralValue),
        ]);
        structuralCount += 1;
        stateIndices.add(state.index);
        mappedStructuralState = state.index;
        pendingMaps = [];
      }
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    mapCount,
    structuralCount,
    stateIndices,
  };
}

function rewriteQueuedKeyedArrayStructuralMapHints(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  mapUpdateIdentifier: HelperIdentifier,
  mapPipelineIdentifier: HelperIdentifier,
  appendIdentifier: HelperIdentifier,
  mappedStructuralAppendIdentifier: HelperIdentifier,
  structuralAppendMapPipelineIdentifier: HelperIdentifier,
  filterIdentifier: HelperIdentifier,
  sliceIdentifier: HelperIdentifier,
  mappedStructuralIdentifier: HelperIdentifier,
  allowed: boolean,
): {
  root: t.JSXElement;
  mapCount: number;
  mappedStructuralAppendCount: number;
  structuralAppendMapCount: number;
  stateIndices: ReadonlySet<number>;
} {
  if (!allowed) {
    return {
      root,
      mapCount: 0,
      mappedStructuralAppendCount: 0,
      structuralAppendMapCount: 0,
      stateIndices: new Set(),
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  let mapCount = 0;
  let mappedStructuralAppendCount = 0;
  let structuralAppendMapCount = 0;
  const stateIndices = new Set<number>();

  const structuralUpdateKind = (
    updater: t.ArrowFunctionExpression,
  ): { kind: "filter" | "slice"; mapped: boolean } | undefined => {
    if (!t.isBlockStatement(updater.body)) return undefined;
    const statement = updater.body.body.at(-1);
    if (!t.isReturnStatement(statement) || !statement.argument) return undefined;
    let found: "filter" | "slice" | undefined;
    let mapped = false;
    t.traverseFast(statement.argument, (node) => {
      if (!found && t.isCallExpression(node) && t.isIdentifier(node.callee)) {
        if (node.callee.name === filterIdentifier().name) found = "filter";
        if (node.callee.name === sliceIdentifier().name) found = "slice";
      }
      if (
        !mapped &&
        t.isCallExpression(node) &&
        t.isIdentifier(node.callee, { name: mappedStructuralIdentifier().name })
      ) {
        mapped = true;
      }
    });
    return found ? { kind: found, mapped } : undefined;
  };

  traverse(file, {
    BlockStatement(path) {
      let structuralState: number | undefined;
      let structuralAppendState: number | undefined;
      let structuralMapState: number | undefined;
      let structuralKind: "filter" | "slice" | undefined;
      const statements = path.get("body") as NodePath<t.Statement>[];
      for (const statementPath of statements) {
        const statement = statementPath.node;
        if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
          structuralState = undefined;
          structuralAppendState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }
        const setterCall = statement.expression;
        if (
          !t.isIdentifier(setterCall.callee) ||
          statementPath.scope.hasBinding(setterCall.callee.name, { noGlobals: true }) ||
          setterCall.arguments.length !== 1
        ) {
          structuralState = undefined;
          structuralAppendState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }
        const state = statesBySetter.get(setterCall.callee.name);
        const updater = setterCall.arguments[0];
        if (
          !state ||
          !t.isArrowFunctionExpression(updater) ||
          updater.async ||
          updater.generator ||
          updater.params.length !== 1 ||
          !t.isIdentifier(updater.params[0])
        ) {
          structuralState = undefined;
          structuralAppendState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }

        const nextStructuralKind = structuralUpdateKind(updater);
        if (nextStructuralKind) {
          structuralState = state.index;
          structuralAppendState = undefined;
          structuralMapState = nextStructuralKind.mapped ? state.index : undefined;
          structuralKind = nextStructuralKind.kind;
          continue;
        }

        const appendCalls: t.CallExpression[] = [];
        t.traverseFast(updater.body, (node) => {
          if (
            t.isCallExpression(node) &&
            t.isIdentifier(node.callee, { name: appendIdentifier().name })
          ) {
            appendCalls.push(node);
          }
        });
        if (appendCalls.length > 0) {
          if (structuralState === state.index && structuralKind !== undefined) {
            structuralAppendState = state.index;
            if (structuralMapState === state.index) {
              for (const call of appendCalls) {
                call.callee = t.cloneNode(mappedStructuralAppendIdentifier());
              }
              mappedStructuralAppendCount += appendCalls.length;
            }
          } else {
            structuralState = undefined;
            structuralAppendState = undefined;
            structuralMapState = undefined;
            structuralKind = undefined;
          }
          continue;
        }

        const pipelineMapCount = countKeyedArrayMapPipeline(updater, mapUpdateIdentifier);
        if (structuralState !== state.index || pipelineMapCount === 0) {
          structuralState = undefined;
          structuralAppendState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }
        (updater as t.ArrowFunctionExpression & { body: t.CallExpression }).body.callee =
          t.cloneNode(
            structuralAppendState === state.index
              ? structuralAppendMapPipelineIdentifier()
              : mapPipelineIdentifier(),
          );
        mapCount += pipelineMapCount;
        if (structuralAppendState === state.index) {
          structuralAppendMapCount += pipelineMapCount;
        }
        structuralMapState = state.index;
        stateIndices.add(state.index);
      }
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    mapCount,
    mappedStructuralAppendCount,
    structuralAppendMapCount,
    stateIndices,
  };
}

function rewriteQueuedKeyedArrayStructuralPrependMapHints(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  mapUpdateIdentifier: HelperIdentifier,
  mapPipelineIdentifier: HelperIdentifier,
  prependIdentifier: HelperIdentifier,
  mappedStructuralPrependIdentifier: HelperIdentifier,
  structuralPrependMapPipelineIdentifier: HelperIdentifier,
  filterIdentifier: HelperIdentifier,
  sliceIdentifier: HelperIdentifier,
  mappedStructuralIdentifier: HelperIdentifier,
  allowed: boolean,
): {
  root: t.JSXElement;
  mapCount: number;
  mappedStructuralPrependCount: number;
  structuralPrependMapCount: number;
  stateIndices: ReadonlySet<number>;
} {
  if (!allowed) {
    return {
      root,
      mapCount: 0,
      mappedStructuralPrependCount: 0,
      structuralPrependMapCount: 0,
      stateIndices: new Set(),
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  let mapCount = 0;
  let mappedStructuralPrependCount = 0;
  let structuralPrependMapCount = 0;
  const stateIndices = new Set<number>();

  const structuralUpdateKind = (
    updater: t.ArrowFunctionExpression,
  ): { kind: "filter" | "slice"; mapped: boolean } | undefined => {
    if (!t.isBlockStatement(updater.body)) return undefined;
    const statement = updater.body.body.at(-1);
    if (!t.isReturnStatement(statement) || !statement.argument) return undefined;
    let found: "filter" | "slice" | undefined;
    let mapped = false;
    t.traverseFast(statement.argument, (node) => {
      if (!found && t.isCallExpression(node) && t.isIdentifier(node.callee)) {
        if (node.callee.name === filterIdentifier().name) found = "filter";
        if (node.callee.name === sliceIdentifier().name) found = "slice";
      }
      if (
        !mapped &&
        t.isCallExpression(node) &&
        t.isIdentifier(node.callee, { name: mappedStructuralIdentifier().name })
      ) {
        mapped = true;
      }
    });
    return found ? { kind: found, mapped } : undefined;
  };

  traverse(file, {
    BlockStatement(path) {
      let structuralState: number | undefined;
      let structuralPrependState: number | undefined;
      let structuralMapState: number | undefined;
      let structuralKind: "filter" | "slice" | undefined;
      const statements = path.get("body") as NodePath<t.Statement>[];
      for (const statementPath of statements) {
        const statement = statementPath.node;
        if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
          structuralState = undefined;
          structuralPrependState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }
        const setterCall = statement.expression;
        if (
          !t.isIdentifier(setterCall.callee) ||
          statementPath.scope.hasBinding(setterCall.callee.name, { noGlobals: true }) ||
          setterCall.arguments.length !== 1
        ) {
          structuralState = undefined;
          structuralPrependState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }
        const state = statesBySetter.get(setterCall.callee.name);
        const updater = setterCall.arguments[0];
        if (
          !state ||
          !t.isArrowFunctionExpression(updater) ||
          updater.async ||
          updater.generator ||
          updater.params.length !== 1 ||
          !t.isIdentifier(updater.params[0])
        ) {
          structuralState = undefined;
          structuralPrependState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }

        const nextStructuralKind = structuralUpdateKind(updater);
        if (nextStructuralKind) {
          structuralState = state.index;
          structuralPrependState = undefined;
          structuralMapState = nextStructuralKind.mapped ? state.index : undefined;
          structuralKind = nextStructuralKind.kind;
          continue;
        }

        const prependCalls: t.CallExpression[] = [];
        t.traverseFast(updater.body, (node) => {
          if (
            t.isCallExpression(node) &&
            t.isIdentifier(node.callee, { name: prependIdentifier().name })
          ) {
            prependCalls.push(node);
          }
        });
        if (prependCalls.length > 0) {
          if (structuralState === state.index && structuralKind !== undefined) {
            structuralPrependState = state.index;
            if (structuralMapState === state.index) {
              for (const call of prependCalls) {
                call.callee = t.cloneNode(mappedStructuralPrependIdentifier());
              }
              mappedStructuralPrependCount += prependCalls.length;
            }
          } else {
            structuralState = undefined;
            structuralPrependState = undefined;
            structuralMapState = undefined;
            structuralKind = undefined;
          }
          continue;
        }

        const pipelineMapCount =
          countKeyedArrayMapPipeline(updater, mapUpdateIdentifier) ||
          countKeyedArrayMapPipeline(updater, mapPipelineIdentifier);
        if (structuralState !== state.index || pipelineMapCount === 0) {
          structuralState = undefined;
          structuralPrependState = undefined;
          structuralMapState = undefined;
          structuralKind = undefined;
          continue;
        }
        (updater as t.ArrowFunctionExpression & { body: t.CallExpression }).body.callee =
          t.cloneNode(
            structuralPrependState === state.index
              ? structuralPrependMapPipelineIdentifier()
              : mapPipelineIdentifier(),
          );
        mapCount += pipelineMapCount;
        if (structuralPrependState === state.index) {
          structuralPrependMapCount += pipelineMapCount;
        }
        structuralMapState = state.index;
        stateIndices.add(state.index);
      }
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    mapCount,
    mappedStructuralPrependCount,
    structuralPrependMapCount,
    stateIndices,
  };
}

function rewriteQueuedKeyedArrayRollingWindowMapHints(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  mapUpdateIdentifier: HelperIdentifier,
  mapPipelineIdentifier: HelperIdentifier,
  queuedMapPipelineIdentifier: HelperIdentifier,
  rollingWindowMapPipelineIdentifier: HelperIdentifier,
  mappedRollingWindowIdentifier: HelperIdentifier,
  rollingWindowIdentifier: HelperIdentifier,
  structuralAppendIdentifier: HelperIdentifier,
  mappedStructuralAppendIdentifier: HelperIdentifier,
  structuralAppendMapPipelineIdentifier: HelperIdentifier,
  mappedStructuralIdentifier: HelperIdentifier,
  allowed: boolean,
): {
  chainedMapCount: number;
  chainedRollingWindowCount: number;
  root: t.JSXElement;
  leadingMapCount: number;
  mappedRollingWindowCount: number;
  rollingWindowCount: number;
  structuralRollingWindowCount: number;
  trailingMapCount: number;
} {
  if (!allowed) {
    return {
      chainedMapCount: 0,
      chainedRollingWindowCount: 0,
      root,
      leadingMapCount: 0,
      mappedRollingWindowCount: 0,
      rollingWindowCount: 0,
      structuralRollingWindowCount: 0,
      trailingMapCount: 0,
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  let chainedMapCount = 0;
  let chainedRollingWindowCount = 0;
  let leadingMapCount = 0;
  let mappedRollingWindowCount = 0;
  let rollingWindowCount = 0;
  let structuralRollingWindowCount = 0;
  let trailingMapCount = 0;

  type MapStep = {
    count: number;
    updater: t.ArrowFunctionExpression & { body: t.CallExpression };
  };
  type RollingStep = {
    call: t.CallExpression;
  };
  type SegmentStep = { kind: "map"; value: MapStep } | { kind: "rolling"; value: RollingStep };

  const mapStep = (updater: t.ArrowFunctionExpression): MapStep | undefined => {
    if (!t.isCallExpression(updater.body)) return undefined;
    const count =
      countKeyedArrayMapPipeline(updater, mapUpdateIdentifier) ||
      countKeyedArrayMapPipeline(updater, mapPipelineIdentifier);
    return count > 0
      ? {
          count,
          updater: updater as t.ArrowFunctionExpression & { body: t.CallExpression },
        }
      : undefined;
  };
  const rollingStep = (updater: t.ArrowFunctionExpression): RollingStep | undefined => {
    if (!t.isBlockStatement(updater.body)) return undefined;
    const statement = updater.body.body.at(-1);
    if (
      !t.isReturnStatement(statement) ||
      !statement.argument ||
      !t.isCallExpression(statement.argument) ||
      !t.isIdentifier(statement.argument.callee, { name: rollingWindowIdentifier().name }) ||
      statement.argument.arguments.length !== 3 ||
      !t.isExpression(statement.argument.arguments[1]) ||
      !t.isExpression(statement.argument.arguments[2])
    ) {
      return undefined;
    }
    return { call: statement.argument };
  };

  traverse(file, {
    BlockStatement(path) {
      let segment: SegmentStep[] = [];
      let segmentState: number | undefined;
      const flushSegment = (): void => {
        const rollingIndices = segment.flatMap((step, index) =>
          step.kind === "rolling" ? [index] : [],
        );
        if (rollingIndices.length === 0 || segment.length < 2) {
          segment = [];
          segmentState = undefined;
          return;
        }
        if (rollingIndices.length > 1) {
          const maps = segment.filter((step) => step.kind === "map");
          if (maps.length === 0) {
            segment = [];
            segmentState = undefined;
            return;
          }
          for (const step of maps) {
            if (step.kind !== "map") continue;
            step.value.updater.body.callee = t.cloneNode(rollingWindowMapPipelineIdentifier());
            chainedMapCount += step.value.count;
          }
          for (const index of rollingIndices) {
            const step = segment[index];
            if (step.kind === "rolling") {
              step.value.call.callee = t.cloneNode(mappedRollingWindowIdentifier());
            }
          }
          chainedRollingWindowCount += rollingIndices.length;
          rollingWindowCount += rollingIndices.length;
          segment = [];
          segmentState = undefined;
          return;
        }
        const rollingIndex = rollingIndices[0];
        const leadingMaps = segment.slice(0, rollingIndex).filter((step) => step.kind === "map");
        const trailingMaps = segment.slice(rollingIndex + 1).filter((step) => step.kind === "map");
        if (leadingMaps.length === 0 && trailingMaps.length === 0) {
          segment = [];
          segmentState = undefined;
          return;
        }

        const rolling = segment[rollingIndex];
        if (rolling.kind !== "rolling") return;
        const retained = rolling.value.call.arguments[1];
        const value = rolling.value.call.arguments[2];
        if (!t.isExpression(retained) || !t.isExpression(value)) return;
        const hasLeadingMaps = leadingMaps.length > 0;
        rolling.value.call.callee = t.cloneNode(
          hasLeadingMaps ? mappedStructuralAppendIdentifier() : structuralAppendIdentifier(),
        );
        rolling.value.call.arguments = [
          hasLeadingMaps
            ? t.callExpression(t.cloneNode(mappedStructuralIdentifier()), [
                t.cloneNode(retained, true),
              ])
            : t.cloneNode(retained, true),
          t.cloneNode(value, true),
        ];
        rollingWindowCount += 1;
        if (hasLeadingMaps) {
          mappedRollingWindowCount += 1;
          for (const step of leadingMaps) {
            if (step.kind !== "map") continue;
            step.value.updater.body.callee = t.cloneNode(queuedMapPipelineIdentifier());
            leadingMapCount += step.value.count;
          }
        } else {
          structuralRollingWindowCount += 1;
        }
        for (const step of trailingMaps) {
          if (step.kind !== "map") continue;
          step.value.updater.body.callee = t.cloneNode(structuralAppendMapPipelineIdentifier());
          trailingMapCount += step.value.count;
        }
        segment = [];
        segmentState = undefined;
      };

      const statements = path.get("body") as NodePath<t.Statement>[];
      for (const statementPath of statements) {
        const statement = statementPath.node;
        if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
          flushSegment();
          continue;
        }
        const setterCall = statement.expression;
        if (
          !t.isIdentifier(setterCall.callee) ||
          statementPath.scope.hasBinding(setterCall.callee.name, { noGlobals: true }) ||
          setterCall.arguments.length !== 1
        ) {
          flushSegment();
          continue;
        }
        const state = statesBySetter.get(setterCall.callee.name);
        const updater = setterCall.arguments[0];
        if (
          !state ||
          !t.isArrowFunctionExpression(updater) ||
          updater.async ||
          updater.generator ||
          updater.params.length !== 1 ||
          !t.isIdentifier(updater.params[0])
        ) {
          flushSegment();
          continue;
        }
        if (segmentState !== undefined && segmentState !== state.index) flushSegment();
        const nextMap = mapStep(updater);
        const nextRolling = rollingStep(updater);
        if (!nextMap && !nextRolling) {
          flushSegment();
          continue;
        }
        segmentState = state.index;
        segment.push(
          nextMap ? { kind: "map", value: nextMap } : { kind: "rolling", value: nextRolling! },
        );
      }
      flushSegment();
    },
  });
  return {
    chainedMapCount,
    chainedRollingWindowCount,
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    leadingMapCount,
    mappedRollingWindowCount,
    rollingWindowCount,
    structuralRollingWindowCount,
    trailingMapCount,
  };
}

function rewriteQueuedKeyedArrayStructuralReorderHints(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  filterIdentifier: HelperIdentifier,
  sliceIdentifier: HelperIdentifier,
  mapPipelineIdentifier: HelperIdentifier,
  queuedMapPipelineIdentifier: HelperIdentifier,
  mappedStructuralIdentifier: HelperIdentifier,
  mapReorderIdentifier: HelperIdentifier,
  reorderIdentifier: HelperIdentifier,
  sortIdentifier: HelperIdentifier,
  structuralReorderIdentifier: HelperIdentifier,
  structuralSortIdentifier: HelperIdentifier,
  allowed: boolean,
): {
  root: t.JSXElement;
  reorderCount: number;
  sortCount: number;
  replacedMapReorderCount: number;
  replacedMapSortCount: number;
  replacedQueuedMapCount: number;
} {
  if (!allowed) {
    return {
      root,
      reorderCount: 0,
      sortCount: 0,
      replacedMapReorderCount: 0,
      replacedMapSortCount: 0,
      replacedQueuedMapCount: 0,
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  let reorderCount = 0;
  let sortCount = 0;
  let replacedMapReorderCount = 0;
  let replacedMapSortCount = 0;
  let replacedQueuedMapCount = 0;

  traverse(file, {
    BlockStatement(path) {
      let structuralState: number | undefined;
      const statements = path.get("body") as NodePath<t.Statement>[];
      for (const statementPath of statements) {
        const statement = statementPath.node;
        if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
          structuralState = undefined;
          continue;
        }
        const setterCall = statement.expression;
        if (
          !t.isIdentifier(setterCall.callee) ||
          statementPath.scope.hasBinding(setterCall.callee.name, { noGlobals: true }) ||
          setterCall.arguments.length !== 1
        ) {
          structuralState = undefined;
          continue;
        }
        const state = statesBySetter.get(setterCall.callee.name);
        const updater = setterCall.arguments[0];
        if (
          !state ||
          !t.isArrowFunctionExpression(updater) ||
          updater.async ||
          updater.generator ||
          updater.params.length !== 1 ||
          !t.isIdentifier(updater.params[0])
        ) {
          structuralState = undefined;
          continue;
        }

        const methodKinds = new Map<string, "reverse" | "sort">();
        t.traverseFast(updater.body, (node) => {
          if (
            !t.isVariableDeclarator(node) ||
            !t.isIdentifier(node.id) ||
            !t.isMemberExpression(node.init) ||
            node.init.computed ||
            !t.isIdentifier(node.init.property)
          ) {
            return;
          }
          if (node.init.property.name === "toReversed") methodKinds.set(node.id.name, "reverse");
          if (node.init.property.name === "toSorted") methodKinds.set(node.id.name, "sort");
        });

        let startsStructuralLineage = false;
        let continuesStructuralLineage = false;
        let unsupported = false;
        const queuedMaps: t.CallExpression[] = [];
        const reorderCalls: Array<{
          call: t.CallExpression;
          kind: "reverse" | "sort";
          mapped: boolean;
        }> = [];
        t.traverseFast(updater.body, (node) => {
          if (!t.isCallExpression(node) || !t.isIdentifier(node.callee)) return;
          const helperName = node.callee.name;
          if (
            helperName === filterIdentifier().name ||
            helperName === sliceIdentifier().name ||
            helperName === mappedStructuralIdentifier().name
          ) {
            startsStructuralLineage = true;
            return;
          }
          if (
            helperName === structuralReorderIdentifier().name ||
            helperName === structuralSortIdentifier().name
          ) {
            startsStructuralLineage = true;
            return;
          }
          if (helperName === mapPipelineIdentifier().name) {
            continuesStructuralLineage = true;
            return;
          }
          if (helperName === queuedMapPipelineIdentifier().name) {
            continuesStructuralLineage = true;
            queuedMaps.push(node);
            return;
          }
          if (helperName === reorderIdentifier().name) {
            continuesStructuralLineage = true;
            reorderCalls.push({ call: node, kind: "reverse", mapped: false });
            return;
          }
          if (helperName === sortIdentifier().name) {
            continuesStructuralLineage = true;
            reorderCalls.push({ call: node, kind: "sort", mapped: false });
            return;
          }
          if (helperName === mapReorderIdentifier().name) {
            const method = node.arguments[1];
            const kind = t.isIdentifier(method) ? methodKinds.get(method.name) : undefined;
            if (!kind) {
              unsupported = true;
              return;
            }
            continuesStructuralLineage = true;
            reorderCalls.push({ call: node, kind, mapped: true });
          }
        });

        const hasStructuralLineage = startsStructuralLineage || structuralState === state.index;
        if (unsupported || (!startsStructuralLineage && !continuesStructuralLineage)) {
          structuralState = undefined;
          continue;
        }
        if (!hasStructuralLineage) {
          structuralState = undefined;
          continue;
        }

        for (const call of queuedMaps) {
          call.callee = t.cloneNode(mapPipelineIdentifier());
          replacedQueuedMapCount += 1;
        }
        for (const { call, kind, mapped } of reorderCalls) {
          call.callee = t.cloneNode(
            kind === "reverse" ? structuralReorderIdentifier() : structuralSortIdentifier(),
          );
          if (kind === "reverse") {
            reorderCount += 1;
            if (mapped) replacedMapReorderCount += 1;
          } else {
            sortCount += 1;
            if (mapped) replacedMapSortCount += 1;
          }
        }
        structuralState = state.index;
      }
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    reorderCount,
    sortCount,
    replacedMapReorderCount,
    replacedMapSortCount,
    replacedQueuedMapCount,
  };
}

function rewriteQueuedKeyedArrayMapReorderHints(
  root: t.JSXElement,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  mapUpdateIdentifier: HelperIdentifier,
  queuedMapPipelineIdentifier: HelperIdentifier,
  mapReorderIdentifier: HelperIdentifier,
  reorderIdentifier: HelperIdentifier,
  sortIdentifier: HelperIdentifier,
  structuralReorderIdentifier: HelperIdentifier,
  structuralSortIdentifier: HelperIdentifier,
  allowed: boolean,
): {
  root: t.JSXElement;
  mapCount: number;
  mapReorderCount: number;
  mapSortCount: number;
} {
  if (!allowed) {
    return {
      root,
      mapCount: 0,
      mapReorderCount: 0,
      mapSortCount: 0,
    };
  }
  const file = expressionFile(t.cloneNode(root, true));
  let mapCount = 0;
  let mapReorderCount = 0;
  let mapSortCount = 0;

  traverse(file, {
    BlockStatement(path) {
      let mappedReorderState: number | undefined;
      let pendingMaps: Array<{
        count: number;
        stateIndex: number;
        updater: t.ArrowFunctionExpression & { body: t.CallExpression };
      }> = [];
      const statements = path.get("body") as NodePath<t.Statement>[];
      for (const statementPath of statements) {
        const statement = statementPath.node;
        if (!t.isExpressionStatement(statement) || !t.isCallExpression(statement.expression)) {
          mappedReorderState = undefined;
          pendingMaps = [];
          continue;
        }
        const setterCall = statement.expression;
        if (
          !t.isIdentifier(setterCall.callee) ||
          statementPath.scope.hasBinding(setterCall.callee.name, { noGlobals: true }) ||
          setterCall.arguments.length !== 1
        ) {
          mappedReorderState = undefined;
          pendingMaps = [];
          continue;
        }
        const state = statesBySetter.get(setterCall.callee.name);
        const updater = setterCall.arguments[0];
        if (
          !state ||
          !t.isArrowFunctionExpression(updater) ||
          updater.async ||
          updater.generator ||
          updater.params.length !== 1 ||
          !t.isIdentifier(updater.params[0])
        ) {
          mappedReorderState = undefined;
          pendingMaps = [];
          continue;
        }

        if (
          t.isCallExpression(updater.body) &&
          t.isIdentifier(updater.body.callee, { name: mapUpdateIdentifier().name }) &&
          updater.body.arguments.length === 2
        ) {
          const pipeline = updater.body.arguments[1];
          let pipelineMapCount = 0;
          if (
            t.isArrowFunctionExpression(pipeline) &&
            pipeline.params.length === 2 &&
            t.isIdentifier(pipeline.params[1])
          ) {
            const applyMapName = pipeline.params[1].name;
            t.traverseFast(pipeline.body, (node) => {
              if (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: applyMapName })) {
                pipelineMapCount += 1;
              }
            });
          }
          if (pipelineMapCount > 0) {
            const candidate = {
              count: pipelineMapCount,
              stateIndex: state.index,
              updater: updater as t.ArrowFunctionExpression & { body: t.CallExpression },
            };
            pendingMaps =
              pendingMaps[0]?.stateIndex === state.index
                ? [...pendingMaps, candidate]
                : [candidate];
            if (mappedReorderState !== state.index) mappedReorderState = undefined;
            continue;
          }
        }

        let containsMappedReorder = false;
        const reorderCalls: Array<{
          call: t.CallExpression;
          kind: "reverse" | "sort";
        }> = [];
        let structural = false;
        t.traverseFast(updater.body, (node) => {
          if (!t.isCallExpression(node) || !t.isIdentifier(node.callee)) return;
          if (
            node.callee.name === structuralReorderIdentifier().name ||
            node.callee.name === structuralSortIdentifier().name
          ) {
            structural = true;
          } else if (node.callee.name === mapReorderIdentifier().name) {
            containsMappedReorder = true;
          } else if (node.callee.name === reorderIdentifier().name) {
            reorderCalls.push({ call: node, kind: "reverse" });
          } else if (node.callee.name === sortIdentifier().name) {
            reorderCalls.push({ call: node, kind: "sort" });
          }
        });
        if (structural) {
          mappedReorderState = undefined;
          pendingMaps = [];
          continue;
        }

        const hasPendingMaps = pendingMaps.length > 0 && pendingMaps[0].stateIndex === state.index;
        if (containsMappedReorder && reorderCalls.length === 0) {
          // A mapped reorder can start the next adjacent segment only when no unlinked map setter
          // sits before it. The later reorder-to-map pass handles proven maps after an existing
          // mapped reorder; an earlier unproven map must not be skipped when establishing lineage.
          mappedReorderState = pendingMaps.length === 0 ? state.index : undefined;
          pendingMaps = [];
          continue;
        }
        if (
          containsMappedReorder ||
          reorderCalls.length === 0 ||
          (!hasPendingMaps && mappedReorderState !== state.index)
        ) {
          mappedReorderState = undefined;
          pendingMaps = [];
          continue;
        }

        if (hasPendingMaps) {
          for (const candidate of pendingMaps) {
            candidate.updater.body.callee = t.cloneNode(queuedMapPipelineIdentifier());
            mapCount += candidate.count;
          }
        }
        for (const { call, kind } of reorderCalls) {
          call.callee = t.cloneNode(mapReorderIdentifier());
          if (kind === "reverse") mapReorderCount += 1;
          else mapSortCount += 1;
        }
        mappedReorderState = state.index;
        pendingMaps = [];
      }
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    mapCount,
    mapReorderCount,
    mapSortCount,
  };
}

function rewriteKeyedArraySortHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): { root: t.JSXElement; count: number; stateIndices: ReadonlySet<number> } {
  if (hintedStateIndices.size === 0) {
    return { root, count: 0, stateIndices: new Set() };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const returned = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !returned ||
        !t.isCallExpression(returned) ||
        returned.arguments.length > 1 ||
        !t.isMemberExpression(returned.callee) ||
        returned.callee.computed ||
        !t.isIdentifier(returned.callee.object, { name: updater.params[0].name }) ||
        !t.isIdentifier(returned.callee.property, { name: "toSorted" })
      ) {
        return;
      }
      const comparator = returned.arguments[0];
      if (
        comparator &&
        !t.isArrowFunctionExpression(comparator) &&
        !t.isFunctionExpression(comparator)
      ) {
        return;
      }
      if (comparator && validateCollectionCallback(comparator, "toSorted", safeGlobals)) return;

      const previous = t.cloneNode(updater.params[0]);
      const method = path.scope.generateUidIdentifier("farmToSorted");
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(method),
              t.memberExpression(t.cloneNode(previous), t.identifier("toSorted")),
            ),
          ]),
          t.returnStatement(
            t.callExpression(t.cloneNode(helperIdentifier()), [
              t.cloneNode(previous),
              t.cloneNode(method),
              ...(comparator ? [t.cloneNode(comparator, true)] : []),
            ]),
          ),
        ]),
      );
      count += 1;
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
    stateIndices,
  };
}

function rewriteKeyedArraySliceHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): { root: t.JSXElement; count: number; stateIndices: ReadonlySet<number> } {
  if (hintedStateIndices.size === 0) {
    return { root, count: 0, stateIndices: new Set() };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const updateExpression = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !t.isCallExpression(updateExpression) ||
        updateExpression.arguments.length < 1 ||
        updateExpression.arguments.length > 2 ||
        !t.isMemberExpression(updateExpression.callee) ||
        updateExpression.callee.computed ||
        !t.isIdentifier(updateExpression.callee.object, { name: updater.params[0].name }) ||
        !t.isIdentifier(updateExpression.callee.property, { name: "slice" })
      ) {
        return;
      }
      const bounds: t.Expression[] = [];
      for (const argument of updateExpression.arguments) {
        if (!t.isExpression(argument)) return;
        if (validateKeyedArrayPositionExpression(argument, safeGlobals) !== undefined) return;
        bounds.push(argument);
      }
      if (bounds.length === 1 && staticSliceIndex(bounds[0]) === 0) return;

      const previous = t.cloneNode(updater.params[0]);
      const sliceMethod = path.scope.generateUidIdentifier("farmSlice");
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(sliceMethod),
              t.memberExpression(t.cloneNode(previous), t.identifier("slice")),
            ),
          ]),
          t.returnStatement(
            t.callExpression(t.cloneNode(helperIdentifier()), [
              t.cloneNode(previous),
              t.cloneNode(sliceMethod),
              ...bounds.map((bound) => t.cloneNode(bound, true)),
            ]),
          ),
        ]),
      );
      count += 1;
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
    stateIndices,
  };
}

function rewriteKeyedArrayFilterHints(
  root: t.JSXElement,
  hintedStateIndices: ReadonlySet<number>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
  helperIdentifier: HelperIdentifier,
  safeGlobals: ReadonlySet<string>,
): { root: t.JSXElement; count: number; stateIndices: ReadonlySet<number> } {
  if (hintedStateIndices.size === 0) {
    return { root, count: 0, stateIndices: new Set() };
  }
  const file = expressionFile(t.cloneNode(root, true));
  const stateIndices = new Set<number>();
  let count = 0;
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state || !hintedStateIndices.has(state.index) || path.node.arguments.length !== 1) {
        return;
      }
      const updater = path.node.arguments[0];
      if (
        !t.isArrowFunctionExpression(updater) ||
        updater.async ||
        updater.generator ||
        updater.params.length !== 1 ||
        !t.isIdentifier(updater.params[0])
      ) {
        return;
      }
      const updateExpression = returnedExpression(updater);
      if (
        (t.isBlockStatement(updater.body) && updater.body.directives.length > 0) ||
        !t.isCallExpression(updateExpression) ||
        updateExpression.arguments.length !== 1 ||
        !t.isMemberExpression(updateExpression.callee) ||
        updateExpression.callee.computed ||
        !t.isIdentifier(updateExpression.callee.object, {
          name: updater.params[0].name,
        }) ||
        !t.isIdentifier(updateExpression.callee.property, { name: "filter" })
      ) {
        return;
      }
      const predicate = normalizeSafeKeyedFilterPredicate(
        updateExpression.arguments[0],
        safeGlobals,
      );
      if (!predicate) return;

      const previous = t.cloneNode(updater.params[0]);
      const filterMethod = path.scope.generateUidIdentifier("farmFilter");
      path.node.arguments[0] = t.arrowFunctionExpression(
        [t.cloneNode(previous)],
        t.blockStatement([
          t.variableDeclaration("const", [
            t.variableDeclarator(
              t.cloneNode(filterMethod),
              t.memberExpression(t.cloneNode(previous), t.identifier("filter")),
            ),
          ]),
          t.returnStatement(
            t.callExpression(t.cloneNode(helperIdentifier()), [
              t.cloneNode(previous),
              t.cloneNode(filterMethod),
              t.cloneNode(predicate, true),
            ]),
          ),
        ]),
      );
      count += 1;
      stateIndices.add(state.index);
      path.skip();
    },
  });
  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
    stateIndices,
  };
}

type KeyedCollectionTargetKind = "set" | "map";

interface PreparedKeyedCollectionUpdater {
  updater: t.ArrowFunctionExpression | t.FunctionExpression;
  mutations: number;
}

function collectionConstructorName(kind: KeyedCollectionTargetKind): "Set" | "Map" {
  return kind === "set" ? "Set" : "Map";
}

function isCollectionConstruction(
  expression: t.Expression | null | undefined,
  kind: KeyedCollectionTargetKind,
  previous?: t.Identifier,
): expression is t.NewExpression {
  if (
    !t.isNewExpression(expression) ||
    !t.isIdentifier(expression.callee, {
      name: collectionConstructorName(kind),
    })
  ) {
    return false;
  }
  if (!previous) return true;
  return (
    expression.arguments.length === 1 &&
    t.isIdentifier(expression.arguments[0], { name: previous.name })
  );
}

function collectionStateInitializerIsOwned(
  initialValue: t.Expression | undefined,
  kind: KeyedCollectionTargetKind,
  constructorIsGlobal: boolean,
): boolean {
  if (!initialValue || !constructorIsGlobal) return false;
  if (isCollectionConstruction(initialValue, kind)) return true;
  if (!t.isArrowFunctionExpression(initialValue) && !t.isFunctionExpression(initialValue)) {
    return false;
  }
  if (t.isBlockStatement(initialValue.body) && initialValue.body.body.length !== 1) return false;
  const value = returnedExpression(initialValue);
  return Boolean(value && isCollectionConstruction(value, kind));
}

function collectionStateHasOnlyOwnedReads(
  root: t.JSXElement,
  state: StateBinding,
  kind: KeyedCollectionTargetKind,
): boolean {
  const file = expressionFile(t.cloneNode(root, true));
  let valid = true;
  const readMethods = kind === "set" ? new Set(["has"]) : new Set(["get", "has"]);
  traverse(file, {
    ReferencedIdentifier(path) {
      if (
        !valid ||
        !t.isIdentifier(path.node) ||
        path.node.name !== state.valueName ||
        path.scope.hasBinding(path.node.name, { noGlobals: true })
      ) {
        return;
      }
      const parent = path.parentPath;
      if (
        parent.isNewExpression() &&
        t.isIdentifier(parent.node.callee, {
          name: collectionConstructorName(kind),
        }) &&
        parent.node.arguments.length === 1 &&
        parent.node.arguments[0] === path.node
      ) {
        return;
      }
      if (
        !parent.isMemberExpression() ||
        parent.node.object !== path.node ||
        parent.node.computed ||
        !t.isIdentifier(parent.node.property)
      ) {
        valid = false;
        path.stop();
        return;
      }
      const property = parent.node.property.name;
      if (property === "size") return;
      const call = parent.parentPath;
      if (
        !readMethods.has(property) ||
        !call?.isCallExpression() ||
        call.node.callee !== parent.node
      ) {
        valid = false;
        path.stop();
      }
    },
  });
  return valid;
}

function collectionMutationOperation(
  kind: KeyedCollectionTargetKind,
  method: string,
): "set-add" | "set-delete" | "map-set" | "map-delete" | undefined {
  if (kind === "set" && method === "add") return "set-add";
  if (kind === "set" && method === "delete") return "set-delete";
  if (kind === "map" && method === "set") return "map-set";
  if (kind === "map" && method === "delete") return "map-delete";
  return undefined;
}

function collectionMutationArgumentsAreValid(
  operation: ReturnType<typeof collectionMutationOperation>,
  args: readonly (t.Expression | t.JSXNamespacedName | t.ArgumentPlaceholder | t.SpreadElement)[],
): args is readonly t.Expression[] {
  if (!operation || args.some((argument) => !t.isExpression(argument))) return false;
  return operation === "map-set" ? args.length === 2 : args.length === 1;
}

function prepareKeyedCollectionUpdater(
  updater: t.ArrowFunctionExpression | t.FunctionExpression,
  kind: KeyedCollectionTargetKind,
  updateHelper: HelperIdentifier,
  mutationHelper: HelperIdentifier,
): PreparedKeyedCollectionUpdater | undefined {
  if (
    updater.async ||
    updater.generator ||
    updater.params.length !== 1 ||
    !t.isIdentifier(updater.params[0])
  ) {
    return undefined;
  }
  const previous = updater.params[0];

  if (t.isExpression(updater.body)) {
    if (
      !t.isCallExpression(updater.body) ||
      !t.isMemberExpression(updater.body.callee) ||
      updater.body.callee.computed ||
      !t.isIdentifier(updater.body.callee.property)
    ) {
      return undefined;
    }
    const operation = collectionMutationOperation(kind, updater.body.callee.property.name);
    if (
      (operation !== "set-add" && operation !== "map-set") ||
      !collectionMutationArgumentsAreValid(operation, updater.body.arguments) ||
      !isCollectionConstruction(updater.body.callee.object, kind, previous)
    ) {
      return undefined;
    }
    const collection = uniqueLocalIdentifier("_farmCollection", [updater]);
    const body = t.blockStatement([
      t.variableDeclaration("const", [
        t.variableDeclarator(
          t.cloneNode(collection),
          t.cloneNode(updater.body.callee.object, true),
        ),
      ]),
      t.returnStatement(
        t.callExpression(t.cloneNode(updateHelper()), [
          t.cloneNode(previous),
          t.callExpression(t.cloneNode(mutationHelper()), [
            t.cloneNode(collection),
            t.memberExpression(t.cloneNode(collection), t.cloneNode(updater.body.callee.property)),
            t.stringLiteral(operation),
            ...updater.body.arguments.map(
              (argument) => t.cloneNode(argument, true) as t.Expression,
            ),
          ]),
          t.stringLiteral(kind),
        ]),
      ),
    ]);
    return {
      updater: t.arrowFunctionExpression([t.cloneNode(previous)], body),
      mutations: 1,
    };
  }

  const cloned = t.cloneNode(updater, true);
  const file = expressionFile(cloned);
  let functionPath: NodePath<t.ArrowFunctionExpression | t.FunctionExpression> | undefined;
  traverse(file, {
    Function(path) {
      if (functionPath) return;
      if (path.isArrowFunctionExpression() || path.isFunctionExpression()) {
        functionPath = path;
      }
    },
  });
  if (!functionPath || !t.isBlockStatement(functionPath.node.body)) return undefined;
  const clonedPrevious = functionPath.node.params[0];
  if (!t.isIdentifier(clonedPrevious)) return undefined;

  let collectionDeclaration: NodePath<t.VariableDeclarator> | undefined;
  const updaterBody = functionPath.get("body");
  if (!updaterBody.isBlockStatement()) return undefined;
  for (const statement of updaterBody.get("body")) {
    if (!statement.isVariableDeclaration({ kind: "const" })) continue;
    for (const declaration of statement.get("declarations")) {
      if (
        declaration.isVariableDeclarator() &&
        t.isIdentifier(declaration.node.id) &&
        t.isExpression(declaration.node.init) &&
        isCollectionConstruction(declaration.node.init, kind, clonedPrevious)
      ) {
        if (collectionDeclaration) return undefined;
        collectionDeclaration = declaration;
      }
    }
  }
  if (!collectionDeclaration || !t.isIdentifier(collectionDeclaration.node.id)) return undefined;
  if (collectionDeclaration.scope.getBinding(collectionConstructorName(kind))) return undefined;
  const collectionName = collectionDeclaration.node.id.name;
  const collectionBinding = collectionDeclaration.scope.getBinding(collectionName);
  const previousBinding = functionPath.scope.getBinding(clonedPrevious.name);
  if (!collectionBinding || !previousBinding) return undefined;

  let valid = true;
  let mutations = 0;
  traverse(file, {
    ReferencedIdentifier(path) {
      if (!valid) return;
      const binding = path.scope.getBinding(path.node.name);
      const belongsToUpdater = path.getFunctionParent()?.node === functionPath?.node;
      if (binding === collectionBinding) {
        if (!belongsToUpdater) {
          valid = false;
          path.stop();
          return;
        }
        const parent = path.parentPath;
        if (parent.isReturnStatement() && parent.node.argument === path.node) return;
        if (
          !parent.isMemberExpression() ||
          parent.node.object !== path.node ||
          parent.node.computed ||
          !t.isIdentifier(parent.node.property)
        ) {
          valid = false;
          path.stop();
          return;
        }
        const method = parent.node.property.name;
        if (method === "size") return;
        const call = parent.parentPath;
        if (!call?.isCallExpression() || call.node.callee !== parent.node) {
          valid = false;
          path.stop();
          return;
        }
        const operation = collectionMutationOperation(kind, method);
        const read = kind === "set" ? method === "has" : method === "get" || method === "has";
        if (read) return;
        if (
          !collectionMutationArgumentsAreValid(operation, call.node.arguments) ||
          (call.parentPath.isMemberExpression() && call.parentPath.node.object === call.node)
        ) {
          valid = false;
          path.stop();
          return;
        }
        mutations += 1;
        return;
      }
      if (binding === previousBinding) {
        if (!belongsToUpdater) {
          valid = false;
          path.stop();
          return;
        }
        const parent = path.parentPath;
        if (parent.isReturnStatement() && parent.node.argument === path.node) return;
        if (
          parent.isNewExpression() &&
          parent.node.arguments.length === 1 &&
          parent.node.arguments[0] === path.node &&
          t.isIdentifier(parent.node.callee, {
            name: collectionConstructorName(kind),
          })
        ) {
          return;
        }
        if (
          parent.isMemberExpression() &&
          parent.node.object === path.node &&
          !parent.node.computed &&
          t.isIdentifier(parent.node.property)
        ) {
          const method = parent.node.property.name;
          const call = parent.parentPath;
          if (
            method === "size" ||
            ((kind === "set" ? method === "has" : method === "get" || method === "has") &&
              call?.isCallExpression() &&
              call.node.callee === parent.node)
          ) {
            return;
          }
        }
        valid = false;
        path.stop();
      }
    },
    ReturnStatement(path) {
      if (!valid || path.getFunctionParent()?.node !== functionPath?.node || !path.node.argument) {
        return;
      }
      const value = path.node.argument;
      const returnsOwnedCollection =
        (t.isIdentifier(value) &&
          (path.scope.getBinding(value.name) === collectionBinding ||
            path.scope.getBinding(value.name) === previousBinding)) ||
        isCollectionConstruction(value, kind);
      if (!returnsOwnedCollection) {
        valid = false;
        path.stop();
      }
    },
  });
  if (!valid || mutations === 0) return undefined;

  traverse(file, {
    CallExpression(path) {
      if (path.getFunctionParent()?.node !== functionPath?.node) return;
      const callee = path.node.callee;
      if (
        !t.isMemberExpression(callee) ||
        callee.computed ||
        !t.isIdentifier(callee.object, { name: collectionName }) ||
        path.scope.getBinding(collectionName) !== collectionBinding ||
        !t.isIdentifier(callee.property)
      ) {
        return;
      }
      const operation = collectionMutationOperation(kind, callee.property.name);
      if (!collectionMutationArgumentsAreValid(operation, path.node.arguments)) return;
      path.replaceWith(
        t.callExpression(t.cloneNode(mutationHelper()), [
          t.cloneNode(callee.object),
          t.memberExpression(t.cloneNode(callee.object), t.cloneNode(callee.property)),
          t.stringLiteral(operation!),
          ...path.node.arguments.map((argument) => t.cloneNode(argument, true) as t.Expression),
        ]),
      );
      path.skip();
    },
    ReturnStatement(path) {
      if (path.getFunctionParent()?.node !== functionPath?.node || !path.node.argument) return;
      path.node.argument = t.callExpression(t.cloneNode(updateHelper()), [
        t.cloneNode(clonedPrevious),
        t.cloneNode(path.node.argument, true),
        t.stringLiteral(kind),
      ]);
    },
  });
  const prepared = (file.program.body[0] as t.ExpressionStatement).expression;
  return t.isArrowFunctionExpression(prepared) || t.isFunctionExpression(prepared)
    ? { updater: prepared, mutations }
    : undefined;
}

function rewriteKeyedCollectionUpdateHints(
  root: t.JSXElement,
  targetKinds: ReadonlyMap<number, KeyedCollectionTargetKind>,
  states: readonly StateBinding[],
  statesBySetter: ReadonlyMap<string, StateBinding>,
  updateHelper: HelperIdentifier,
  mutationHelper: HelperIdentifier,
  globalCollections: ReadonlySet<string>,
): { root: t.JSXElement; count: number } {
  if (targetKinds.size === 0) return { root, count: 0 };
  const file = expressionFile(t.cloneNode(root, true));
  let count = 0;

  for (const [stateIndex, kind] of targetKinds) {
    const state = states[stateIndex];
    if (
      !state ||
      !collectionStateInitializerIsOwned(
        state.initialValue,
        kind,
        globalCollections.has(collectionConstructorName(kind)),
      ) ||
      !collectionStateHasOnlyOwnedReads(root, state, kind)
    ) {
      continue;
    }

    const replacements = new Map<t.CallExpression, PreparedKeyedCollectionUpdater>();
    let valid = true;
    traverse(file, {
      CallExpression(path) {
        if (!valid) return;
        const callee = path.get("callee");
        if (
          !callee.isIdentifier({ name: state.setterName }) ||
          callee.scope.hasBinding(callee.node.name, { noGlobals: true }) ||
          statesBySetter.get(callee.node.name)?.index !== stateIndex
        ) {
          return;
        }
        if (path.node.arguments.length !== 1 || !t.isExpression(path.node.arguments[0])) {
          valid = false;
          path.stop();
          return;
        }
        const update = path.node.arguments[0];
        if (path.scope.getBinding(collectionConstructorName(kind))) {
          valid = false;
          path.stop();
          return;
        }
        if (isCollectionConstruction(update, kind)) return;
        if (!t.isArrowFunctionExpression(update) && !t.isFunctionExpression(update)) {
          valid = false;
          path.stop();
          return;
        }
        const prepared = prepareKeyedCollectionUpdater(update, kind, updateHelper, mutationHelper);
        if (!prepared) {
          valid = false;
          path.stop();
          return;
        }
        replacements.set(path.node, prepared);
      },
    });
    if (!valid || replacements.size === 0) continue;

    traverse(file, {
      CallExpression(path) {
        const prepared = replacements.get(path.node);
        if (!prepared) return;
        path.node.arguments[0] = t.cloneNode(prepared.updater, true);
        count += prepared.mutations;
        path.skip();
      },
    });
  }

  return {
    root: (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement,
    count,
  };
}

// React handlers read state and props from the render that created them, even
// after an await or inside a deferred callback. Compiled reads are live, so a
// handler that can run code later reads each of them once, on entry.
function snapshotDeferredHandlerReads(
  root: t.JSXElement,
  reactiveNames: ReadonlySet<string>,
): t.JSXElement {
  if (reactiveNames.size === 0) return root;
  const file = expressionFile(t.cloneNode(root, true));
  traverse(file, {
    JSXAttribute(path) {
      if (!t.isJSXIdentifier(path.node.name) || !/^on[A-Z]/.test(path.node.name.name)) return;
      const value = path.get("value");
      if (!value.isJSXExpressionContainer()) return;
      const handler = value.get("expression");
      if (!handler.isArrowFunctionExpression() && !handler.isFunctionExpression()) return;
      let defers = false;
      handler.traverse({
        AwaitExpression(inner) {
          defers = true;
          inner.stop();
        },
        Function(inner) {
          defers = true;
          inner.stop();
        },
      });
      if (!defers) return;
      const snapshots = new Map<string, t.Identifier>();
      handler.traverse({
        ReferencedIdentifier(reference) {
          const name = reference.node.name;
          if (!reactiveNames.has(name) || reference.scope.hasBinding(name, { noGlobals: true }))
            return;
          let snapshot = snapshots.get(name);
          if (!snapshot) {
            snapshot = handler.scope.generateUidIdentifier(name);
            snapshots.set(name, snapshot);
          }
          reference.replaceWith(t.cloneNode(snapshot));
        },
      });
      if (snapshots.size === 0) return;
      const declaration = t.variableDeclaration(
        "const",
        [...snapshots].map(([name, snapshot]) =>
          t.variableDeclarator(snapshot, t.identifier(name)),
        ),
      );
      const body = handler.node.body;
      handler.node.body = t.isBlockStatement(body)
        ? t.blockStatement([declaration, ...body.body], body.directives)
        : t.blockStatement([declaration, t.returnStatement(body)]);
    },
  });
  return (file.program.body[0] as t.ExpressionStatement).expression as t.JSXElement;
}

function rewriteStateAccess(
  expression: t.Expression,
  stateParameter: t.Identifier,
  statesByValue: ReadonlyMap<string, StateBinding>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
): t.Expression {
  const file = expressionFile(cloneExpression(expression));
  traverse(file, {
    CallExpression(path) {
      const callee = path.get("callee");
      if (!callee.isIdentifier() || callee.scope.hasBinding(callee.node.name, { noGlobals: true }))
        return;
      const state = statesBySetter.get(callee.node.name);
      if (!state) return;
      callee.replaceWith(
        t.memberExpression(
          t.memberExpression(t.cloneNode(stateParameter), t.numericLiteral(state.index), true),
          t.identifier("set"),
        ),
      );
    },
    ReferencedIdentifier(path) {
      const state = statesByValue.get(path.node.name);
      if (!state || path.scope.hasBinding(path.node.name, { noGlobals: true })) return;
      path.replaceWith(
        t.callExpression(
          t.memberExpression(
            t.memberExpression(t.cloneNode(stateParameter), t.numericLiteral(state.index), true),
            t.identifier("get"),
          ),
          [],
        ),
      );
    },
  });
  return (file.program.body[0] as t.ExpressionStatement).expression;
}

function cleanJsxText(value: string): string {
  const lines = value.replace(/\r/g, "").split("\n");
  let result = "";
  for (let index = 0; index < lines.length; index += 1) {
    const lastNonEmptyLine = lines.slice(index + 1).every((line) => line.trim().length === 0);
    let line = lines[index].replace(/\t/g, " ").replace(/ +/g, " ");
    if (index > 0) line = line.replace(/^ /, "");
    if (!lastNonEmptyLine) line = line.replace(/ $/, "");
    if (line) result += line + (!lastNonEmptyLine ? " " : "");
  }
  return result;
}

function isTextExpression(
  expression: t.Expression,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
): boolean {
  if (collectStateDependencies(expression, statesByValue).length > 0) {
    return validateDerivedExpression(expression, safeGlobals) === undefined;
  }

  let supported = true;
  traverse(expressionFile(cloneExpression(expression)), {
    CallExpression(path) {
      if (!isSafeCompilerCall(path.node, safeGlobals)) {
        supported = false;
        path.stop();
      }
    },
    OptionalCallExpression(path) {
      supported = false;
      path.stop();
    },
    JSXElement(path) {
      supported = false;
      path.stop();
    },
    JSXFragment(path) {
      supported = false;
      path.stop();
    },
    ObjectExpression(path) {
      supported = false;
      path.stop();
    },
    Function(path) {
      supported = false;
      path.stop();
    },
  });
  return supported;
}

function jsxAttributeName(attribute: t.JSXAttribute): string | undefined {
  return t.isJSXIdentifier(attribute.name) ? attribute.name.name : undefined;
}

function jsxAttribute(element: t.JSXElement, name: string): t.JSXAttribute | undefined {
  return element.openingElement.attributes.find(
    (attribute): attribute is t.JSXAttribute =>
      t.isJSXAttribute(attribute) && jsxAttributeName(attribute) === name,
  );
}

function staticJsxAttributeString(attribute: t.JSXAttribute | undefined): string | undefined {
  if (!attribute?.value) return attribute ? "" : undefined;
  if (t.isStringLiteral(attribute.value)) return attribute.value.value;
  if (
    t.isJSXExpressionContainer(attribute.value) &&
    t.isStringLiteral(attribute.value.expression)
  ) {
    return attribute.value.expression.value;
  }
  return undefined;
}

function controlledSelectHasDynamicOptions(element: t.JSXElement): boolean {
  let dynamic = false;
  t.traverseFast(element, (node) => {
    if (dynamic || !t.isJSXElement(node)) return;
    const tag = node.openingElement.name;
    if (!t.isJSXIdentifier(tag) || (tag.name !== "option" && tag.name !== "optgroup")) return;
    dynamic = node.openingElement.attributes.some(
      (attribute) =>
        t.isJSXSpreadAttribute(attribute) ||
        (t.isJSXAttribute(attribute) &&
          t.isJSXExpressionContainer(attribute.value) &&
          !t.isJSXEmptyExpression(attribute.value.expression)),
    );
  });
  return dynamic;
}

interface ConditionalBlockShape {
  test: t.Expression;
  logical: boolean;
  truthy?: t.JSXElement;
  falsy?: t.JSXElement;
  branches: t.JSXElement[];
}

function isEmptyConditionalBranch(expression: t.Expression): boolean {
  return t.isNullLiteral(expression) || t.isBooleanLiteral(expression, { value: false });
}

/**
 * The host elements a conditional branch renders, or undefined when it is not one host element, an
 * empty branch, or a fragment of host elements. Fragment whitespace follows JSX: text that is only
 * whitespace across a line break renders nothing, while a space on one line is a text node, so a
 * fragment holding one keeps its own shape.
 */
function fragmentBranchElements(branch: t.Expression): t.JSXElement[] | undefined {
  if (isEmptyConditionalBranch(branch)) return [];
  if (t.isJSXElement(branch)) return [splitFragmentConditionals(branch)];
  if (!t.isJSXFragment(branch)) return undefined;
  const elements: t.JSXElement[] = [];
  for (const child of branch.children) {
    if (t.isJSXText(child) && !child.value.trim() && child.value.includes("\n")) continue;
    if (!t.isJSXElement(child)) return undefined;
    elements.push(splitFragmentConditionals(child));
  }
  return elements;
}

/**
 * One conditional per host element for a conditional whose branch is a fragment of host elements:
 * `test ? <><A /><B /></> : null` becomes `test ? <A /> : null` and `test ? <B /> : null`. A
 * fragment renders no node of its own, so the parts render the same DOM in the same place, and each
 * is a conditional the compiler already supports. For `test && <>…</>` the first part keeps `&&`, so
 * a falsy test such as 0 still renders once, as React renders it. Undefined when nothing splits.
 */
function splitFragmentConditional(expression: t.Expression): t.Expression[] | undefined {
  if (t.isLogicalExpression(expression, { operator: "&&" }) && t.isJSXFragment(expression.right)) {
    const elements = fragmentBranchElements(expression.right);
    if (!elements?.length || !t.isExpression(expression.left)) return undefined;
    return elements.map((element, index) =>
      index === 0
        ? t.logicalExpression("&&", t.cloneNode(expression.left as t.Expression, true), element)
        : t.conditionalExpression(
            t.cloneNode(expression.left as t.Expression, true),
            element,
            t.nullLiteral(),
          ),
    );
  }
  if (
    !t.isConditionalExpression(expression) ||
    !(t.isJSXFragment(expression.consequent) || t.isJSXFragment(expression.alternate))
  ) {
    return undefined;
  }
  const truthy = fragmentBranchElements(expression.consequent);
  const falsy = fragmentBranchElements(expression.alternate);
  if (!truthy || !falsy || truthy.length + falsy.length === 0) return undefined;
  return [
    ...truthy.map((element) =>
      t.conditionalExpression(t.cloneNode(expression.test, true), element, t.nullLiteral()),
    ),
    ...falsy.map((element) =>
      t.conditionalExpression(t.cloneNode(expression.test, true), t.nullLiteral(), element),
    ),
  ];
}

/** The element with every fragment conditional among its descendants split into one per element. */
function splitFragmentConditionals(element: t.JSXElement): t.JSXElement {
  const children: t.JSXElement["children"] = [];
  for (const child of element.children) {
    if (t.isJSXElement(child)) {
      children.push(splitFragmentConditionals(child));
      continue;
    }
    if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
      const parts = splitFragmentConditional(child.expression);
      if (parts) {
        children.push(...parts.map((part) => t.jsxExpressionContainer(part)));
        continue;
      }
    }
    children.push(child);
  }
  return t.jsxElement(
    element.openingElement,
    element.closingElement,
    children,
    element.selfClosing,
  );
}

function conditionalBlockShape(expression: t.Expression): ConditionalBlockShape | null {
  if (
    t.isLogicalExpression(expression, { operator: "&&" }) &&
    t.isExpression(expression.left) &&
    t.isJSXElement(expression.right)
  ) {
    return {
      test: expression.left,
      logical: true,
      truthy: expression.right,
      branches: [expression.right],
    };
  }
  if (!t.isConditionalExpression(expression)) return null;
  const branches = [expression.consequent, expression.alternate];
  if (
    !branches.every((branch) => t.isJSXElement(branch) || isEmptyConditionalBranch(branch)) ||
    !branches.some((branch) => t.isJSXElement(branch))
  ) {
    return null;
  }
  return {
    test: expression.test,
    logical: false,
    truthy: t.isJSXElement(expression.consequent) ? expression.consequent : undefined,
    falsy: t.isJSXElement(expression.alternate) ? expression.alternate : undefined,
    branches: branches.filter((branch): branch is t.JSXElement => t.isJSXElement(branch)),
  };
}

function isMapCall(expression: t.Expression): expression is t.CallExpression {
  return (
    t.isCallExpression(expression) &&
    t.isMemberExpression(expression.callee) &&
    !expression.callee.computed &&
    t.isExpression(expression.callee.object) &&
    t.isIdentifier(expression.callee.property, { name: "map" })
  );
}

function returnedExpression(
  callback: t.ArrowFunctionExpression | t.FunctionExpression,
): t.Expression | undefined {
  if (t.isExpression(callback.body)) return callback.body;
  if (callback.body.body.length !== 1 || !t.isReturnStatement(callback.body.body[0])) {
    return undefined;
  }
  const value = callback.body.body[0].argument;
  return value && t.isExpression(value) ? value : undefined;
}

const SAFE_COLLECTION_PIPELINE_METHODS = new Set(["filter", "slice", "toReversed", "toSorted"]);

function collectionPipelineMethod(expression: t.Expression): string | undefined {
  if (
    !t.isCallExpression(expression) ||
    !t.isMemberExpression(expression.callee) ||
    expression.callee.computed ||
    !t.isExpression(expression.callee.object) ||
    !t.isIdentifier(expression.callee.property)
  ) {
    return undefined;
  }
  return SAFE_COLLECTION_PIPELINE_METHODS.has(expression.callee.property.name)
    ? expression.callee.property.name
    : undefined;
}

function validateCollectionCallback(
  callback: t.ArrowFunctionExpression | t.FunctionExpression,
  method: "filter" | "toSorted",
  safeGlobals: ReadonlySet<string>,
): string | undefined {
  const expectedParameters = method === "filter" ? "one item and an optional index" : "two items";
  const validParameterCount =
    method === "filter"
      ? callback.params.length >= 1 && callback.params.length <= 2
      : callback.params.length === 2;
  if (
    callback.async ||
    callback.generator ||
    !validParameterCount ||
    callback.params.some((parameter) => !t.isIdentifier(parameter))
  ) {
    return `${method} callbacks must be synchronous and use ${expectedParameters}`;
  }
  if (containsDirectHookCall(callback)) {
    return `Hooks cannot be called inside a ${method} callback`;
  }
  const value = returnedExpression(callback);
  if (!value) return `${method} callbacks must return one expression`;
  const unsupported = validateDerivedExpression(value, safeGlobals);
  return unsupported ? `${method} callbacks cannot use ${unsupported}` : undefined;
}

function isPrimitiveLiteral(node: t.Node | null): boolean {
  return (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node) ||
    t.isNullLiteral(node)
  );
}

/**
 * A JSX list over an array literal of primitives (`["all", "done"].map(...)`) builds a new array
 * on every render, which the compiler cannot track as a collection. When every callback in the
 * pipeline is inline and takes at most an item and an index, nothing can observe or mutate that
 * array, so it moves to a module constant and the list compiles like one over any constant.
 */
interface InlinableChild {
  props: Map<string, string>;
  root: t.JSXElement;
  scope: NodePath["scope"];
  localNames: Set<string>;
  freeNames: Set<string>;
}

/**
 * A module-local child such as `function Footer({ remaining }) { return <footer>...</footer>; }`
 * that calls no hooks and returns one JSX element renders the same output wherever it is used.
 * Returns what inlining it needs, or undefined when inlining could change what React would do.
 */
function inlinableChild(
  name: string,
  programPath: NodePath<t.Program>,
): InlinableChild | undefined {
  const binding = programPath.scope.getBinding(name);
  if (!binding?.constant || (binding.kind !== "hoisted" && binding.kind !== "const")) return;
  // Every reference must be a JSX tag (or an export): `Child.defaultProps = ...` and other uses
  // of the function itself can change what React renders.
  const referencedOnlyAsTag = binding.referencePaths.every(
    (reference) =>
      reference.isJSXIdentifier() ||
      reference.parentPath?.isExportSpecifier() ||
      reference.parentPath?.isExportDefaultDeclaration(),
  );
  if (!referencedOnlyAsTag) return;
  const functionPath = binding.path.isFunctionDeclaration()
    ? binding.path
    : binding.path.isVariableDeclarator()
      ? binding.path.get("init")
      : undefined;
  if (
    !functionPath ||
    Array.isArray(functionPath) ||
    !(
      functionPath.isFunctionDeclaration() ||
      functionPath.isArrowFunctionExpression() ||
      functionPath.isFunctionExpression()
    )
  ) {
    return;
  }
  const fn = functionPath.node as t.Function;
  if (fn.async || fn.generator || fn.params.length > 1) return;
  const props = new Map<string, string>();
  const param = fn.params[0];
  if (param) {
    if (!t.isObjectPattern(param)) return;
    for (const property of param.properties) {
      if (
        !t.isObjectProperty(property) ||
        property.computed ||
        !t.isIdentifier(property.key) ||
        !t.isIdentifier(property.value) ||
        property.key.name === "children"
      ) {
        return;
      }
      props.set(property.key.name, property.value.name);
    }
  }
  const body = fn.body;
  const returned = t.isJSXElement(body)
    ? body
    : t.isBlockStatement(body) &&
        body.body.length === 1 &&
        t.isReturnStatement(body.body[0]) &&
        t.isJSXElement(body.body[0].argument)
      ? body.body[0].argument
      : undefined;
  if (!returned) return;
  let unsafe = false;
  const localNames = new Set<string>();
  const freeNames = new Set<string>();
  functionPath.traverse({
    CallExpression(path) {
      const callee = path.node.callee;
      const calleeName = t.isIdentifier(callee)
        ? callee.name
        : t.isMemberExpression(callee) && !callee.computed && t.isIdentifier(callee.property)
          ? callee.property.name
          : "";
      if (/^use([A-Z0-9]|$)/.test(calleeName)) unsafe = true;
    },
    ThisExpression() {
      unsafe = true;
    },
    Identifier(path) {
      if (path.node.name === "arguments") unsafe = true;
    },
    JSXIdentifier(path) {
      // A tag naming the child itself would inline forever.
      if (path.node.name === name) unsafe = true;
    },
    Scopable(path) {
      for (const local of Object.keys(path.scope.bindings)) localNames.add(local);
    },
    ReferencedIdentifier(path) {
      const reference = path.node.name;
      const owner = path.scope.getBinding(reference);
      if (!owner || owner.scope === programPath.scope) freeNames.add(reference);
    },
  });
  if (unsafe) return;
  for (const local of props.values()) localNames.delete(local);
  return { props, root: returned, scope: functionPath.scope, localNames, freeNames };
}

function isDuplicableProp(expression: t.Expression, safeGlobals: ReadonlySet<string>): boolean {
  return (
    t.isArrowFunctionExpression(expression) ||
    t.isFunctionExpression(expression) ||
    validateDerivedExpression(expression, safeGlobals) === undefined
  );
}

/**
 * Replaces `<Child prop={value} />` in a compiler candidate with the child's own JSX, props
 * substituted, so the parent compiles as one template instead of keeping the child as an island
 * that re-renders through React. Only children `inlinableChild` accepts are inlined, and only
 * when the move cannot change which binding a name refers to or how often a prop is evaluated.
 */
function inlineStatelessChildren(
  component: NodePath,
  programPath: NodePath<t.Program>,
  safeGlobals: ReadonlySet<string>,
): void {
  let budget = 64;
  component.traverse({
    JSXElement(path) {
      const tag = path.node.openingElement.name;
      if (!t.isJSXIdentifier(tag) || !isComponentName(tag.name) || budget <= 0) return;
      if (path.scope.getBinding(tag.name) !== programPath.scope.getBinding(tag.name)) return;
      const child = inlinableChild(tag.name, programPath);
      if (!child || meaningfulJsxChildren(path.node).length > 0) return;
      const values = new Map<string, t.Expression>();
      for (const attribute of path.node.openingElement.attributes) {
        if (!t.isJSXAttribute(attribute) || !t.isJSXIdentifier(attribute.name)) return;
        const prop = attribute.name.name;
        if (prop === "key" || prop === "ref" || prop === "children") return;
        const value = attribute.value;
        const expression =
          value === null || value === undefined
            ? t.booleanLiteral(true)
            : t.isStringLiteral(value)
              ? t.stringLiteral(value.value)
              : t.isJSXExpressionContainer(value) && t.isExpression(value.expression)
                ? value.expression
                : undefined;
        if (!expression) return;
        values.set(prop, expression);
      }
      // A prop the child never reads is dropped, so it must have no effects.
      for (const [prop, expression] of values) {
        if (!child.props.has(prop) && !isDuplicableProp(expression, safeGlobals)) return;
      }
      // The child's free names must mean the same thing at the use site.
      for (const name of child.freeNames) {
        if (child.props.has(name) || [...child.props.values()].includes(name)) continue;
        if (path.scope.getBinding(name) !== child.scope.getBinding(name)) return;
      }
      const root = t.cloneNode(child.root, true);
      const file = expressionFile(root);
      const counts = new Map<string, number>();
      const localToProp = new Map([...child.props].map(([prop, local]) => [local, prop]));
      let rejected = false;
      traverse(file, {
        ReferencedIdentifier(reference) {
          const prop = localToProp.get(reference.node.name);
          if (!prop || reference.scope.hasBinding(reference.node.name, { noGlobals: true })) return;
          // A prop used as a tag (`<Icon />`) cannot take an expression's place.
          if (t.isJSXIdentifier(reference.node)) rejected = true;
          counts.set(prop, (counts.get(prop) ?? 0) + 1);
        },
      });
      for (const [prop, count] of counts) {
        const value = values.get(prop);
        if (!value) continue;
        if (count > 1 && !isDuplicableProp(value, safeGlobals)) rejected = true;
        // A name the prop reads must not be rebound by the child's own callbacks.
        traverse(expressionFile(t.cloneNode(value, true)), {
          ReferencedIdentifier(reference) {
            if (child.localNames.has(reference.node.name)) rejected = true;
          },
        });
      }
      if (rejected) return;
      traverse(file, {
        ReferencedIdentifier(reference) {
          const prop = localToProp.get(reference.node.name);
          if (!prop || reference.scope.hasBinding(reference.node.name, { noGlobals: true })) return;
          const value = values.get(prop);
          const replacement = value
            ? t.cloneNode(value, true)
            : t.unaryExpression("void", t.numericLiteral(0));
          reference.replaceWith(replacement);
          reference.skip();
        },
      });
      budget -= 1;
      path.replaceWith((file.program.body[0] as t.ExpressionStatement).expression);
    },
  });
}

function hoistConstantListCollections(component: NodePath, programPath: NodePath<t.Program>): void {
  const hoisted: t.VariableDeclaration[] = [];
  component.traverse({
    CallExpression(path) {
      if (!isMapCall(path.node) || !path.findParent((parent) => parent.isJSXExpressionContainer()))
        return;
      const calls: t.CallExpression[] = [path.node];
      let source = (path.node.callee as t.MemberExpression).object as t.Expression;
      while (collectionPipelineMethod(source)) {
        calls.push(source as t.CallExpression);
        source = ((source as t.CallExpression).callee as t.MemberExpression).object as t.Expression;
      }
      if (!t.isArrayExpression(source) || !source.elements.every(isPrimitiveLiteral)) return;
      const callbacksReachOnlyItems = calls.every(
        (call) =>
          call.arguments.every(
            (argument) =>
              !t.isFunction(argument) ||
              ((t.isArrowFunctionExpression(argument) || t.isFunctionExpression(argument)) &&
                argument.params.length <= 2),
          ) &&
          call.arguments.every(
            (argument) => t.isFunction(argument) || isPrimitiveLiteral(argument),
          ),
      );
      if (!callbacksReachOnlyItems) return;
      const identifier = programPath.scope.generateUidIdentifier("farmListItems");
      hoisted.push(
        t.variableDeclaration("const", [t.variableDeclarator(identifier, t.cloneNode(source))]),
      );
      const owner = calls[calls.length - 1].callee as t.MemberExpression;
      owner.object = t.cloneNode(identifier);
    },
  });
  if (hoisted.length === 0) return;
  const lastImport = programPath
    .get("body")
    .filter((statement) => statement.isImportDeclaration())
    .at(-1);
  if (lastImport) lastImport.insertAfter(hoisted);
  else programPath.unshiftContainer("body", hoisted);
}

function isCollectionPipelineLength(path: NodePath<t.CallExpression>): boolean {
  const parent = path.parent;
  return (
    t.isMemberExpression(parent) &&
    parent.object === path.node &&
    !parent.computed &&
    t.isIdentifier(parent.property, { name: "length" }) &&
    collectionPipelineMethod(path.node) !== undefined
  );
}

function validateCollectionPipeline(
  expression: t.Expression,
  safeGlobals: ReadonlySet<string>,
): string | undefined {
  const method = collectionPipelineMethod(expression);
  if (!method || !t.isCallExpression(expression)) {
    return validateDerivedExpression(expression, safeGlobals);
  }

  const source = (expression.callee as t.MemberExpression).object as t.Expression;
  const sourceUnsupported = collectionPipelineMethod(source)
    ? validateCollectionPipeline(source, safeGlobals)
    : validateDerivedExpression(source, safeGlobals);
  if (sourceUnsupported) return sourceUnsupported;

  if (method === "filter") {
    if (
      expression.arguments.length !== 1 ||
      (!t.isArrowFunctionExpression(expression.arguments[0]) &&
        !t.isFunctionExpression(expression.arguments[0]))
    ) {
      return "filter requires one inline callback";
    }
    return validateCollectionCallback(expression.arguments[0], "filter", safeGlobals);
  }

  if (method === "toSorted") {
    if (expression.arguments.length === 0) return undefined;
    if (
      expression.arguments.length !== 1 ||
      (!t.isArrowFunctionExpression(expression.arguments[0]) &&
        !t.isFunctionExpression(expression.arguments[0]))
    ) {
      return "toSorted requires an optional inline comparator";
    }
    return validateCollectionCallback(expression.arguments[0], "toSorted", safeGlobals);
  }

  const maximumArguments = method === "slice" ? 2 : 0;
  if (expression.arguments.length > maximumArguments) {
    return `${method} accepts at most ${maximumArguments} compiler-safe arguments`;
  }
  for (const argument of expression.arguments) {
    if (!t.isExpression(argument)) return `${method} does not support spread arguments`;
    const unsupported = validateDerivedExpression(argument, safeGlobals);
    if (unsupported) return `${method} arguments cannot use ${unsupported}`;
  }
  return undefined;
}

function containsDirectHookCall(
  callback: t.ArrowFunctionExpression | t.FunctionExpression,
): boolean {
  let found = false;
  traverse(expressionFile(t.cloneNode(callback, true)), {
    CallExpression(path) {
      const callee = path.node.callee;
      const name = t.isIdentifier(callee)
        ? callee.name
        : t.isMemberExpression(callee) && !callee.computed && t.isIdentifier(callee.property)
          ? callee.property.name
          : "";
      if (/^use[A-Z0-9]/.test(name)) {
        found = true;
        path.stop();
      }
    },
  });
  return found;
}

function jsxKeyExpression(element: t.JSXElement): t.Expression | undefined {
  for (const attribute of element.openingElement.attributes) {
    if (!t.isJSXAttribute(attribute) || !t.isJSXIdentifier(attribute.name, { name: "key" })) {
      continue;
    }
    if (t.isStringLiteral(attribute.value)) return t.stringLiteral(attribute.value.value);
    if (
      t.isJSXExpressionContainer(attribute.value) &&
      !t.isJSXEmptyExpression(attribute.value.expression)
    )
      return attribute.value.expression;
  }
  return undefined;
}

function validateKeyFunction(
  callback: t.ArrowFunctionExpression | t.FunctionExpression,
  keyExpression: t.Expression,
  safeGlobals: ReadonlySet<string>,
): string | undefined {
  if (
    callback.async ||
    callback.generator ||
    callback.params.length < 1 ||
    callback.params.length > 2 ||
    !t.isIdentifier(callback.params[0]) ||
    (callback.params[1] !== undefined && !t.isIdentifier(callback.params[1]))
  ) {
    return "keyed list callbacks must be synchronous and use item and optional index identifiers";
  }
  const item = callback.params[0].name;
  const index = t.isIdentifier(callback.params[1]) ? callback.params[1].name : undefined;
  if (index && referencesIdentifier(keyExpression, index)) {
    return "keyed list keys cannot depend on the array index";
  }
  if (!referencesIdentifier(keyExpression, item)) {
    return "keyed list keys must depend on the mapped item";
  }
  const unsupported = validateDerivedExpression(keyExpression, safeGlobals);
  return unsupported ? `keyed list keys cannot use ${unsupported}` : undefined;
}

function isPublicListElement(element: t.JSXElement, listNames: ReadonlySet<string>): boolean {
  const name = element.openingElement.name;
  return t.isJSXIdentifier(name) && listNames.has(name.name);
}

function meaningfulJsxChildren(element: t.JSXElement): t.JSXElement["children"] {
  return element.children.filter((child) => {
    if (t.isJSXText(child)) return child.value.trim().length > 0;
    return !(t.isJSXExpressionContainer(child) && t.isJSXEmptyExpression(child.expression));
  });
}

function analyzeMapList(
  expression: t.CallExpression,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
): { dependencies?: number[]; reason?: string } {
  const callee = expression.callee as t.MemberExpression;
  const collection = callee.object as t.Expression;
  const collectionUnsupported = validateCollectionPipeline(collection, safeGlobals);
  if (collectionUnsupported) {
    return {
      reason: `keyed list collection cannot use ${collectionUnsupported}`,
    };
  }
  if (
    expression.arguments.length !== 1 ||
    (!t.isArrowFunctionExpression(expression.arguments[0]) &&
      !t.isFunctionExpression(expression.arguments[0]))
  ) {
    return { reason: "keyed list map must use one inline render callback" };
  }
  const callback = expression.arguments[0];
  if (containsDirectHookCall(callback)) {
    return {
      reason: "Hooks cannot be called directly inside a keyed list callback",
    };
  }
  const row = returnedExpression(callback);
  if (!row || !t.isJSXElement(row)) {
    return { reason: "keyed list map callbacks must return one React element" };
  }
  const key = jsxKeyExpression(row);
  if (!key)
    return {
      reason: "automatically compiled lists require an explicit item key",
    };
  const keyReason = validateKeyFunction(callback, key, safeGlobals);
  if (keyReason) return { reason: keyReason };
  return { dependencies: collectStateDependencies(expression, statesByValue) };
}

function listAttributeExpression(element: t.JSXElement, name: string): t.Expression | undefined {
  for (const attribute of element.openingElement.attributes) {
    if (
      t.isJSXAttribute(attribute) &&
      t.isJSXIdentifier(attribute.name, { name }) &&
      t.isJSXExpressionContainer(attribute.value) &&
      !t.isJSXEmptyExpression(attribute.value.expression)
    ) {
      return attribute.value.expression;
    }
  }
  return undefined;
}

function analyzePublicList(
  element: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
): { dependencies?: number[]; reason?: string } {
  if (element.openingElement.attributes.some((attribute) => t.isJSXSpreadAttribute(attribute))) {
    return {
      reason: "compiled List boundaries do not support JSX attribute spreads",
    };
  }
  const each = listAttributeExpression(element, "each");
  const by = listAttributeExpression(element, "by");
  if (!each || !by) return { reason: "List requires explicit each and by properties" };
  const collectionUnsupported = validateCollectionPipeline(each, safeGlobals);
  if (collectionUnsupported) {
    return { reason: `List each cannot use ${collectionUnsupported}` };
  }
  if (!t.isArrowFunctionExpression(by) && !t.isFunctionExpression(by)) {
    return { reason: "compiled List by must use an inline key function" };
  }
  const key = returnedExpression(by);
  if (!key) return { reason: "compiled List by must return one key expression" };
  const keyReason = validateKeyFunction(by, key, safeGlobals);
  if (keyReason) return { reason: keyReason };

  const children = meaningfulJsxChildren(element);
  if (
    children.length !== 1 ||
    !t.isJSXExpressionContainer(children[0]) ||
    t.isJSXEmptyExpression(children[0].expression) ||
    (!t.isArrowFunctionExpression(children[0].expression) &&
      !t.isFunctionExpression(children[0].expression))
  ) {
    return {
      reason: "compiled List children must use one inline render function",
    };
  }
  const render = children[0].expression;
  if (!returnedExpression(render)) {
    return { reason: "compiled List children must return one React element" };
  }
  if (containsDirectHookCall(render)) {
    return { reason: "Hooks cannot be called directly inside List children" };
  }
  return { dependencies: collectStateDependencies(element, statesByValue) };
}

interface KeyedRowsShape {
  collection: t.Expression;
  collectionDependency?: number;
  structureDependencies: number[];
  keyCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  renderCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  row: t.JSXElement;
  dependencies: number[];
  bindings: PendingKeyedRowBinding[];
  events: PendingKeyedRowEvent[];
  conditionals: PendingKeyedRowConditional[];
  rowReason?: string;
  syntax: "map" | "list";
}

function validateKeyedRowEventHandler(
  handler: t.ArrowFunctionExpression | t.FunctionExpression,
): string | undefined {
  let reason: string | undefined;
  traverse(expressionFile(t.cloneNode(handler, true)), {
    MetaProperty(path) {
      reason = "meta properties";
      path.stop();
    },
    ReferencedIdentifier(path) {
      if (path.node.name !== "arguments") return;
      reason = "arguments access";
      path.stop();
    },
    Super(path) {
      reason = "super access";
      path.stop();
    },
    ThisExpression(path) {
      reason = "this access";
      path.stop();
    },
  });
  return reason;
}

function stabilizeDeferredEventCurrentTarget(
  handler: t.ArrowFunctionExpression | t.FunctionExpression,
  compilerSetters: ReadonlySet<string>,
): t.ArrowFunctionExpression | t.FunctionExpression {
  const cloned = t.cloneNode(handler, true);
  const eventParameter = cloned.params[0];
  if (!t.isIdentifier(eventParameter) || compilerSetters.size === 0) return cloned;
  const file = expressionFile(cloned);
  const expression = (file.program.body[0] as t.ExpressionStatement).expression;
  if (!t.isArrowFunctionExpression(expression) && !t.isFunctionExpression(expression)) {
    return cloned;
  }
  const rootBindingIdentifier = expression.params[0];
  const snapshots: Array<{ identifier: t.Identifier; value: t.Expression }> = [];
  const snapshotsByProperty = new Map<string, t.Identifier>();
  const replaceCurrentTarget = (
    path: NodePath<t.MemberExpression | t.OptionalMemberExpression>,
  ) => {
    const property = path.node.property;
    const isCurrentTarget = path.node.computed
      ? t.isStringLiteral(property, { value: "currentTarget" })
      : t.isIdentifier(property, { name: "currentTarget" });
    if (!isCurrentTarget || !t.isIdentifier(path.node.object, { name: eventParameter.name }))
      return;
    const binding = path.scope.getBinding(eventParameter.name);
    if (!binding || binding.identifier !== rootBindingIdentifier) return;
    const setterCall = path.findParent(
      (parent) =>
        parent.isCallExpression() &&
        t.isIdentifier(parent.node.callee) &&
        compilerSetters.has(parent.node.callee.name),
    );
    if (!setterCall) return;
    const deferredFunction = path.findParent(
      (parent) => parent.isFunction() && parent.node !== expression,
    );
    if (!deferredFunction || !deferredFunction.findParent((parent) => parent === setterCall))
      return;

    const parent = path.parentPath;
    const propertyRead =
      (parent?.isMemberExpression() || parent?.isOptionalMemberExpression()) &&
      parent.node.object === path.node
        ? parent
        : path;
    const snapshotProperty =
      propertyRead === path
        ? "element"
        : propertyRead.node.computed
          ? t.isStringLiteral(propertyRead.node.property)
            ? propertyRead.node.property.value
            : `computed${snapshots.length}`
          : t.isIdentifier(propertyRead.node.property)
            ? propertyRead.node.property.name
            : `property${snapshots.length}`;
    let snapshot = snapshotsByProperty.get(snapshotProperty);
    if (!snapshot) {
      const suffix = snapshotProperty
        .replace(/[^A-Za-z0-9_$]/g, " ")
        .replace(/(?:^|\s+)([A-Za-z0-9_$])/g, (_match, character: string) =>
          character.toUpperCase(),
        )
        .replace(/\s/g, "");
      snapshot = uniqueLocalIdentifier(`_farmCurrentTarget${suffix}`, [
        expression,
        ...snapshots.map((entry) => entry.identifier),
      ]);
      snapshotsByProperty.set(snapshotProperty, snapshot);
      snapshots.push({
        identifier: snapshot,
        value: t.cloneNode(propertyRead.node, true) as t.Expression,
      });
    }
    propertyRead.replaceWith(t.cloneNode(snapshot));
    propertyRead.skip();
  };
  traverse(file, {
    MemberExpression: replaceCurrentTarget,
    OptionalMemberExpression: replaceCurrentTarget,
  });
  if (snapshots.length === 0) return expression;

  const declarations = snapshots.map(({ identifier, value }) =>
    t.variableDeclaration("const", [t.variableDeclarator(t.cloneNode(identifier), value)]),
  );
  if (t.isBlockStatement(expression.body)) {
    expression.body.body.unshift(...declarations);
  } else {
    expression.body = t.blockStatement([...declarations, t.returnStatement(expression.body)]);
  }
  return expression;
}

function stabilizeDeferredEventCurrentTargets(
  root: t.JSXElement,
  compilerSetters: ReadonlySet<string>,
): t.JSXElement {
  const file = expressionFile(t.cloneNode(root, true));
  traverse(file, {
    JSXAttribute(path) {
      if (!t.isJSXIdentifier(path.node.name) || !/^on[A-Z]/.test(path.node.name.name)) return;
      const value = path.node.value;
      if (
        !t.isJSXExpressionContainer(value) ||
        (!t.isArrowFunctionExpression(value.expression) &&
          !t.isFunctionExpression(value.expression))
      ) {
        return;
      }
      value.expression = stabilizeDeferredEventCurrentTarget(value.expression, compilerSetters);
    },
  });
  const expression = (file.program.body[0] as t.ExpressionStatement).expression;
  return t.isJSXElement(expression) ? expression : t.cloneNode(root, true);
}

// SVG and MathML element names that HTML does not share, for rows a component
// renders into an `<svg>` another component owns.
const FOREIGN_ELEMENT_NAMES = new Set(
  [
    "animate animateMotion animateTransform circle clipPath defs desc ellipse",
    "feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix",
    "feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood",
    "feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode",
    "feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile",
    "feTurbulence filter foreignObject g image line linearGradient marker mask",
    "metadata mpath path pattern polygon polyline radialGradient rect set stop svg",
    "switch symbol text textPath tspan use view",
    "math maction menclose merror mfrac mi mmultiscripts mn mo mover mpadded",
    "mphantom mprescripts mroot mrow ms mspace msqrt mstyle msub msubsup msup",
    "mtable mtd mtext mtr munder munderover semantics annotation",
  ]
    .join(" ")
    .split(" "),
);

function markForeignContent(programPath: NodePath<t.Program>): void {
  let depth = 0;
  programPath.traverse({
    JSXElement: {
      enter(path) {
        // Babel preserves `extra` through JSX clones. Keep foreignObject conservative,
        // just like the React-owned subtree fallback; this does not widen eligibility.
        if (depth > 0) path.node.extra = { ...path.node.extra, farmForeignContent: true };
        const name = path.node.openingElement.name;
        if (t.isJSXIdentifier(name) && (name.name === "svg" || name.name === "math")) depth++;
      },
      exit(path) {
        const name = path.node.openingElement.name;
        if (t.isJSXIdentifier(name) && (name.name === "svg" || name.name === "math")) depth--;
      },
    },
  });
}

function isForeignContent(element: t.JSXElement): boolean {
  const name = element.openingElement.name;
  return (
    element.extra?.farmForeignContent === true ||
    (t.isJSXIdentifier(name) && FOREIGN_ELEMENT_NAMES.has(name.name))
  );
}

/**
 * Props the runtime's attribute writes don't reproduce: React applies `defaultValue` and
 * `defaultChecked` as properties, and writes booleanish `spellCheck`/`draggable`/`contentEditable` as
 * "true"/"false" where the runtime writes "" or removes the attribute.
 */
function reactOwnedAttribute(name: string, attribute: t.JSXAttribute): boolean {
  if (name === "defaultValue" || name === "defaultChecked") return true;
  return (
    (name === "spellCheck" || name === "draggable" || name === "contentEditable") &&
    !t.isStringLiteral(attribute.value)
  );
}

/** Why a keyed row form field needs React to own it, if it does. */
function keyedRowFieldReason(element: t.JSXElement): string | undefined {
  const tag = (element.openingElement.name as t.JSXIdentifier).name;
  const attributeNames = new Set(
    element.openingElement.attributes
      .filter((attribute): attribute is t.JSXAttribute => t.isJSXAttribute(attribute))
      .map(jsxAttributeName)
      .filter((name): name is string => name !== undefined),
  );
  const controlled = attributeNames.has("value") || attributeNames.has("checked");
  if (attributeNames.has("contentEditable")) {
    return "content-editable keyed rows require React ownership";
  }
  if (tag === "input" && controlled) {
    const type = jsxAttribute(element, "type");
    const staticType = staticJsxAttributeString(type);
    if (type && staticType === undefined) {
      return "controlled keyed row inputs require a static type";
    }
    if (attributeNames.has("value") && staticType?.toLowerCase() === "file") {
      return "file inputs require React ownership";
    }
  }
  if (tag === "textarea" && controlled && meaningfulJsxChildren(element).length > 0) {
    return "controlled keyed row textareas cannot also use children";
  }
  if (tag === "select" && controlled && controlledSelectHasDynamicOptions(element)) {
    return "controlled keyed row selects require static options";
  }
  return undefined;
}

/** The inline handler a keyed row event can run from its rows block, or why it cannot. */
function keyedRowEventHandler(
  attribute: t.JSXAttribute,
): t.ArrowFunctionExpression | t.FunctionExpression | string {
  if (
    !t.isJSXExpressionContainer(attribute.value) ||
    (!t.isArrowFunctionExpression(attribute.value.expression) &&
      !t.isFunctionExpression(attribute.value.expression))
  ) {
    return "interactive compiled keyed rows require inline synchronous event handlers";
  }
  const handler = attribute.value.expression;
  if (handler.async || handler.generator) {
    return "interactive compiled keyed row handlers must be synchronous";
  }
  if (containsDirectHookCall(handler)) {
    return "Hooks cannot be called inside compiled keyed row handlers";
  }
  const unsupported = validateKeyedRowEventHandler(handler);
  if (unsupported) return `interactive compiled keyed row handlers cannot use ${unsupported}`;
  return handler;
}

/**
 * Visits a keyed row's host elements in document order, including the elements of its logical
 * and ternary branches. Lists and components are not entered: their own rows and fibers own their
 * events. The location names an element the same way in every clone of the row. A static
 * element's location is its element path joined by dots; a branch adds `/<child index><t|f>`.
 */
function forEachKeyedRowElement(
  row: t.JSXElement,
  visit: (element: t.JSXElement, location: string) => void,
): void {
  const walk = (element: t.JSXElement, location: string): void => {
    visit(element, location);
    let elementIndex = 0;
    element.children.forEach((child, childIndex) => {
      if (t.isJSXElement(child)) {
        if (isHostElement(child))
          walk(child, location ? `${location}.${elementIndex}` : `${elementIndex}`);
        elementIndex += 1;
        return;
      }
      if (!t.isJSXExpressionContainer(child) || t.isJSXEmptyExpression(child.expression)) return;
      const shape = conditionalBlockShape(child.expression);
      if (shape?.truthy) walk(shape.truthy, `${location}/${childIndex}t`);
      if (shape?.falsy) walk(shape.falsy, `${location}/${childIndex}f`);
    });
  };
  walk(row, "");
}

/**
 * Events of a row whose conditional content compiler-owned host blocks render: on its static
 * elements and inside its branches. Each element's descriptor lists its event ids, so the runtime
 * records them when it mounts the element and the rows container needs no static path. Returns
 * undefined when a handler cannot run from the rows block.
 */
function hostBlockKeyedRowEvents(
  row: t.JSXElement,
  compilerSetters: ReadonlySet<string>,
):
  | {
      events: PendingKeyedRowEvent[];
      elements: Map<t.JSXElement, number[]>;
      attributes: Set<t.JSXAttribute>;
    }
  | undefined {
  const events: PendingKeyedRowEvent[] = [];
  const elements = new Map<t.JSXElement, number[]>();
  const attributes = new Set<t.JSXAttribute>();
  let supported = true;
  forEachKeyedRowElement(row, (element, location) => {
    // The keyed-row analysis can stop at a conditional before reaching later fields, and branch
    // fields are interactive now that their events run here, so check every field.
    if (keyedRowFieldReason(element)) supported = false;
    for (const attribute of element.openingElement.attributes) {
      if (!t.isJSXAttribute(attribute)) continue;
      const name = jsxAttributeName(attribute);
      if (!name || !/^on[A-Z]/.test(name)) continue;
      const handler = keyedRowEventHandler(attribute);
      if (typeof handler === "string") {
        supported = false;
        continue;
      }
      elements.set(element, [...(elements.get(element) || []), events.length]);
      attributes.add(attribute);
      events.push({
        id: events.length,
        location,
        name,
        value: stabilizeDeferredEventCurrentTarget(handler, compilerSetters),
      });
    }
  });
  return supported ? { events, elements, attributes } : undefined;
}

function analyzeKeyedRowTree(
  row: t.JSXElement,
  renderCallback: t.ArrowFunctionExpression | t.FunctionExpression,
  safeGlobals: ReadonlySet<string>,
  compilerSetters: ReadonlySet<string>,
  keyedTargetReactiveByValue?: ReadonlyMap<string, StateBinding>,
): {
  bindings?: PendingKeyedRowBinding[];
  events?: PendingKeyedRowEvent[];
  conditionals?: PendingKeyedRowConditional[];
  reason?: string;
} {
  if (
    renderCallback.async ||
    renderCallback.generator ||
    renderCallback.params.length < 1 ||
    renderCallback.params.length > 2 ||
    !t.isIdentifier(renderCallback.params[0]) ||
    (renderCallback.params[1] !== undefined && !t.isIdentifier(renderCallback.params[1]))
  ) {
    return {
      reason: "compiled keyed rows require item and optional index identifiers",
    };
  }

  const bindings: PendingKeyedRowBinding[] = [];
  const events: PendingKeyedRowEvent[] = [];
  const conditionals: PendingKeyedRowConditional[] = [];
  const validateBindingExpression = (expression: t.Expression) =>
    validateDerivedExpression(
      expression,
      safeGlobals,
      keyedTargetReactiveByValue
        ? (call) =>
            isPotentialKeyedMembershipCall(call, keyedTargetReactiveByValue) ||
            isPotentialKeyedMapLookupCall(call, keyedTargetReactiveByValue)
        : undefined,
    );
  const visit = (element: t.JSXElement, path: number[]): string | undefined => {
    const tag = element.openingElement.name;
    if (!t.isJSXIdentifier(tag) || !/^[a-z]/.test(tag.name)) {
      return "compiled keyed rows support host elements only";
    }
    if (isForeignContent(element)) return "compiled keyed rows do not support SVG yet";
    if (tag.name.includes("-")) return "custom elements require React ownership";
    if (tag.name === "script") return "script elements require React ownership";
    if (tag.name === "title" || tag.name === "meta") {
      return "document metadata requires React ownership";
    }
    const fieldReason = keyedRowFieldReason(element);
    if (fieldReason) return fieldReason;

    for (const attribute of element.openingElement.attributes) {
      if (t.isJSXSpreadAttribute(attribute)) {
        return "compiled keyed rows do not support JSX attribute spreads";
      }
      const name = jsxAttributeName(attribute);
      if (!name) return "compiled keyed rows do not support namespaced JSX attributes";
      if (name === "is") return "customized built-in elements require React ownership";
      if (
        name === "ref" ||
        name === "dangerouslySetInnerHTML" ||
        reactOwnedAttribute(name, attribute)
      ) {
        return `compiled keyed row ${name} requires React ownership`;
      }
      if (name === "key") continue;
      if (/^on[A-Z]/.test(name)) {
        const handler = keyedRowEventHandler(attribute);
        if (typeof handler === "string") return handler;
        events.push({
          id: events.length,
          path: [...path],
          location: path.join("."),
          name,
          value: stabilizeDeferredEventCurrentTarget(handler, compilerSetters),
        });
        continue;
      }
      if (
        !t.isJSXExpressionContainer(attribute.value) ||
        t.isJSXEmptyExpression(attribute.value.expression)
      ) {
        continue;
      }

      const expression = attribute.value.expression;
      if (name === "style") {
        if (!t.isObjectExpression(expression)) {
          return "compiled keyed row styles must use one inline object literal";
        }
        for (const property of expression.properties) {
          if (
            !t.isObjectProperty(property) ||
            property.computed ||
            !t.isExpression(property.value)
          ) {
            return "compiled keyed row styles do not support spreads, methods, or computed properties";
          }
          const propertyName = t.isIdentifier(property.key)
            ? property.key.name
            : t.isStringLiteral(property.key)
              ? property.key.value
              : undefined;
          if (!propertyName || (propertyName.includes("-") && !propertyName.startsWith("--"))) {
            return "compiled keyed row style names must use camelCase or a CSS custom property";
          }
          const unsupported = validateBindingExpression(property.value);
          if (unsupported) {
            return `compiled keyed row style ${propertyName} cannot use ${unsupported}`;
          }
          bindings.push({
            kind: "style",
            path: [...path],
            name: propertyName,
            value: cloneExpression(property.value),
          });
        }
        continue;
      }

      if (name === "children") return "compiled keyed row children props are not supported yet";
      const unsupported = validateBindingExpression(expression);
      if (unsupported) return `compiled keyed row ${name} cannot use ${unsupported}`;
      bindings.push({
        kind: "attribute",
        path: [...path],
        name,
        value: cloneExpression(expression),
      });
    }

    const meaningfulChildren = meaningfulJsxChildren(element);
    const conditionalChild = meaningfulChildren.find(
      (child): child is t.JSXExpressionContainer =>
        t.isJSXExpressionContainer(child) &&
        !t.isJSXEmptyExpression(child.expression) &&
        conditionalBlockShape(child.expression) !== null,
    );
    if (conditionalChild && !t.isJSXEmptyExpression(conditionalChild.expression)) {
      if (meaningfulChildren.length !== 1) {
        return "compiled keyed row conditionals must be the only child of a host container";
      }
      const shape = conditionalBlockShape(conditionalChild.expression);
      if (!shape) return "compiled keyed row conditional shape is not supported";
      const testUnsupported = validateDerivedExpression(shape.test, safeGlobals);
      if (testUnsupported) {
        return `compiled keyed row conditional test cannot use ${testUnsupported}`;
      }
      const truthyAnalysis = shape.truthy
        ? analyzeHostConditionalTree(shape.truthy, safeGlobals)
        : { bindings: [] as PendingKeyedRowBinding[] };
      const falsyAnalysis = shape.falsy
        ? analyzeHostConditionalTree(shape.falsy, safeGlobals)
        : { bindings: [] as PendingKeyedRowBinding[] };
      if (truthyAnalysis.reason || falsyAnalysis.reason) {
        return (
          truthyAnalysis.reason ||
          falsyAnalysis.reason ||
          "compiled keyed row conditional branch is not supported"
        );
      }
      conditionals.push({
        id: conditionals.length,
        path: [...path],
        test: cloneExpression(shape.test),
        logical: shape.logical,
        truthy: shape.truthy ? t.cloneNode(shape.truthy, true) : undefined,
        falsy: shape.falsy ? t.cloneNode(shape.falsy, true) : undefined,
        truthyBindings: truthyAnalysis.bindings || [],
        falsyBindings: falsyAnalysis.bindings || [],
      });
      return undefined;
    }

    const nestedElements = element.children.filter((child): child is t.JSXElement =>
      t.isJSXElement(child),
    );
    if (element.children.some((child) => t.isJSXFragment(child))) {
      return "compiled keyed rows do not support fragments yet";
    }
    const expressions = element.children.filter(
      (child): child is t.JSXExpressionContainer =>
        t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression),
    );
    for (const child of expressions) {
      const unsupported = validateBindingExpression(child.expression as t.Expression);
      if (unsupported) return `compiled keyed row text cannot use ${unsupported}`;
    }
    if (nestedElements.length > 0 && expressions.length > 0) {
      return "compiled keyed rows do not support dynamic text beside nested elements yet";
    }
    if (nestedElements.length === 0 && expressions.length > 0) {
      const parts: t.Expression[] = [];
      for (const child of element.children) {
        if (t.isJSXText(child)) {
          const text = cleanJsxText(child.value);
          if (text) parts.push(t.stringLiteral(text));
        } else if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
          parts.push(cloneExpression(child.expression));
        }
      }
      bindings.push({
        kind: "text",
        path: [...path],
        // Normalization accepts scalars and arrays; only joined text needs a wrapper.
        value: parts.length === 1 ? parts[0] : t.arrayExpression(parts),
      });
    }

    let elementIndex = 0;
    for (const child of element.children) {
      if (!t.isJSXElement(child)) continue;
      const reason = visit(child, [...path, elementIndex]);
      if (reason) return reason;
      elementIndex += 1;
    }
    return undefined;
  };

  const reason = visit(row, []);
  return reason ? { reason } : { bindings, events, conditionals };
}

interface KeyedRowChildShape extends KeyedRowsShape {
  source: t.Expression | t.JSXElement;
}

function analyzeKeyedRowChild(
  child: t.JSXElement["children"][number],
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  acceptUnsupportedRow = false,
  allowMembershipTargets = false,
): KeyedRowChildShape | undefined {
  let collection: t.Expression;
  let keyCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  let renderCallback: t.ArrowFunctionExpression | t.FunctionExpression;
  let row: t.JSXElement;
  let dependencies: number[];
  let syntax: "map" | "list";
  let source: t.Expression | t.JSXElement;

  if (
    t.isJSXExpressionContainer(child) &&
    !t.isJSXEmptyExpression(child.expression) &&
    isMapCall(child.expression)
  ) {
    const result = analyzeMapList(child.expression, statesByValue, safeGlobals);
    if (result.reason) return undefined;
    const callback = child.expression.arguments[0];
    if (!t.isArrowFunctionExpression(callback) && !t.isFunctionExpression(callback))
      return undefined;
    const returned = returnedExpression(callback);
    if (!returned || !t.isJSXElement(returned)) return undefined;
    const key = jsxKeyExpression(returned);
    if (!key) return undefined;
    collection = (child.expression.callee as t.MemberExpression).object as t.Expression;
    keyCallback = t.arrowFunctionExpression(
      callback.params.map((parameter) => t.cloneNode(parameter, true)) as t.Identifier[],
      cloneExpression(key),
    );
    renderCallback = callback;
    row = returned;
    dependencies = result.dependencies || [];
    syntax = "map";
    source = child.expression;
  } else if (t.isJSXElement(child) && isPublicListElement(child, listNames)) {
    const result = analyzePublicList(child, statesByValue, safeGlobals);
    if (result.reason) return undefined;
    const each = listAttributeExpression(child, "each");
    const by = listAttributeExpression(child, "by");
    const renderChild = meaningfulJsxChildren(child)[0];
    if (
      !each ||
      (!t.isArrowFunctionExpression(by) && !t.isFunctionExpression(by)) ||
      !t.isJSXExpressionContainer(renderChild) ||
      t.isJSXEmptyExpression(renderChild.expression) ||
      (!t.isArrowFunctionExpression(renderChild.expression) &&
        !t.isFunctionExpression(renderChild.expression))
    ) {
      return undefined;
    }
    const returned = returnedExpression(renderChild.expression);
    if (!returned || !t.isJSXElement(returned)) return undefined;
    collection = each;
    keyCallback = by;
    renderCallback = renderChild.expression;
    row = returned;
    dependencies = result.dependencies || [];
    syntax = "list";
    source = child;
  } else {
    return undefined;
  }

  const rowAnalysis = analyzeKeyedRowTree(
    row,
    renderCallback,
    safeGlobals,
    new Set([...statesByValue.values()].map((state) => state.setterName)),
    allowMembershipTargets ? statesByValue : undefined,
  );
  if (rowAnalysis.reason && !acceptUnsupportedRow) return undefined;
  const keyExpression = returnedExpression(keyCallback);
  const structureDependencies = new Set(collectStateDependencies(collection, statesByValue));
  if (keyExpression) {
    for (const dependency of collectStateDependencies(keyExpression, statesByValue)) {
      structureDependencies.add(dependency);
    }
  }
  return {
    source,
    collection,
    collectionDependency: t.isIdentifier(collection)
      ? statesByValue.get(collection.name)?.index
      : undefined,
    structureDependencies: [...structureDependencies].sort((left, right) => left - right),
    keyCallback,
    renderCallback,
    row,
    dependencies,
    bindings: (rowAnalysis.bindings || []).map((binding) => ({
      ...binding,
      dependencies: collectStateDependencies(binding.value, statesByValue),
    })),
    events: rowAnalysis.events || [],
    conditionals: rowAnalysis.conditionals || [],
    rowReason: rowAnalysis.reason,
    syntax,
  };
}

function analyzeKeyedRowsContainer(
  container: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
): KeyedRowsShape | undefined {
  if (
    container.openingElement.attributes.some(
      (attribute) =>
        t.isJSXSpreadAttribute(attribute) ||
        (t.isJSXAttribute(attribute) &&
          t.isJSXIdentifier(attribute.name) &&
          (attribute.name.name === "ref" || attribute.name.name === "dangerouslySetInnerHTML")),
    )
  ) {
    return undefined;
  }
  for (const attribute of container.openingElement.attributes) {
    if (
      t.isJSXAttribute(attribute) &&
      t.isJSXIdentifier(attribute.name) &&
      t.isJSXExpressionContainer(attribute.value) &&
      !t.isJSXEmptyExpression(attribute.value.expression) &&
      !/^on[A-Z]/.test(attribute.name.name) &&
      collectStateDependencies(attribute.value.expression, statesByValue).length > 0
    ) {
      return undefined;
    }
  }

  const children = meaningfulJsxChildren(container);
  if (children.length !== 1) return undefined;
  const shape = analyzeKeyedRowChild(
    children[0],
    statesByValue,
    safeGlobals,
    listNames,
    true,
    true,
  );
  if (!shape || shape.rowReason) return shape;
  const needsMembershipProof = (binding: PendingKeyedRowBinding) =>
    containsPotentialKeyedMembershipCall(binding.value, statesByValue);
  const needsMapLookupProof = (binding: PendingKeyedRowBinding) =>
    containsPotentialKeyedMapLookupCall(binding.value, statesByValue);
  if (
    shape.conditionals.length > 0 ||
    (shape.events.length > 0 &&
      !canDelegateKeyedRowEvents({
        conditionals: shape.conditionals,
        events: shape.events,
        source: container,
      }))
  ) {
    return shape.bindings.some(
      (binding) => needsMembershipProof(binding) || needsMapLookupProof(binding),
    )
      ? {
          ...shape,
          rowReason:
            "keyed collection targets require compiler-owned rows without React-owned branches or events",
        }
      : shape;
  }
  const structureDependencies = new Set(shape.structureDependencies);
  const bindings = shape.bindings.map((binding) => ({
    ...binding,
    identityTarget: keyedIdentityTarget(
      binding,
      shape.keyCallback,
      shape.renderCallback,
      statesByValue,
      structureDependencies,
    ),
    membershipTarget: keyedMembershipTarget(
      binding,
      shape.keyCallback,
      shape.renderCallback,
      statesByValue,
      structureDependencies,
    ),
    mapLookupTarget: keyedMapLookupTarget(
      binding,
      shape.keyCallback,
      shape.renderCallback,
      statesByValue,
      structureDependencies,
    ),
  }));
  if (
    bindings.some(
      (binding, index) => needsMembershipProof(shape.bindings[index]) && !binding.membershipTarget,
    )
  ) {
    return {
      ...shape,
      rowReason: "keyed membership targets must call one local Set state with the exact row key",
    };
  }
  if (
    bindings.some(
      (binding, index) => needsMapLookupProof(shape.bindings[index]) && !binding.mapLookupTarget,
    )
  ) {
    return {
      ...shape,
      rowReason: "keyed Map lookup targets must call one local Map state with the exact row key",
    };
  }
  return {
    ...shape,
    bindings,
  };
}

function analyzeKeyedRangesContainer(
  container: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  allowSingleRange = false,
  delegateWithoutReact = false,
):
  | {
      ranges: KeyedRangePlan[];
      trailing: number;
      dependencies: number[];
      staticBindings: PendingStaticRangeBinding[];
    }
  | undefined {
  if (
    container.openingElement.attributes.some(
      (attribute) =>
        t.isJSXSpreadAttribute(attribute) ||
        (t.isJSXAttribute(attribute) &&
          t.isJSXIdentifier(attribute.name) &&
          (attribute.name.name === "ref" || attribute.name.name === "dangerouslySetInnerHTML")),
    )
  ) {
    return undefined;
  }

  const children = meaningfulJsxChildren(container);
  if (children.length < (allowSingleRange ? 1 : 2)) return undefined;
  const ranges: KeyedRangePlan[] = [];
  const dependencies = new Set<number>();
  const staticBindings: PendingStaticRangeBinding[] = [];
  let staticBefore = 0;
  for (const child of children) {
    const range = analyzeKeyedRowChild(child, statesByValue, safeGlobals, listNames);
    if (range) {
      if (range.conditionals.length > 0) return undefined;
      // Row events run through the ranges container, as for keyed rows, so they must be ones
      // React dispatches without the row's own fiber, or (onChange) ones a root without React
      // DOM dispatches; React DOM then renders those rows itself.
      if (
        range.events.length > 0 &&
        !canDelegateKeyedRowEvents(
          { events: range.events, conditionals: [], source: container },
          delegateWithoutReact,
        )
      ) {
        return undefined;
      }
      ranges.push({
        before: staticBefore,
        source: range.source,
        collection: range.collection,
        keyCallback: range.keyCallback,
        renderCallback: range.renderCallback,
        row: range.row,
        bindings: range.bindings,
        ...(range.events.length > 0 ? { events: range.events } : {}),
        syntax: range.syntax,
      });
      for (const dependency of range.dependencies) dependencies.add(dependency);
      staticBefore = 0;
      continue;
    }
    if (!t.isJSXElement(child) || !isHostElement(child)) return undefined;
    const analysis = analyzeHostConditionalTree(child, safeGlobals, true, statesByValue);
    if (analysis.reason) return undefined;
    for (const binding of analysis.bindings || []) {
      staticBindings.push({
        ...binding,
        segment: ranges.length,
        sibling: staticBefore,
      });
      for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
        dependencies.add(dependency);
      }
    }
    staticBefore += 1;
  }
  if (ranges.length === 0) return undefined;
  return {
    ranges,
    trailing: staticBefore,
    dependencies: [...dependencies].sort((left, right) => left - right),
    staticBindings,
  };
}

function analyzeHostConditionalTree(
  branch: t.JSXElement,
  safeGlobals: ReadonlySet<string>,
  allowStaticEvents = false,
  statefulOnly?: ReadonlyMap<string, StateBinding>,
): { bindings?: PendingKeyedRowBinding[]; reason?: string } {
  const bindings: PendingKeyedRowBinding[] = [];
  const needsStaticBinding = (expression: t.Expression): boolean =>
    !statefulOnly || collectStateDependencies(expression, statefulOnly).length > 0;
  const visit = (element: t.JSXElement, path: number[]): string | undefined => {
    const tag = element.openingElement.name;
    if (!t.isJSXIdentifier(tag) || !/^[a-z]/.test(tag.name)) {
      return "compiler-owned conditionals support host elements only";
    }
    if (isForeignContent(element)) return "compiler-owned conditionals do not support SVG yet";
    if (tag.name.includes("-")) return "custom elements require React ownership";
    if (tag.name === "script") return "script elements require React ownership";
    if (tag.name === "title" || tag.name === "meta") {
      return "document metadata requires React ownership";
    }

    for (const attribute of element.openingElement.attributes) {
      if (t.isJSXSpreadAttribute(attribute)) {
        if (statefulOnly && !needsStaticBinding(attribute.argument)) continue;
        return "compiler-owned conditionals do not support JSX attribute spreads";
      }
      const name = jsxAttributeName(attribute);
      if (!name) return "compiler-owned conditionals do not support namespaced JSX attributes";
      if (name === "is") return "customized built-in elements require React ownership";
      if (reactOwnedAttribute(name, attribute)) {
        return `compiler-owned conditional ${name} requires React ownership`;
      }
      if (name === "ref" || name === "dangerouslySetInnerHTML" || name === "key") {
        if (
          statefulOnly &&
          (!t.isJSXExpressionContainer(attribute.value) ||
            t.isJSXEmptyExpression(attribute.value.expression) ||
            !needsStaticBinding(attribute.value.expression))
        ) {
          continue;
        }
        return `compiler-owned conditional ${name} requires React ownership`;
      }
      if (/^on[A-Z]/.test(name)) {
        if (allowStaticEvents) continue;
        return "compiler-owned conditional events require React ownership";
      }
      if (
        !t.isJSXExpressionContainer(attribute.value) ||
        t.isJSXEmptyExpression(attribute.value.expression)
      ) {
        continue;
      }

      const expression = attribute.value.expression;
      if (!needsStaticBinding(expression)) continue;
      if (name === "style") {
        if (!t.isObjectExpression(expression)) {
          return "compiler-owned conditional styles must use one inline object literal";
        }
        for (const property of expression.properties) {
          if (
            !t.isObjectProperty(property) ||
            property.computed ||
            !t.isExpression(property.value)
          ) {
            return "compiler-owned conditional styles do not support spreads, methods, or computed properties";
          }
          const propertyName = t.isIdentifier(property.key)
            ? property.key.name
            : t.isStringLiteral(property.key)
              ? property.key.value
              : undefined;
          if (!propertyName || (propertyName.includes("-") && !propertyName.startsWith("--"))) {
            return "compiler-owned conditional style names must use camelCase or a CSS custom property";
          }
          if (!needsStaticBinding(property.value)) continue;
          const unsupported = validateDerivedExpression(property.value, safeGlobals);
          if (unsupported) {
            return `compiler-owned conditional style ${propertyName} cannot use ${unsupported}`;
          }
          bindings.push({
            kind: "style",
            path: [...path],
            name: propertyName,
            value: cloneExpression(property.value),
          });
        }
        continue;
      }

      if (name === "children") {
        return "compiler-owned conditional children props are not supported yet";
      }
      const unsupported = validateDerivedExpression(expression, safeGlobals);
      if (unsupported) return `compiler-owned conditional ${name} cannot use ${unsupported}`;
      bindings.push({
        kind: "attribute",
        path: [...path],
        name,
        value: cloneExpression(expression),
      });
    }

    const nestedElements = element.children.filter((child): child is t.JSXElement =>
      t.isJSXElement(child),
    );
    if (element.children.some((child) => t.isJSXFragment(child))) {
      return "compiler-owned conditionals do not support fragments yet";
    }
    const expressions = element.children.filter(
      (child): child is t.JSXExpressionContainer =>
        t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression),
    );
    const boundExpressions = statefulOnly
      ? expressions.filter((child) => needsStaticBinding(child.expression as t.Expression))
      : expressions;
    if (boundExpressions.length > 0) {
      for (const child of expressions) {
        const unsupported = validateDerivedExpression(
          child.expression as t.Expression,
          safeGlobals,
        );
        if (unsupported) return `compiler-owned conditional text cannot use ${unsupported}`;
      }
    }
    if (nestedElements.length > 0 && boundExpressions.length > 0) {
      return "compiler-owned conditionals do not support dynamic text beside nested elements yet";
    }
    if (nestedElements.length === 0 && boundExpressions.length > 0) {
      const parts: t.Expression[] = [];
      for (const child of element.children) {
        if (t.isJSXText(child)) {
          const text = cleanJsxText(child.value);
          if (text) parts.push(t.stringLiteral(text));
        } else if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
          parts.push(cloneExpression(child.expression));
        }
      }
      bindings.push({
        kind: "text",
        path: [...path],
        value: t.arrayExpression(parts),
      });
    }

    let elementIndex = 0;
    for (const child of element.children) {
      if (!t.isJSXElement(child)) continue;
      const reason = visit(child, [...path, elementIndex]);
      if (reason) return reason;
      elementIndex += 1;
    }
    return undefined;
  };

  const reason = visit(branch, []);
  return reason ? { reason } : { bindings };
}

interface RecursiveHostTreeAnalysis {
  bindings: PendingKeyedRowBinding[];
  plans: HostDescriptorBlockPlan[];
  blocks: Map<t.JSXElement, HostDescriptorBlockPlan>;
  reason?: string;
}

function analyzeRecursiveHostTree(
  branch: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  parent: number,
  allocateId: () => number,
  /** Event attributes on static row elements that the enclosing keyed rows block delegates. */
  delegatedEvents: ReadonlySet<t.JSXAttribute> = new Set(),
): RecursiveHostTreeAnalysis {
  const bindings: PendingKeyedRowBinding[] = [];
  const plans: HostDescriptorBlockPlan[] = [];
  const blocks = new Map<t.JSXElement, HostDescriptorBlockPlan>();

  const visit = (element: t.JSXElement, path: number[], owner: number): string | undefined => {
    const tag = element.openingElement.name;
    if (!t.isJSXIdentifier(tag) || !/^[a-z]/.test(tag.name)) {
      return "recursive compiler-owned blocks support host elements only";
    }
    if (isForeignContent(element)) {
      return "recursive compiler-owned blocks do not support SVG yet";
    }
    if (tag.name.includes("-")) return "custom elements require React ownership";
    if (tag.name === "script") return "script elements require React ownership";
    if (tag.name === "title" || tag.name === "meta") {
      return "document metadata requires React ownership";
    }

    for (const attribute of element.openingElement.attributes) {
      if (t.isJSXSpreadAttribute(attribute)) {
        return "recursive compiler-owned blocks do not support JSX attribute spreads";
      }
      const name = jsxAttributeName(attribute);
      if (!name) return "recursive compiler-owned blocks do not support namespaced attributes";
      if (name === "is") return "customized built-in elements require React ownership";
      if (reactOwnedAttribute(name, attribute)) {
        return `recursive compiler-owned block ${name} requires React ownership`;
      }
      if (name === "ref" || name === "dangerouslySetInnerHTML" || name === "key") {
        return `recursive compiler-owned block ${name} requires React ownership`;
      }
      if (/^on[A-Z]/.test(name)) {
        if (delegatedEvents.has(attribute as t.JSXAttribute)) continue;
        return "recursive compiler-owned block events require React ownership";
      }
      if (
        !t.isJSXExpressionContainer(attribute.value) ||
        t.isJSXEmptyExpression(attribute.value.expression)
      ) {
        continue;
      }

      const expression = attribute.value.expression;
      if (name === "style") {
        if (!t.isObjectExpression(expression)) {
          return "recursive compiler-owned styles must use one inline object literal";
        }
        for (const property of expression.properties) {
          if (
            !t.isObjectProperty(property) ||
            property.computed ||
            !t.isExpression(property.value)
          ) {
            return "recursive compiler-owned styles do not support spreads, methods, or computed properties";
          }
          const propertyName = t.isIdentifier(property.key)
            ? property.key.name
            : t.isStringLiteral(property.key)
              ? property.key.value
              : undefined;
          if (!propertyName || (propertyName.includes("-") && !propertyName.startsWith("--"))) {
            return "recursive compiler-owned style names must use camelCase or a CSS custom property";
          }
          const unsupported = validateDerivedExpression(property.value, safeGlobals);
          if (unsupported) {
            return `recursive compiler-owned style ${propertyName} cannot use ${unsupported}`;
          }
          bindings.push({
            kind: "style",
            path: [...path],
            name: propertyName,
            value: cloneExpression(property.value),
          });
        }
        continue;
      }

      if (name === "children") {
        return "recursive compiler-owned children props are not supported yet";
      }
      const unsupported = validateDerivedExpression(expression, safeGlobals);
      if (unsupported) return `recursive compiler-owned ${name} cannot use ${unsupported}`;
      bindings.push({
        kind: "attribute",
        path: [...path],
        name,
        value: cloneExpression(expression),
      });
    }

    const children = meaningfulJsxChildren(element);
    const hasConditionalRange = children.some(
      (child) =>
        t.isJSXExpressionContainer(child) &&
        !t.isJSXEmptyExpression(child.expression) &&
        conditionalBlockShape(child.expression) !== null,
    );
    const hasKeyedRange = children.some(
      (child) =>
        analyzeKeyedRowChild(child, statesByValue, safeGlobals, listNames, true) !== undefined,
    );
    if (hasConditionalRange && hasKeyedRange) {
      const id = allocateId();
      const mixed = analyzeMixedRangesContainer(
        element,
        statesByValue,
        safeGlobals,
        listNames,
        id,
        allocateId,
        delegatedEvents,
      );
      if (mixed) {
        plans.push(...mixed.nestedPlans);
        for (const [nestedElement, plan] of mixed.descriptorBlocks) {
          blocks.set(nestedElement, plan);
        }
        const plan: NestedHostMixedRangesPlan = {
          kind: "nested-host-mixed-ranges",
          id,
          parent: owner,
          dependencies: mixed.dependencies,
          source: element,
          ranges: mixed.ranges,
          trailing: mixed.trailing,
          staticBindings: mixed.staticBindings,
        };
        plans.push(plan);
        blocks.set(element, plan);
        return undefined;
      }
    }

    const conditionalChildren = new Map<
      t.Expression,
      NonNullable<ReturnType<typeof conditionalBlockShape>>
    >();
    let conditionalContainer = children.length > 0;
    for (const child of children) {
      if (t.isJSXElement(child) && isHostElement(child)) continue;
      if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
        const shape = conditionalBlockShape(child.expression);
        if (shape && !validateDerivedExpression(shape.test, safeGlobals)) {
          conditionalChildren.set(child.expression, shape);
          continue;
        }
      }
      conditionalContainer = false;
      break;
    }

    if (conditionalContainer && conditionalChildren.size > 0) {
      const id = allocateId();
      const ranges: ConditionalRangePlan[] = [];
      const staticBindings: PendingStaticRangeBinding[] = [];
      const dependencies = new Set<number>();
      let staticBefore = 0;
      for (const child of children) {
        if (t.isJSXElement(child)) {
          const nested = analyzeRecursiveHostTree(
            child,
            statesByValue,
            safeGlobals,
            listNames,
            owner,
            allocateId,
            delegatedEvents,
          );
          if (nested.reason) return nested.reason;
          plans.push(...nested.plans);
          for (const [nestedElement, plan] of nested.blocks) blocks.set(nestedElement, plan);
          for (const binding of nested.bindings) {
            staticBindings.push({
              ...binding,
              segment: ranges.length,
              sibling: staticBefore,
            });
            for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
              dependencies.add(dependency);
            }
          }
          staticBefore += 1;
          continue;
        }

        if (!t.isJSXExpressionContainer(child) || t.isJSXEmptyExpression(child.expression)) {
          return "recursive conditional ranges contain an unsupported child";
        }
        const expression = child.expression;
        const shape = conditionalChildren.get(expression)!;
        const truthy = shape.truthy
          ? analyzeRecursiveHostTree(
              shape.truthy,
              statesByValue,
              safeGlobals,
              listNames,
              id,
              allocateId,
              delegatedEvents,
            )
          : {
              bindings: [],
              plans: [],
              blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
            };
        const falsy = shape.falsy
          ? analyzeRecursiveHostTree(
              shape.falsy,
              statesByValue,
              safeGlobals,
              listNames,
              id,
              allocateId,
              delegatedEvents,
            )
          : {
              bindings: [],
              plans: [],
              blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
            };
        if (truthy.reason) return truthy.reason;
        if (falsy.reason) return falsy.reason;
        plans.push(...truthy.plans, ...falsy.plans);
        for (const [nestedElement, plan] of truthy.blocks) blocks.set(nestedElement, plan);
        for (const [nestedElement, plan] of falsy.blocks) blocks.set(nestedElement, plan);

        for (const dependency of collectStateDependencies(shape.test, statesByValue)) {
          dependencies.add(dependency);
        }
        for (const binding of [...truthy.bindings, ...falsy.bindings]) {
          for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
            dependencies.add(dependency);
          }
        }
        ranges.push({
          before: staticBefore,
          source: expression,
          test: cloneExpression(shape.test),
          logical: shape.logical,
          truthy: shape.truthy,
          falsy: shape.falsy,
          truthyBindings: truthy.bindings,
          falsyBindings: falsy.bindings,
        });
        staticBefore = 0;
      }
      const plan: NestedHostConditionalRangesPlan = {
        kind: "nested-host-conditional-ranges",
        id,
        parent: owner,
        dependencies: [...dependencies].sort((left, right) => left - right),
        source: element,
        ranges,
        trailing: staticBefore,
        staticBindings,
      };
      plans.push(plan);
      blocks.set(element, plan);
      return undefined;
    }

    const keyedRows: Array<{ before: number; range: KeyedRowChildShape }> = [];
    let keyedContainer = children.length > 0;
    let staticBefore = 0;
    const staticChildren: Array<{
      element: t.JSXElement;
      segment: number;
      sibling: number;
    }> = [];
    for (const child of children) {
      const range = analyzeKeyedRowChild(child, statesByValue, safeGlobals, listNames, true);
      if (range) {
        keyedRows.push({ before: staticBefore, range });
        staticBefore = 0;
      } else if (t.isJSXElement(child) && isHostElement(child)) {
        staticChildren.push({
          element: child,
          segment: keyedRows.length,
          sibling: staticBefore,
        });
        staticBefore += 1;
      } else {
        keyedContainer = false;
        break;
      }
    }

    if (keyedContainer && keyedRows.length > 0) {
      const id = allocateId();
      const keyedRanges: KeyedRangePlan[] = [];
      const staticBindings: PendingStaticRangeBinding[] = [];
      const keyedDependencies = new Set<number>();
      for (const { before, range } of keyedRows) {
        if (range.events.length > 0) {
          return "recursive compiler-owned keyed rows cannot contain events";
        }
        const row = t.cloneNode(range.row, true);
        row.openingElement.attributes = row.openingElement.attributes.filter(
          (attribute) => !t.isJSXAttribute(attribute) || jsxAttributeName(attribute) !== "key",
        );
        const rowAnalysis = analyzeRecursiveHostTree(
          row,
          statesByValue,
          safeGlobals,
          listNames,
          id,
          allocateId,
        );
        if (rowAnalysis.reason) return rowAnalysis.reason;
        plans.push(...rowAnalysis.plans);
        for (const [nestedElement, nestedPlan] of rowAnalysis.blocks) {
          blocks.set(nestedElement, nestedPlan);
        }
        keyedRanges.push({
          before,
          source: range.source,
          collection: range.collection,
          keyCallback: range.keyCallback,
          renderCallback: range.renderCallback,
          row,
          bindings: rowAnalysis.bindings,
          syntax: range.syntax,
        });
        for (const dependency of range.dependencies) keyedDependencies.add(dependency);
      }
      for (const { element: child, segment, sibling } of staticChildren) {
        const nested = analyzeRecursiveHostTree(
          child,
          statesByValue,
          safeGlobals,
          listNames,
          owner,
          allocateId,
          delegatedEvents,
        );
        if (nested.reason) return nested.reason;
        plans.push(...nested.plans);
        for (const [nestedElement, plan] of nested.blocks) blocks.set(nestedElement, plan);
        for (const binding of nested.bindings) {
          staticBindings.push({ ...binding, segment, sibling });
          for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
            keyedDependencies.add(dependency);
          }
        }
      }
      const plan: NestedHostKeyedRangesPlan = {
        kind: "nested-host-keyed-ranges",
        id,
        parent: owner,
        dependencies: [...keyedDependencies].sort((left, right) => left - right),
        source: element,
        ranges: keyedRanges,
        trailing: staticBefore,
        staticBindings,
      };
      plans.push(plan);
      blocks.set(element, plan);
      return undefined;
    }

    if (element.children.some((child) => t.isJSXFragment(child))) {
      return "recursive compiler-owned blocks do not support fragments yet";
    }
    const nestedElements = element.children.filter((child): child is t.JSXElement =>
      t.isJSXElement(child),
    );
    const expressions = element.children.filter(
      (child): child is t.JSXExpressionContainer =>
        t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression),
    );
    for (const child of expressions) {
      const unsupported = validateDerivedExpression(child.expression as t.Expression, safeGlobals);
      if (unsupported) return `recursive compiler-owned text cannot use ${unsupported}`;
    }
    if (nestedElements.length > 0 && expressions.length > 0) {
      return "recursive compiler-owned blocks do not support dynamic text beside nested elements";
    }
    if (nestedElements.length === 0 && expressions.length > 0) {
      const parts: t.Expression[] = [];
      for (const child of element.children) {
        if (t.isJSXText(child)) {
          const text = cleanJsxText(child.value);
          if (text) parts.push(t.stringLiteral(text));
        } else if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
          parts.push(cloneExpression(child.expression));
        }
      }
      bindings.push({
        kind: "text",
        path: [...path],
        value: t.arrayExpression(parts),
      });
    }

    let elementIndex = 0;
    for (const child of element.children) {
      if (!t.isJSXElement(child)) continue;
      const reason = visit(child, [...path, elementIndex], owner);
      if (reason) return reason;
      elementIndex += 1;
    }
    return undefined;
  };

  const reason = visit(branch, [], parent);
  return { bindings, plans, blocks, reason };
}

function analyzeCompilerOwnedKeyedRowHostBlocks(
  shape: KeyedRowsShape,
  container: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  parent: number,
  allocateId: () => number,
  delegateWithoutReact = false,
):
  | {
      row: t.JSXElement;
      bindings: PendingKeyedRowBinding[];
      descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>;
      nestedPlans: HostDescriptorBlockPlan[];
      events: PendingKeyedRowEvent[];
      eventElements: ReadonlyMap<t.JSXElement, readonly number[]>;
    }
  | undefined {
  const row = t.cloneNode(shape.row, true);
  row.openingElement.attributes = row.openingElement.attributes.filter(
    (attribute) => !t.isJSXAttribute(attribute) || jsxAttributeName(attribute) !== "key",
  );
  const rowEvents = hostBlockKeyedRowEvents(
    row,
    new Set([...statesByValue.values()].map((state) => state.setterName)),
  );
  if (
    !rowEvents ||
    (rowEvents.events.length > 0 &&
      !canDelegateKeyedRowEvents(
        { events: rowEvents.events, conditionals: [], source: container },
        delegateWithoutReact,
      ))
  ) {
    return undefined;
  }
  const analysis = analyzeRecursiveHostTree(
    row,
    statesByValue,
    safeGlobals,
    listNames,
    parent,
    allocateId,
    rowEvents.attributes,
  );
  if (analysis.reason || analysis.plans.length === 0) {
    return undefined;
  }
  return {
    row,
    bindings: analysis.bindings,
    descriptorBlocks: analysis.blocks,
    nestedPlans: analysis.plans,
    events: rowEvents.events,
    eventElements: rowEvents.elements,
  };
}

function analyzeHostConditionalContainer(
  container: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  parent: number,
  allocateId: () => number,
): Omit<HostConditionalPlan, "kind" | "id" | "parent" | "source"> | undefined {
  const containerName = container.openingElement.name;
  if (
    !t.isJSXIdentifier(containerName) ||
    !/^[a-z]/.test(containerName.name) ||
    isForeignContent(container)
  ) {
    return undefined;
  }
  if (
    container.openingElement.attributes.some(
      (attribute) =>
        t.isJSXSpreadAttribute(attribute) ||
        (t.isJSXAttribute(attribute) &&
          t.isJSXIdentifier(attribute.name) &&
          (attribute.name.name === "ref" || attribute.name.name === "dangerouslySetInnerHTML")),
    )
  ) {
    return undefined;
  }
  for (const attribute of container.openingElement.attributes) {
    if (!t.isJSXAttribute(attribute) || !t.isJSXIdentifier(attribute.name)) return undefined;
    if (/^on[A-Z]/.test(attribute.name.name) || attribute.name.name === "key") return undefined;
    // React does not revisit the adopted container on compiler-cell or parent-prop updates.
    // Keep every container property static; dynamic work belongs to the owned branch bindings.
    if (
      t.isJSXExpressionContainer(attribute.value) &&
      !t.isJSXEmptyExpression(attribute.value.expression)
    )
      return undefined;
  }

  const children = meaningfulJsxChildren(container);
  if (
    children.length !== 1 ||
    !t.isJSXExpressionContainer(children[0]) ||
    t.isJSXEmptyExpression(children[0].expression)
  ) {
    return undefined;
  }
  const shape = conditionalBlockShape(children[0].expression);
  if (!shape || validateDerivedExpression(shape.test, safeGlobals)) return undefined;

  const truthyAnalysis = shape.truthy
    ? analyzeRecursiveHostTree(
        shape.truthy,
        statesByValue,
        safeGlobals,
        listNames,
        parent,
        allocateId,
      )
    : {
        bindings: [],
        plans: [],
        blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
      };
  const falsyAnalysis = shape.falsy
    ? analyzeRecursiveHostTree(
        shape.falsy,
        statesByValue,
        safeGlobals,
        listNames,
        parent,
        allocateId,
      )
    : {
        bindings: [],
        plans: [],
        blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
      };
  if (truthyAnalysis.reason || falsyAnalysis.reason) return undefined;

  const dependencies = new Set(collectStateDependencies(shape.test, statesByValue));
  for (const binding of [...(truthyAnalysis.bindings || []), ...(falsyAnalysis.bindings || [])]) {
    for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
      dependencies.add(dependency);
    }
  }
  return {
    dependencies: [...dependencies].sort((left, right) => left - right),
    test: cloneExpression(shape.test),
    logical: shape.logical,
    truthy: shape.truthy,
    falsy: shape.falsy,
    truthyBindings: truthyAnalysis.bindings || [],
    falsyBindings: falsyAnalysis.bindings || [],
    descriptorBlocks: new Map([...truthyAnalysis.blocks, ...falsyAnalysis.blocks]),
    nestedPlans: [...truthyAnalysis.plans, ...falsyAnalysis.plans],
  };
}

function analyzeConditionalRangesContainer(
  container: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  allowSingleRange: boolean,
  listNames: ReadonlySet<string>,
  parent: number,
  allocateId: () => number,
):
  | {
      ranges: ConditionalRangePlan[];
      trailing: number;
      dependencies: number[];
      staticBindings: PendingStaticRangeBinding[];
      descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>;
      nestedPlans: HostDescriptorBlockPlan[];
    }
  | undefined {
  const containerName = container.openingElement.name;
  if (
    !t.isJSXIdentifier(containerName) ||
    !/^[a-z]/.test(containerName.name) ||
    isForeignContent(container) ||
    container.openingElement.attributes.some(
      (attribute) =>
        t.isJSXSpreadAttribute(attribute) ||
        (t.isJSXAttribute(attribute) &&
          t.isJSXIdentifier(attribute.name) &&
          (attribute.name.name === "ref" || attribute.name.name === "dangerouslySetInnerHTML")),
    )
  ) {
    return undefined;
  }

  const children = meaningfulJsxChildren(container);
  if (children.length < (allowSingleRange ? 1 : 2)) return undefined;
  const ranges: ConditionalRangePlan[] = [];
  const dependencies = new Set<number>();
  const descriptorBlocks = new Map<t.JSXElement, HostDescriptorBlockPlan>();
  const nestedPlans: HostDescriptorBlockPlan[] = [];
  const staticBindings: PendingStaticRangeBinding[] = [];
  let staticBefore = 0;

  for (const child of children) {
    if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
      const shape = conditionalBlockShape(child.expression);
      if (shape && !validateDerivedExpression(shape.test, safeGlobals)) {
        const truthyAnalysis = shape.truthy
          ? analyzeRecursiveHostTree(
              shape.truthy,
              statesByValue,
              safeGlobals,
              listNames,
              parent,
              allocateId,
            )
          : {
              bindings: [],
              plans: [],
              blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
            };
        const falsyAnalysis = shape.falsy
          ? analyzeRecursiveHostTree(
              shape.falsy,
              statesByValue,
              safeGlobals,
              listNames,
              parent,
              allocateId,
            )
          : {
              bindings: [],
              plans: [],
              blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
            };
        if (truthyAnalysis.reason || falsyAnalysis.reason) return undefined;
        nestedPlans.push(...truthyAnalysis.plans, ...falsyAnalysis.plans);
        for (const [element, plan] of truthyAnalysis.blocks) descriptorBlocks.set(element, plan);
        for (const [element, plan] of falsyAnalysis.blocks) descriptorBlocks.set(element, plan);

        const rangeDependencies = new Set(collectStateDependencies(shape.test, statesByValue));
        for (const binding of [
          ...(truthyAnalysis.bindings || []),
          ...(falsyAnalysis.bindings || []),
        ]) {
          for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
            rangeDependencies.add(dependency);
          }
        }
        for (const dependency of rangeDependencies) dependencies.add(dependency);
        ranges.push({
          before: staticBefore,
          source: child.expression,
          test: cloneExpression(shape.test),
          logical: shape.logical,
          truthy: shape.truthy,
          falsy: shape.falsy,
          truthyBindings: truthyAnalysis.bindings || [],
          falsyBindings: falsyAnalysis.bindings || [],
        });
        staticBefore = 0;
        continue;
      }
    }

    if (!t.isJSXElement(child) || !isHostElement(child)) return undefined;
    const staticAnalysis = analyzeHostConditionalTree(child, safeGlobals, true, statesByValue);
    if (staticAnalysis.reason) return undefined;
    for (const binding of staticAnalysis.bindings || []) {
      staticBindings.push({
        ...binding,
        segment: ranges.length,
        sibling: staticBefore,
      });
      for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
        dependencies.add(dependency);
      }
    }
    staticBefore += 1;
  }

  if (ranges.length === 0) return undefined;
  return {
    ranges,
    trailing: staticBefore,
    dependencies: [...dependencies].sort((left, right) => left - right),
    staticBindings,
    descriptorBlocks,
    nestedPlans,
  };
}

function analyzeMixedRangesContainer(
  container: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  parent: number,
  allocateId: () => number,
  delegatedEvents: ReadonlySet<t.JSXAttribute> = new Set(),
):
  | {
      ranges: MixedRangePlan[];
      trailing: number;
      dependencies: number[];
      staticBindings: PendingStaticRangeBinding[];
      descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>;
      nestedPlans: HostDescriptorBlockPlan[];
    }
  | undefined {
  const containerName = container.openingElement.name;
  if (
    !t.isJSXIdentifier(containerName) ||
    !/^[a-z]/.test(containerName.name) ||
    isForeignContent(container) ||
    container.openingElement.attributes.some(
      (attribute) =>
        t.isJSXSpreadAttribute(attribute) ||
        (t.isJSXAttribute(attribute) &&
          t.isJSXIdentifier(attribute.name) &&
          (attribute.name.name === "ref" || attribute.name.name === "dangerouslySetInnerHTML")),
    )
  ) {
    return undefined;
  }

  const children = meaningfulJsxChildren(container);
  if (children.length < 2) return undefined;
  const ranges: MixedRangePlan[] = [];
  const dependencies = new Set<number>();
  const descriptorBlocks = new Map<t.JSXElement, HostDescriptorBlockPlan>();
  const nestedPlans: HostDescriptorBlockPlan[] = [];
  const staticBindings: PendingStaticRangeBinding[] = [];
  let conditionalCount = 0;
  let keyedCount = 0;
  let staticBefore = 0;

  const mergeAnalysis = (analysis: RecursiveHostTreeAnalysis): boolean => {
    if (analysis.reason) return false;
    nestedPlans.push(...analysis.plans);
    for (const [element, plan] of analysis.blocks) descriptorBlocks.set(element, plan);
    for (const binding of analysis.bindings) {
      for (const dependency of collectStateDependencies(binding.value, statesByValue)) {
        dependencies.add(dependency);
      }
    }
    return true;
  };

  for (const child of children) {
    if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
      const shape = conditionalBlockShape(child.expression);
      if (shape && !validateDerivedExpression(shape.test, safeGlobals)) {
        const truthyAnalysis = shape.truthy
          ? analyzeRecursiveHostTree(
              shape.truthy,
              statesByValue,
              safeGlobals,
              listNames,
              parent,
              allocateId,
              delegatedEvents,
            )
          : {
              bindings: [],
              plans: [],
              blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
            };
        const falsyAnalysis = shape.falsy
          ? analyzeRecursiveHostTree(
              shape.falsy,
              statesByValue,
              safeGlobals,
              listNames,
              parent,
              allocateId,
              delegatedEvents,
            )
          : {
              bindings: [],
              plans: [],
              blocks: new Map<t.JSXElement, HostDescriptorBlockPlan>(),
            };
        if (!mergeAnalysis(truthyAnalysis) || !mergeAnalysis(falsyAnalysis)) return undefined;
        for (const dependency of collectStateDependencies(shape.test, statesByValue)) {
          dependencies.add(dependency);
        }
        ranges.push({
          rangeKind: "conditional",
          before: staticBefore,
          source: child.expression,
          test: cloneExpression(shape.test),
          logical: shape.logical,
          truthy: shape.truthy,
          falsy: shape.falsy,
          truthyBindings: truthyAnalysis.bindings,
          falsyBindings: falsyAnalysis.bindings,
        });
        conditionalCount += 1;
        staticBefore = 0;
        continue;
      }
    }

    const keyed = analyzeKeyedRowChild(child, statesByValue, safeGlobals, listNames, true);
    if (keyed) {
      if (keyed.events.length > 0) return undefined;
      const row = t.cloneNode(keyed.row, true);
      row.openingElement.attributes = row.openingElement.attributes.filter(
        (attribute) => !t.isJSXAttribute(attribute) || jsxAttributeName(attribute) !== "key",
      );
      const rowAnalysis = analyzeRecursiveHostTree(
        row,
        statesByValue,
        safeGlobals,
        listNames,
        parent,
        allocateId,
      );
      if (!mergeAnalysis(rowAnalysis)) return undefined;
      for (const dependency of keyed.dependencies) dependencies.add(dependency);
      ranges.push({
        rangeKind: "keyed",
        before: staticBefore,
        source: keyed.source,
        collection: keyed.collection,
        keyCallback: keyed.keyCallback,
        renderCallback: keyed.renderCallback,
        row,
        bindings: rowAnalysis.bindings,
        syntax: keyed.syntax,
      });
      keyedCount += 1;
      staticBefore = 0;
      continue;
    }

    if (!t.isJSXElement(child) || !isHostElement(child)) return undefined;
    const staticAnalysis = analyzeRecursiveHostTree(
      child,
      statesByValue,
      safeGlobals,
      listNames,
      parent,
      allocateId,
      delegatedEvents,
    );
    if (staticAnalysis.reason) return undefined;
    for (const binding of staticAnalysis.bindings) {
      staticBindings.push({
        ...binding,
        segment: ranges.length,
        sibling: staticBefore,
      });
    }
    if (!mergeAnalysis(staticAnalysis)) return undefined;
    staticBefore += 1;
  }

  if (conditionalCount === 0 || keyedCount === 0) return undefined;
  return {
    ranges,
    trailing: staticBefore,
    dependencies: [...dependencies].sort((left, right) => left - right),
    staticBindings,
    descriptorBlocks,
    nestedPlans,
  };
}

function keyedListBoundary(
  blockRuntime: t.Identifier,
  plan: KeyedListPlan,
  source: t.Expression,
): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("KeyedList"),
  );
  return t.jsxElement(
    t.jsxOpeningElement(
      name,
      [
        t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
        t.jsxAttribute(
          t.jsxIdentifier("render"),
          t.jsxExpressionContainer(t.arrowFunctionExpression([], cloneExpression(source))),
        ),
      ],
      true,
    ),
    null,
    [],
    true,
  );
}

function hostElementDescriptor(
  element: t.JSXElement,
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan> = new Map(),
  /** Host-block row elements that carry events; the runtime records their ids on mount. */
  eventElements?: ReadonlyMap<t.JSXElement, readonly number[]>,
): t.ObjectExpression {
  const tag = element.openingElement.name as t.JSXIdentifier;
  const attributes: t.ObjectExpression[] = [];
  const styles: t.ObjectExpression[] = [];

  for (const attribute of element.openingElement.attributes) {
    if (!t.isJSXAttribute(attribute)) continue;
    const name = jsxAttributeName(attribute);
    if (!name || name === "key" || name === "ref" || /^on[A-Z]/.test(name)) continue;
    if (name === "style") {
      if (
        t.isJSXExpressionContainer(attribute.value) &&
        t.isObjectExpression(attribute.value.expression)
      ) {
        for (const property of attribute.value.expression.properties) {
          if (!t.isObjectProperty(property) || !t.isExpression(property.value)) continue;
          const propertyName = t.isIdentifier(property.key)
            ? property.key.name
            : (property.key as t.StringLiteral).value;
          styles.push(
            t.objectExpression([
              t.objectProperty(t.identifier("name"), t.stringLiteral(propertyName)),
              t.objectProperty(t.identifier("value"), cloneExpression(property.value)),
            ]),
          );
        }
      }
      continue;
    }

    const value = attribute.value
      ? t.isStringLiteral(attribute.value)
        ? t.stringLiteral(attribute.value.value)
        : t.isJSXExpressionContainer(attribute.value) &&
            !t.isJSXEmptyExpression(attribute.value.expression)
          ? cloneExpression(attribute.value.expression)
          : t.identifier("undefined")
      : t.booleanLiteral(true);
    attributes.push(
      t.objectExpression([
        t.objectProperty(t.identifier("name"), t.stringLiteral(name)),
        t.objectProperty(t.identifier("value"), value),
      ]),
    );
  }

  const block = descriptorBlocks.get(element);
  const conditionalBySource = new Map<t.Node, ConditionalRangePlan>();
  const keyedBySource = new Map<t.Node, KeyedRangePlan>();
  if (block?.kind === "nested-host-conditional-ranges") {
    for (const range of block.ranges) conditionalBySource.set(range.source, range);
  } else if (block?.kind === "nested-host-keyed-ranges") {
    for (const range of block.ranges) keyedBySource.set(range.source, range);
  } else if (block?.kind === "nested-host-mixed-ranges") {
    for (const range of block.ranges) {
      if (range.rangeKind === "conditional") conditionalBySource.set(range.source, range);
      else keyedBySource.set(range.source, range);
    }
  }

  const children: t.Expression[] = [];
  for (const child of element.children) {
    if (t.isJSXText(child)) {
      const text = cleanJsxText(child.value);
      if (text) children.push(t.stringLiteral(text));
    } else if (t.isJSXElement(child)) {
      const keyedRange = keyedBySource.get(child);
      if (keyedRange) {
        if (block?.kind !== "nested-host-keyed-ranges") {
          children.push(keyedRangeDescriptorChildren(keyedRange, descriptorBlocks));
        }
      } else {
        children.push(hostElementDescriptor(child, descriptorBlocks, eventElements));
      }
    } else if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
      const conditionalRange = conditionalBySource.get(child.expression);
      const keyedRange = keyedBySource.get(child.expression);
      if (conditionalRange) {
        children.push(
          conditionalRangeDescriptorChild(conditionalRange, descriptorBlocks, eventElements),
        );
      } else if (keyedRange) {
        if (block?.kind !== "nested-host-keyed-ranges") {
          children.push(keyedRangeDescriptorChildren(keyedRange, descriptorBlocks));
        }
      } else {
        children.push(cloneExpression(child.expression));
      }
    }
  }

  const properties: Array<t.ObjectProperty> = [
    t.objectProperty(t.identifier("kind"), t.stringLiteral("element")),
    t.objectProperty(t.identifier("tag"), t.stringLiteral(tag.name)),
    t.objectProperty(t.identifier("attributes"), t.arrayExpression(attributes)),
    t.objectProperty(t.identifier("styles"), t.arrayExpression(styles)),
    t.objectProperty(t.identifier("children"), t.arrayExpression(children)),
  ];
  const events = eventElements?.get(element);
  if (events) {
    properties.push(
      t.objectProperty(
        t.identifier("events"),
        t.arrayExpression(events.map((id) => t.numericLiteral(id))),
      ),
    );
  }
  if (block) {
    properties.push(
      t.objectProperty(
        t.identifier("block"),
        nestedHostBlockObject(block, descriptorBlocks, eventElements),
      ),
    );
  }
  return t.objectExpression(properties);
}

function conditionalRangeDescriptorChild(
  range: ConditionalRangePlan,
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>,
  eventElements?: ReadonlyMap<t.JSXElement, readonly number[]>,
): t.Expression {
  const truthy = range.truthy
    ? hostElementDescriptor(range.truthy, descriptorBlocks, eventElements)
    : t.nullLiteral();
  if (range.logical) {
    return t.logicalExpression("&&", cloneExpression(range.test), truthy);
  }
  return t.conditionalExpression(
    cloneExpression(range.test),
    truthy,
    range.falsy
      ? hostElementDescriptor(range.falsy, descriptorBlocks, eventElements)
      : t.nullLiteral(),
  );
}

function keyedRangeDescriptorChildren(
  range: KeyedRangePlan,
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>,
): t.Expression {
  const parameters = range.renderCallback.params.map((parameter) =>
    t.cloneNode(parameter, true),
  ) as t.Identifier[];
  const callback = t.arrowFunctionExpression(
    parameters,
    hostElementDescriptor(range.row, descriptorBlocks),
  );
  const collection = cloneExpression(range.collection);
  if (range.syntax === "map") {
    return t.callExpression(t.memberExpression(collection, t.identifier("map")), [callback]);
  }
  return t.callExpression(
    t.memberExpression(
      t.callExpression(t.memberExpression(t.identifier("Array"), t.identifier("from")), [
        t.logicalExpression("||", collection, t.arrayExpression([])),
      ]),
      t.identifier("map"),
    ),
    [callback],
  );
}

function keyedRowBindingObject(
  binding: PendingKeyedRowBinding,
  parameters: readonly t.Identifier[],
): t.ObjectExpression {
  const properties: t.ObjectProperty[] = [
    t.objectProperty(t.identifier("kind"), t.stringLiteral(binding.kind)),
    t.objectProperty(
      t.identifier("path"),
      t.arrayExpression(binding.path.map((part) => t.numericLiteral(part))),
    ),
    t.objectProperty(
      t.identifier("dependencies"),
      t.arrayExpression(
        (binding.dependencies || []).map((dependency) => t.numericLiteral(dependency)),
      ),
    ),
  ];
  if (binding.name) {
    properties.push(t.objectProperty(t.identifier("name"), t.stringLiteral(binding.name)));
  }
  if (binding.identityTarget) {
    properties.push(
      t.objectProperty(
        t.identifier("identityTarget"),
        t.objectExpression([
          t.objectProperty(
            t.identifier("dependency"),
            t.numericLiteral(binding.identityTarget.dependency),
          ),
          t.objectProperty(
            t.identifier("read"),
            t.arrowFunctionExpression([], cloneExpression(binding.identityTarget.value)),
          ),
        ]),
      ),
    );
  }
  if (binding.membershipTarget) {
    properties.push(
      t.objectProperty(
        t.identifier("membershipTarget"),
        t.objectExpression([
          t.objectProperty(
            t.identifier("dependency"),
            t.numericLiteral(binding.membershipTarget.dependency),
          ),
          t.objectProperty(
            t.identifier("read"),
            t.arrowFunctionExpression([], cloneExpression(binding.membershipTarget.value)),
          ),
        ]),
      ),
    );
  }
  if (binding.mapLookupTarget) {
    properties.push(
      t.objectProperty(
        t.identifier("mapLookupTarget"),
        t.objectExpression([
          t.objectProperty(
            t.identifier("dependency"),
            t.numericLiteral(binding.mapLookupTarget.dependency),
          ),
          t.objectProperty(
            t.identifier("read"),
            t.arrowFunctionExpression([], cloneExpression(binding.mapLookupTarget.value)),
          ),
        ]),
      ),
    );
  }
  properties.push(
    t.objectProperty(
      t.identifier("read"),
      t.arrowFunctionExpression(
        parameters.map((parameter) => t.cloneNode(parameter, true)),
        cloneExpression(binding.value),
      ),
    ),
  );
  return t.objectExpression(properties);
}

function staticRangeBindingObject(binding: PendingStaticRangeBinding): t.ObjectExpression {
  const value = keyedRowBindingObject(binding, []);
  value.properties.splice(
    1,
    0,
    t.objectProperty(t.identifier("segment"), t.numericLiteral(binding.segment)),
    t.objectProperty(t.identifier("sibling"), t.numericLiteral(binding.sibling)),
  );
  return value;
}

function uniqueLocalIdentifier(base: string, nodes: readonly t.Node[]): t.Identifier {
  const names = new Set<string>();
  for (const node of nodes) {
    t.traverseFast(node, (child) => {
      if (t.isIdentifier(child)) names.add(child.name);
    });
  }
  let name = base;
  let suffix = 2;
  while (names.has(name)) name = `${base}${suffix++}`;
  return t.identifier(name);
}

function rewriteKeyedRowEventAttributes(
  row: t.JSXElement,
  events: readonly PendingKeyedRowEvent[],
  eventFactory: t.Identifier,
  item: t.Identifier,
  index: t.Expression,
  extraArguments: readonly t.Expression[] = [],
): void {
  const eventByLocation = new Map(
    events.map((event) => [`${event.location}:${event.name}`, event] as const),
  );
  forEachKeyedRowElement(row, (element, location) => {
    for (const attribute of element.openingElement.attributes) {
      if (!t.isJSXAttribute(attribute)) continue;
      const name = jsxAttributeName(attribute);
      if (!name || !/^on[A-Z]/.test(name)) continue;
      const event = eventByLocation.get(`${location}:${name}`);
      if (!event) continue;
      attribute.value = t.jsxExpressionContainer(
        t.callExpression(t.cloneNode(eventFactory), [
          t.cloneNode(item),
          t.cloneNode(index),
          t.numericLiteral(event.id),
          ...extraArguments.map((argument) => t.cloneNode(argument)),
        ]),
      );
    }
  });
}

function rewriteKeyedRowConditionalExpressions(
  row: t.JSXElement,
  conditionals: readonly PendingKeyedRowConditional[],
  conditionalFactory: t.Identifier,
  item: t.Identifier,
  index: t.Expression,
  renderParameters: readonly t.Identifier[],
): void {
  const conditionalByLocation = new Map(
    conditionals.map((conditional) => [conditional.path.join("."), conditional] as const),
  );
  const visit = (element: t.JSXElement, path: number[]): void => {
    const conditional = conditionalByLocation.get(path.join("."));
    if (conditional) {
      element.children = element.children.map((child) => {
        if (
          !t.isJSXExpressionContainer(child) ||
          t.isJSXEmptyExpression(child.expression) ||
          !conditionalBlockShape(child.expression)
        ) {
          return child;
        }
        return t.jsxExpressionContainer(
          t.callExpression(t.cloneNode(conditionalFactory), [
            t.cloneNode(item),
            t.cloneNode(index),
            t.numericLiteral(conditional.id),
            t.arrowFunctionExpression(
              renderParameters.map((parameter) => t.cloneNode(parameter, true)),
              cloneExpression(child.expression),
            ),
          ]),
        );
      });
      return;
    }

    let elementIndex = 0;
    for (const child of element.children) {
      if (!t.isJSXElement(child)) continue;
      visit(child, [...path, elementIndex]);
      elementIndex += 1;
    }
  };
  visit(row, []);
}

function keyedRowsRenderSource(
  plan: KeyedRowsPlan,
  eventFactory: t.Identifier,
  conditionalFactory: t.Identifier,
): t.JSXElement {
  const source = t.cloneNode(plan.source, true);
  const child = meaningfulJsxChildren(source)[0];
  let callback: t.ArrowFunctionExpression | t.FunctionExpression | undefined;
  if (
    plan.syntax === "map" &&
    t.isJSXExpressionContainer(child) &&
    !t.isJSXEmptyExpression(child.expression) &&
    isMapCall(child.expression)
  ) {
    const candidate = child.expression.arguments[0];
    if (t.isArrowFunctionExpression(candidate) || t.isFunctionExpression(candidate)) {
      callback = candidate;
    }
  } else if (plan.syntax === "list" && t.isJSXElement(child)) {
    const renderChild = meaningfulJsxChildren(child)[0];
    if (
      t.isJSXExpressionContainer(renderChild) &&
      !t.isJSXEmptyExpression(renderChild.expression) &&
      (t.isArrowFunctionExpression(renderChild.expression) ||
        t.isFunctionExpression(renderChild.expression))
    ) {
      callback = renderChild.expression;
    }
  }
  const row = callback && returnedExpression(callback);
  const item = callback?.params[0];
  const index = callback?.params[1];
  if (!callback || !t.isJSXElement(row) || !t.isIdentifier(item)) return source;
  const runtimeIndex = t.isIdentifier(index) ? index : t.numericLiteral(0);
  if (plan.events.length > 0) {
    rewriteKeyedRowEventAttributes(row, plan.events, eventFactory, item, runtimeIndex);
  }
  if (plan.conditionals.length > 0) {
    rewriteKeyedRowConditionalExpressions(
      row,
      plan.conditionals,
      conditionalFactory,
      item,
      runtimeIndex,
      callback.params as t.Identifier[],
    );
  }
  return source;
}

function keyedRowEventObject(
  event: PendingKeyedRowEvent,
  renderParameters: readonly t.Identifier[],
): t.ObjectExpression {
  const nodes = [event.value, ...renderParameters];
  const index = renderParameters[1]
    ? t.cloneNode(renderParameters[1], true)
    : uniqueLocalIdentifier("_farmRowIndex", nodes);
  const syntheticEvent = uniqueLocalIdentifier("_farmEvent", [...nodes, index]);
  const parameters = [t.cloneNode(renderParameters[0], true), index, syntheticEvent];
  return t.objectExpression([
    t.objectProperty(t.identifier("name"), t.stringLiteral(event.name)),
    ...(event.path
      ? [
          t.objectProperty(
            t.identifier("path"),
            t.arrayExpression(event.path.map((part) => t.numericLiteral(part))),
          ),
        ]
      : []),
    t.objectProperty(
      t.identifier("invoke"),
      t.arrowFunctionExpression(
        parameters,
        t.callExpression(t.parenthesizedExpression(t.cloneNode(event.value, true)), [
          t.cloneNode(syntheticEvent),
        ]),
      ),
    ),
  ]);
}

function keyedRowConditionalBranchObject(
  bindings: readonly PendingKeyedRowBinding[],
  parameters: readonly t.Identifier[],
): t.ObjectExpression {
  return t.objectExpression([
    t.objectProperty(
      t.identifier("bindings"),
      t.arrayExpression(bindings.map((binding) => keyedRowBindingObject(binding, parameters))),
    ),
  ]);
}

function keyedRowConditionalObject(
  conditional: PendingKeyedRowConditional,
  parameters: readonly t.Identifier[],
): t.ObjectExpression {
  const properties: t.ObjectProperty[] = [
    t.objectProperty(t.identifier("id"), t.numericLiteral(conditional.id)),
    t.objectProperty(
      t.identifier("path"),
      t.arrayExpression(conditional.path.map((part) => t.numericLiteral(part))),
    ),
    t.objectProperty(
      t.identifier("test"),
      t.arrowFunctionExpression(
        parameters.map((parameter) => t.cloneNode(parameter, true)),
        cloneExpression(conditional.test),
      ),
    ),
    t.objectProperty(t.identifier("logical"), t.booleanLiteral(conditional.logical)),
  ];
  if (conditional.truthy) {
    properties.push(
      t.objectProperty(
        t.identifier("truthy"),
        keyedRowConditionalBranchObject(conditional.truthyBindings, parameters),
      ),
    );
  }
  if (conditional.falsy) {
    properties.push(
      t.objectProperty(
        t.identifier("falsy"),
        keyedRowConditionalBranchObject(conditional.falsyBindings, parameters),
      ),
    );
  }
  return t.objectExpression(properties);
}

// Form controls keep their live state in properties that cloneNode does not
// copy, and custom elements would see a clone's attributes before construction.
const UNCLONEABLE_KEYED_ROW_TAGS = new Set(["input", "option", "select", "textarea"]);

function canCloneKeyedRows(plan: KeyedRowsPlan): boolean {
  // analyzeKeyedRowTree turns every expression in the row into a binding, so
  // the rest of the row is the same literal markup for every item.
  if (plan.descriptorBlocks?.size || plan.conditionals.length > 0) return false;
  if (plan.bindings.some((binding) => binding.kind === "style")) return false;
  const cloneable = (element: t.JSXElement): boolean => {
    const tag = element.openingElement.name;
    if (
      !t.isJSXIdentifier(tag) ||
      tag.name.includes("-") ||
      UNCLONEABLE_KEYED_ROW_TAGS.has(tag.name)
    ) {
      return false;
    }
    return element.children.every((child) => !t.isJSXElement(child) || cloneable(child));
  };
  return cloneable(plan.row);
}

function keyedRowBindingTargets(plan: KeyedRowsPlan): t.ArrowFunctionExpression | undefined {
  if (!canCloneKeyedRows(plan)) return undefined;
  const root = t.identifier("row");
  const targets = new Map<string, t.Identifier>([["", root]]);
  const statements: t.Statement[] = [];
  let independentReads = 0;
  for (const binding of plan.bindings) {
    const path: number[] = [];
    for (const index of binding.path) {
      independentReads += index + 1;
      for (let sibling = 0; sibling <= index; sibling += 1) {
        const key = [...path, sibling].join(".");
        if (targets.has(key)) continue;
        // Keep wide/deep rows on the compact generic walker.
        if (statements.length === 32) return undefined;
        const parent = targets.get(
          sibling === 0 ? path.join(".") : [...path, sibling - 1].join("."),
        )!;
        const target = t.identifier(`target${statements.length}`);
        statements.push(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              target,
              t.optionalMemberExpression(
                parent,
                t.identifier(sibling === 0 ? "firstElementChild" : "nextElementSibling"),
                false,
                true,
              ),
            ),
          ]),
        );
        targets.set(key, target);
      }
      path.push(index);
    }
  }
  if (statements.length >= independentReads) return undefined;
  return t.arrowFunctionExpression(
    [root],
    t.blockStatement([
      ...statements,
      t.returnStatement(
        t.arrayExpression(
          plan.bindings.map((binding) =>
            t.logicalExpression("??", targets.get(binding.path.join("."))!, t.nullLiteral()),
          ),
        ),
      ),
    ]),
  );
}

function keyedRowsBoundary(
  blockRuntime: t.Identifier,
  plan: KeyedRowsPlan,
  keyedMapUpdateHints: boolean,
  keyedArrayFilterHintedStateIndices: ReadonlySet<number>,
  keyedArrayPrependHintedStateIndices: ReadonlySet<number>,
  keyedArrayPositionHintedStateIndices: ReadonlySet<number>,
  keyedArrayReorderHintedStateIndices: ReadonlySet<number>,
): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("KeyedRows"),
  );
  const parameters = plan.renderCallback.params.map((parameter) =>
    t.cloneNode(parameter, true),
  ) as t.Identifier[];
  const eventFactory = uniqueLocalIdentifier("_farmRowEvent", [
    plan.source,
    ...plan.events.map((event) => event.value),
  ]);
  const conditionalFactory = uniqueLocalIdentifier("_farmRowConditional", [
    plan.source,
    ...plan.conditionals.map((conditional) => conditional.test),
  ]);
  const delegatedEvents = canDelegateKeyedRowEvents(plan);
  const delegatedWithoutReact = !delegatedEvents && canDelegateKeyedRowEvents(plan, true);
  const bindingTargets = keyedRowBindingTargets(plan);
  const renderSource = keyedRowsRenderSource(plan, eventFactory, conditionalFactory);
  const renderFactoryParameters =
    plan.conditionals.length > 0
      ? [t.cloneNode(eventFactory), t.cloneNode(conditionalFactory)]
      : plan.events.length > 0
        ? [t.cloneNode(eventFactory)]
        : [];
  return t.jsxElement(
    t.jsxOpeningElement(
      name,
      [
        t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
        t.jsxAttribute(
          t.jsxIdentifier("render"),
          t.jsxExpressionContainer(
            t.arrowFunctionExpression(renderFactoryParameters, renderSource),
          ),
        ),
        t.jsxAttribute(
          t.jsxIdentifier("items"),
          t.jsxExpressionContainer(t.arrowFunctionExpression([], cloneExpression(plan.collection))),
        ),
        ...(keyedMapUpdateHints
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("dependencies"),
                t.jsxExpressionContainer(
                  t.arrayExpression(
                    plan.dependencies.map((dependency) => t.numericLiteral(dependency)),
                  ),
                ),
              ),
            ]
          : []),
        t.jsxAttribute(
          t.jsxIdentifier("structureDependencies"),
          t.jsxExpressionContainer(
            t.arrayExpression(
              plan.structureDependencies.map((dependency) => t.numericLiteral(dependency)),
            ),
          ),
        ),
        ...(!keyedMapUpdateHints || plan.collectionDependency === undefined
          ? []
          : [
              t.jsxAttribute(
                t.jsxIdentifier("collectionDependency"),
                t.jsxExpressionContainer(t.numericLiteral(plan.collectionDependency)),
              ),
            ]),
        ...(plan.collectionDependency !== undefined &&
        keyedArrayFilterHintedStateIndices.has(plan.collectionDependency)
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("filterIndexIndependent"),
                t.jsxExpressionContainer(t.booleanLiteral(true)),
              ),
            ]
          : []),
        ...(plan.collectionDependency !== undefined &&
        keyedArrayPrependHintedStateIndices.has(plan.collectionDependency)
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("prependIndexIndependent"),
                t.jsxExpressionContainer(t.booleanLiteral(true)),
              ),
            ]
          : []),
        ...(plan.collectionDependency !== undefined &&
        keyedArrayPositionHintedStateIndices.has(plan.collectionDependency)
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("positionIndexIndependent"),
                t.jsxExpressionContainer(t.booleanLiteral(true)),
              ),
            ]
          : []),
        ...(plan.collectionDependency !== undefined &&
        keyedArrayReorderHintedStateIndices.has(plan.collectionDependency)
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("reorderIndexIndependent"),
                t.jsxExpressionContainer(t.booleanLiteral(true)),
              ),
            ]
          : []),
        t.jsxAttribute(
          t.jsxIdentifier("rowKey"),
          t.jsxExpressionContainer(t.cloneNode(plan.keyCallback, true)),
        ),
        t.jsxAttribute(
          t.jsxIdentifier("create"),
          t.jsxExpressionContainer(
            t.arrowFunctionExpression(
              parameters.map((parameter) => t.cloneNode(parameter, true)),
              hostElementDescriptor(plan.row, plan.descriptorBlocks, plan.eventElements),
            ),
          ),
        ),
        t.jsxAttribute(
          t.jsxIdentifier("bindings"),
          t.jsxExpressionContainer(
            t.arrayExpression(
              plan.bindings.map((binding) => keyedRowBindingObject(binding, parameters)),
            ),
          ),
        ),
        ...(plan.events.length > 0
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("events"),
                t.jsxExpressionContainer(
                  t.arrayExpression(
                    plan.events.map((event) => keyedRowEventObject(event, parameters)),
                  ),
                ),
              ),
              ...(delegatedEvents || delegatedWithoutReact
                ? [
                    t.jsxAttribute(
                      t.jsxIdentifier(
                        delegatedEvents ? "delegateEvents" : "delegateEventsWithoutReact",
                      ),
                      t.jsxExpressionContainer(t.booleanLiteral(true)),
                    ),
                  ]
                : []),
            ]
          : []),
        ...(plan.conditionals.length > 0
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("conditionals"),
                t.jsxExpressionContainer(
                  t.arrayExpression(
                    plan.conditionals.map((conditional) =>
                      keyedRowConditionalObject(conditional, parameters),
                    ),
                  ),
                ),
              ),
            ]
          : []),
        ...(plan.descriptorBlocks?.size
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("hostBlocks"),
                t.jsxExpressionContainer(t.booleanLiteral(true)),
              ),
            ]
          : []),
        ...(bindingTargets
          ? [t.jsxAttribute(t.jsxIdentifier("targets"), t.jsxExpressionContainer(bindingTargets))]
          : []),
        ...(canCloneKeyedRows(plan)
          ? [
              t.jsxAttribute(
                t.jsxIdentifier("cloneRows"),
                t.jsxExpressionContainer(t.booleanLiteral(true)),
              ),
            ]
          : []),
      ],
      true,
    ),
    null,
    [],
    true,
  );
}

function keyedRangeObject(
  range: KeyedRangePlan,
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan> = new Map(),
): t.ObjectExpression {
  const parameters = range.renderCallback.params.map((parameter) =>
    t.cloneNode(parameter, true),
  ) as t.Identifier[];
  return t.objectExpression([
    t.objectProperty(t.identifier("before"), t.numericLiteral(range.before)),
    t.objectProperty(
      t.identifier("items"),
      t.arrowFunctionExpression([], cloneExpression(range.collection)),
    ),
    t.objectProperty(t.identifier("rowKey"), t.cloneNode(range.keyCallback, true)),
    t.objectProperty(
      t.identifier("create"),
      t.arrowFunctionExpression(
        parameters.map((parameter) => t.cloneNode(parameter, true)),
        hostElementDescriptor(range.row, descriptorBlocks),
      ),
    ),
    t.objectProperty(
      t.identifier("bindings"),
      t.arrayExpression(
        range.bindings.map((binding) => keyedRowBindingObject(binding, parameters)),
      ),
    ),
    ...(range.events?.length
      ? [
          t.objectProperty(
            t.identifier("events"),
            t.arrayExpression(range.events.map((event) => keyedRowEventObject(event, parameters))),
          ),
        ]
      : []),
  ]);
}

/**
 * Replaces each range's row event handlers in the rendered source with
 * `eventFactory(item, index, eventId, rangeIndex)`, which yields the handler only while React
 * owns the rows. Ranges are the container's non-host children, in order.
 */
function rewriteKeyedRangeEvents(
  source: t.JSXElement,
  plan: KeyedRangesPlan,
  eventFactory: t.Identifier,
): void {
  let rangeIndex = 0;
  for (const child of meaningfulJsxChildren(source)) {
    if (t.isJSXElement(child) && isHostElement(child)) continue;
    const range = plan.ranges[rangeIndex];
    const currentRange = rangeIndex;
    rangeIndex += 1;
    if (!range?.events?.length) continue;
    let callback: t.ArrowFunctionExpression | t.FunctionExpression | undefined;
    if (
      t.isJSXExpressionContainer(child) &&
      !t.isJSXEmptyExpression(child.expression) &&
      isMapCall(child.expression)
    ) {
      const candidate = child.expression.arguments[0];
      if (t.isArrowFunctionExpression(candidate) || t.isFunctionExpression(candidate)) {
        callback = candidate;
      }
    } else if (t.isJSXElement(child)) {
      const renderChild = meaningfulJsxChildren(child)[0];
      if (
        t.isJSXExpressionContainer(renderChild) &&
        (t.isArrowFunctionExpression(renderChild.expression) ||
          t.isFunctionExpression(renderChild.expression))
      ) {
        callback = renderChild.expression;
      }
    }
    const row = callback && returnedExpression(callback);
    const item = callback?.params[0];
    const index = callback?.params[1];
    if (!t.isJSXElement(row) || !t.isIdentifier(item)) {
      throw new Error("keyed range events must belong to an inline row callback");
    }
    rewriteKeyedRowEventAttributes(
      row,
      range.events,
      eventFactory,
      item,
      t.isIdentifier(index) ? index : t.numericLiteral(0),
      [t.numericLiteral(currentRange)],
    );
  }
}

function keyedRangesBoundary(blockRuntime: t.Identifier, plan: KeyedRangesPlan): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("KeyedRanges"),
  );
  const source = t.cloneNode(plan.source, true);
  const hasEvents = plan.ranges.some((range) => range.events?.length);
  // onChange rows are delegated only on a root without React DOM; React DOM renders them.
  const delegatedEvents = plan.ranges.every(
    (range) =>
      !range.events?.length ||
      canDelegateKeyedRowEvents({ events: range.events, conditionals: [], source: plan.source }),
  );
  const eventFactory = uniqueLocalIdentifier("_farmRowEvent", [
    plan.source,
    ...plan.ranges.flatMap((range) => (range.events || []).map((event) => event.value)),
  ]);
  if (hasEvents) rewriteKeyedRangeEvents(source, plan, eventFactory);
  let rootRef: t.Expression | undefined;
  source.openingElement.attributes = source.openingElement.attributes.filter((attribute) => {
    if (
      !t.isJSXAttribute(attribute) ||
      jsxAttributeName(attribute) !== "ref" ||
      !t.isJSXExpressionContainer(attribute.value) ||
      t.isJSXEmptyExpression(attribute.value.expression)
    ) {
      return true;
    }
    rootRef = cloneExpression(attribute.value.expression);
    return false;
  });
  return t.jsxElement(
    t.jsxOpeningElement(
      name,
      [
        t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
        t.jsxAttribute(
          t.jsxIdentifier("render"),
          t.jsxExpressionContainer(
            t.arrowFunctionExpression(hasEvents ? [t.cloneNode(eventFactory)] : [], source),
          ),
        ),
        ...(hasEvents
          ? [
              t.jsxAttribute(
                t.jsxIdentifier(delegatedEvents ? "delegateEvents" : "delegateEventsWithoutReact"),
                t.jsxExpressionContainer(t.booleanLiteral(true)),
              ),
            ]
          : []),
        ...(rootRef
          ? [t.jsxAttribute(t.jsxIdentifier("rootRef"), t.jsxExpressionContainer(rootRef))]
          : []),
        t.jsxAttribute(
          t.jsxIdentifier("ranges"),
          t.jsxExpressionContainer(
            t.arrayExpression(plan.ranges.map((range) => keyedRangeObject(range))),
          ),
        ),
        t.jsxAttribute(
          t.jsxIdentifier("trailing"),
          t.jsxExpressionContainer(t.numericLiteral(plan.trailing)),
        ),
        t.jsxAttribute(
          t.jsxIdentifier("bindings"),
          t.jsxExpressionContainer(
            t.arrayExpression(plan.staticBindings.map(staticRangeBindingObject)),
          ),
        ),
      ],
      true,
    ),
    null,
    [],
    true,
  );
}

function hostConditionalBranchObject(
  branch: t.JSXElement,
  bindings: readonly PendingKeyedRowBinding[],
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan> = new Map(),
  eventElements?: ReadonlyMap<t.JSXElement, readonly number[]>,
): t.ObjectExpression {
  return t.objectExpression([
    t.objectProperty(
      t.identifier("create"),
      t.arrowFunctionExpression([], hostElementDescriptor(branch, descriptorBlocks, eventElements)),
    ),
    t.objectProperty(
      t.identifier("bindings"),
      t.arrayExpression(bindings.map((binding) => keyedRowBindingObject(binding, []))),
    ),
  ]);
}

function hostConditionalBoundary(
  blockRuntime: t.Identifier,
  plan: HostConditionalPlan,
): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("HostConditional"),
  );
  const attributes: t.JSXAttribute[] = [
    t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
    t.jsxAttribute(
      t.jsxIdentifier("render"),
      t.jsxExpressionContainer(t.arrowFunctionExpression([], t.cloneNode(plan.source, true))),
    ),
    t.jsxAttribute(
      t.jsxIdentifier("test"),
      t.jsxExpressionContainer(t.arrowFunctionExpression([], cloneExpression(plan.test))),
    ),
  ];
  if (plan.logical) attributes.push(t.jsxAttribute(t.jsxIdentifier("logical")));
  if (plan.truthy) {
    attributes.push(
      t.jsxAttribute(
        t.jsxIdentifier("truthy"),
        t.jsxExpressionContainer(
          hostConditionalBranchObject(plan.truthy, plan.truthyBindings, plan.descriptorBlocks),
        ),
      ),
    );
  }
  if (plan.falsy) {
    attributes.push(
      t.jsxAttribute(
        t.jsxIdentifier("falsy"),
        t.jsxExpressionContainer(
          hostConditionalBranchObject(plan.falsy, plan.falsyBindings, plan.descriptorBlocks),
        ),
      ),
    );
  }
  return t.jsxElement(t.jsxOpeningElement(name, attributes, true), null, [], true);
}

function conditionalRangeObject(
  range: ConditionalRangePlan,
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan> = new Map(),
  eventElements?: ReadonlyMap<t.JSXElement, readonly number[]>,
): t.ObjectExpression {
  const properties: t.ObjectProperty[] = [
    t.objectProperty(t.identifier("before"), t.numericLiteral(range.before)),
    t.objectProperty(
      t.identifier("test"),
      t.arrowFunctionExpression([], cloneExpression(range.test)),
    ),
  ];
  if (range.logical) {
    properties.push(t.objectProperty(t.identifier("logical"), t.booleanLiteral(true)));
  }
  if (range.truthy) {
    properties.push(
      t.objectProperty(
        t.identifier("truthy"),
        hostConditionalBranchObject(
          range.truthy,
          range.truthyBindings,
          descriptorBlocks,
          eventElements,
        ),
      ),
    );
  }
  if (range.falsy) {
    properties.push(
      t.objectProperty(
        t.identifier("falsy"),
        hostConditionalBranchObject(
          range.falsy,
          range.falsyBindings,
          descriptorBlocks,
          eventElements,
        ),
      ),
    );
  }
  return t.objectExpression(properties);
}

function nestedHostBlockObject(
  plan: HostDescriptorBlockPlan,
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>,
  eventElements?: ReadonlyMap<t.JSXElement, readonly number[]>,
): t.ObjectExpression {
  const kind =
    plan.kind === "nested-host-conditional-ranges"
      ? "conditional-ranges"
      : plan.kind === "nested-host-keyed-ranges"
        ? "keyed-ranges"
        : "mixed-ranges";
  return t.objectExpression([
    t.objectProperty(t.identifier("kind"), t.stringLiteral(kind)),
    t.objectProperty(t.identifier("id"), t.numericLiteral(plan.id)),
    t.objectProperty(
      t.identifier("ranges"),
      t.arrayExpression(
        plan.kind === "nested-host-conditional-ranges"
          ? plan.ranges.map((range) =>
              conditionalRangeObject(range, descriptorBlocks, eventElements),
            )
          : plan.kind === "nested-host-keyed-ranges"
            ? plan.ranges.map((range) => keyedRangeObject(range, descriptorBlocks))
            : plan.ranges.map((range) => mixedRangeObject(range, descriptorBlocks, eventElements)),
      ),
    ),
    t.objectProperty(t.identifier("trailing"), t.numericLiteral(plan.trailing)),
    t.objectProperty(
      t.identifier("bindings"),
      t.arrayExpression(plan.staticBindings.map(staticRangeBindingObject)),
    ),
    ...(plan.kind === "nested-host-keyed-ranges"
      ? [t.objectProperty(t.identifier("staticChildrenOnly"), t.booleanLiteral(true))]
      : []),
  ]);
}

function mixedRangeObject(
  range: MixedRangePlan,
  descriptorBlocks: ReadonlyMap<t.JSXElement, HostDescriptorBlockPlan>,
  eventElements?: ReadonlyMap<t.JSXElement, readonly number[]>,
): t.ObjectExpression {
  const value =
    range.rangeKind === "conditional"
      ? conditionalRangeObject(range, descriptorBlocks, eventElements)
      : keyedRangeObject(range, descriptorBlocks);
  value.properties.unshift(
    t.objectProperty(t.identifier("kind"), t.stringLiteral(range.rangeKind)),
  );
  return value;
}

function mixedRangesBoundary(blockRuntime: t.Identifier, plan: MixedRangesPlan): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("MixedRanges"),
  );
  const source = t.cloneNode(plan.source, true);
  const rootRefIndex = source.openingElement.attributes.findIndex(
    (attribute) => t.isJSXAttribute(attribute) && jsxAttributeName(attribute) === "ref",
  );
  const rootRef =
    rootRefIndex >= 0
      ? (source.openingElement.attributes.splice(rootRefIndex, 1)[0] as t.JSXAttribute)
      : undefined;
  const nestedPlan: NestedHostMixedRangesPlan = {
    kind: "nested-host-mixed-ranges",
    id: plan.id,
    parent: plan.parent,
    dependencies: plan.dependencies,
    source: plan.source,
    ranges: plan.ranges,
    trailing: plan.trailing,
    staticBindings: plan.staticBindings,
  };
  const descriptorBlocks = new Map(plan.descriptorBlocks);
  descriptorBlocks.set(plan.source, nestedPlan);
  const attributes: t.JSXAttribute[] = [
    t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
    t.jsxAttribute(
      t.jsxIdentifier("render"),
      t.jsxExpressionContainer(t.arrowFunctionExpression([], source)),
    ),
    t.jsxAttribute(
      t.jsxIdentifier("create"),
      t.jsxExpressionContainer(
        t.arrowFunctionExpression([], hostElementDescriptor(plan.source, descriptorBlocks)),
      ),
    ),
  ];
  if (rootRef?.value) {
    attributes.push(t.jsxAttribute(t.jsxIdentifier("rootRef"), t.cloneNode(rootRef.value, true)));
  }
  return t.jsxElement(t.jsxOpeningElement(name, attributes, true), null, [], true);
}

function conditionalRangesBoundary(
  blockRuntime: t.Identifier,
  plan: ConditionalRangesPlan,
): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("ConditionalRanges"),
  );
  const source = t.cloneNode(plan.source, true);
  const rootRefIndex = source.openingElement.attributes.findIndex(
    (attribute) =>
      t.isJSXAttribute(attribute) &&
      t.isJSXIdentifier(attribute.name) &&
      attribute.name.name === "ref",
  );
  const rootRef =
    rootRefIndex >= 0
      ? (source.openingElement.attributes.splice(rootRefIndex, 1)[0] as t.JSXAttribute)
      : undefined;
  const attributes: t.JSXAttribute[] = [
    t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
    t.jsxAttribute(
      t.jsxIdentifier("render"),
      t.jsxExpressionContainer(t.arrowFunctionExpression([], source)),
    ),
    t.jsxAttribute(
      t.jsxIdentifier("ranges"),
      t.jsxExpressionContainer(
        t.arrayExpression(
          plan.ranges.map((range) => conditionalRangeObject(range, plan.descriptorBlocks)),
        ),
      ),
    ),
    t.jsxAttribute(
      t.jsxIdentifier("trailing"),
      t.jsxExpressionContainer(t.numericLiteral(plan.trailing)),
    ),
    t.jsxAttribute(
      t.jsxIdentifier("bindings"),
      t.jsxExpressionContainer(
        t.arrayExpression(plan.staticBindings.map(staticRangeBindingObject)),
      ),
    ),
  ];
  if (rootRef?.value) {
    attributes.push(t.jsxAttribute(t.jsxIdentifier("rootRef"), t.cloneNode(rootRef.value, true)));
  }
  return t.jsxElement(t.jsxOpeningElement(name, attributes, true), null, [], true);
}

function analyzeComponentIslandElement(
  element: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  allowedComponentNames: ReadonlySet<string>,
): { dependencies?: number[]; reason?: string } {
  const name = element.openingElement.name;
  if (!t.isJSXIdentifier(name) || !isComponentName(name.name)) {
    return {
      reason: "component islands require a direct component identifier",
    };
  }
  if (!allowedComponentNames.has(name.name)) {
    return {
      reason: `component island ${name.name} must reference a stable module-level component`,
    };
  }
  if (meaningfulJsxChildren(element).length > 0) {
    return {
      reason: `component island ${name.name} does not support children yet`,
    };
  }

  const dependencies = new Set<number>();
  for (const attribute of element.openingElement.attributes) {
    if (t.isJSXSpreadAttribute(attribute)) {
      return {
        reason: `component island ${name.name} does not support JSX attribute spreads`,
      };
    }
    const attributeName = jsxAttributeName(attribute);
    if (!attributeName) {
      return {
        reason: `component island ${name.name} does not support namespaced JSX attributes`,
      };
    }
    if (attributeName === "ref" || attributeName === "key" || attributeName === "children") {
      return {
        reason: `component island ${name.name} does not support ${attributeName} yet`,
      };
    }
    if (
      !t.isJSXExpressionContainer(attribute.value) ||
      t.isJSXEmptyExpression(attribute.value.expression)
    ) {
      continue;
    }

    const expression = attribute.value.expression;
    const isEventFunction =
      /^on[A-Z]/.test(attributeName) &&
      (t.isArrowFunctionExpression(expression) || t.isFunctionExpression(expression));
    if (!isEventFunction) {
      const unsupported = validateDerivedExpression(expression, safeGlobals);
      if (unsupported) {
        return {
          reason: `component island ${name.name} prop ${attributeName} cannot use ${unsupported}`,
        };
      }
    }
    collectStateDependencies(expression, statesByValue).forEach((dependency) =>
      dependencies.add(dependency),
    );
  }

  return {
    dependencies: [...dependencies].sort((left, right) => left - right),
  };
}

function componentIslandBoundary(
  blockRuntime: t.Identifier,
  plan: ComponentIslandPlan,
  source: t.JSXElement,
): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("Component"),
  );
  return t.jsxElement(
    t.jsxOpeningElement(
      name,
      [
        t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
        t.jsxAttribute(
          t.jsxIdentifier("render"),
          t.jsxExpressionContainer(t.arrowFunctionExpression([], t.cloneNode(source, true))),
        ),
      ],
      true,
    ),
    null,
    [],
    true,
  );
}

interface ComposableBlockAnalysis {
  plans?: ComposableBlockPlan[];
  componentElements?: Set<t.JSXElement>;
  conditionalExpressions?: Set<t.Expression>;
  ownedElements?: Set<t.JSXElement>;
  keyedExpressions?: Set<t.Expression>;
  reason?: string;
}

function analyzeComposableBlocks(
  root: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  allowedComponentNames: ReadonlySet<string>,
  delegateWithoutReact: boolean,
): ComposableBlockAnalysis {
  const plans: ComposableBlockPlan[] = [];
  const componentElements = new Set<t.JSXElement>();
  const conditionalExpressions = new Set<t.Expression>();
  const ownedElements = new Set<t.JSXElement>();
  const keyedExpressions = new Set<t.Expression>();
  let nextId = 0;

  const mergeDependencies = (target: Set<number>, dependencies: Iterable<number>) => {
    for (const dependency of dependencies) target.add(dependency);
  };

  const visitHost = (
    element: t.JSXElement,
    parent: number | undefined,
    insideConditional: boolean,
  ): { dependencies: Set<number>; reason?: string } => {
    const dependencies = new Set<number>();
    if (!isHostElement(element)) {
      return {
        dependencies,
        reason: insideConditional
          ? "conditional blocks currently support host elements only"
          : "compiled trees currently support host elements only",
      };
    }

    if (insideConditional) {
      for (const attribute of element.openingElement.attributes) {
        if (t.isJSXSpreadAttribute(attribute)) {
          return {
            dependencies,
            reason: "conditional blocks do not support JSX attribute spreads",
          };
        }
        const name = jsxAttributeName(attribute);
        if (!name) {
          return {
            dependencies,
            reason: "conditional blocks do not support namespaced JSX attributes",
          };
        }
        if (name === "ref" || name === "dangerouslySetInnerHTML") {
          return {
            dependencies,
            reason: `conditional block ${name} requires React ownership`,
          };
        }
        if (
          !t.isJSXExpressionContainer(attribute.value) ||
          t.isJSXEmptyExpression(attribute.value.expression) ||
          /^on[A-Z]/.test(name)
        ) {
          continue;
        }

        const expression = attribute.value.expression;
        if (name === "style") {
          if (!t.isObjectExpression(expression)) {
            return {
              dependencies,
              reason: "conditional block styles must use one inline object literal",
            };
          }
          for (const property of expression.properties) {
            if (!t.isObjectProperty(property) || property.computed) {
              return {
                dependencies,
                reason:
                  "conditional block styles do not support spreads, methods, or computed properties",
              };
            }
            if (!t.isExpression(property.value)) {
              return {
                dependencies,
                reason: "conditional block style properties must use expression values",
              };
            }
            const unsupported = validateDerivedExpression(property.value, safeGlobals);
            if (unsupported) {
              return {
                dependencies,
                reason: `conditional block style cannot use ${unsupported}`,
              };
            }
            mergeDependencies(
              dependencies,
              collectStateDependencies(property.value, statesByValue),
            );
          }
          continue;
        }

        const unsupported = validateDerivedExpression(expression, safeGlobals);
        if (unsupported) {
          return {
            dependencies,
            reason: `conditional block attribute ${name} cannot use ${unsupported}`,
          };
        }
        mergeDependencies(dependencies, collectStateDependencies(expression, statesByValue));
      }
    }

    for (const child of element.children) {
      if (t.isJSXFragment(child)) {
        if (insideConditional) {
          return {
            dependencies,
            reason: "conditional blocks do not support fragments yet",
          };
        }
        continue;
      }

      if (t.isJSXElement(child)) {
        if (isHostElement(child)) {
          const mixedRangeStart = nextId;
          const mixedRangeId = nextId++;
          const mixedRanges = insideConditional
            ? undefined
            : analyzeMixedRangesContainer(
                child,
                statesByValue,
                safeGlobals,
                listNames,
                mixedRangeId,
                () => nextId++,
              );
          if (mixedRanges) {
            plans.push({
              kind: "mixed-ranges",
              id: mixedRangeId,
              parent,
              dependencies: mixedRanges.dependencies,
              source: child,
              ranges: mixedRanges.ranges,
              trailing: mixedRanges.trailing,
              staticBindings: mixedRanges.staticBindings,
              descriptorBlocks: mixedRanges.descriptorBlocks,
            });
            plans.push(...mixedRanges.nestedPlans);
            for (const range of mixedRanges.ranges) {
              if (range.rangeKind === "conditional") {
                conditionalExpressions.add(range.source);
              } else if (t.isJSXElement(range.source)) {
                ownedElements.add(range.source);
              } else {
                keyedExpressions.add(range.source);
              }
            }
            continue;
          }
          nextId = mixedRangeStart;
          const keyedRanges = insideConditional
            ? undefined
            : analyzeKeyedRangesContainer(
                child,
                statesByValue,
                safeGlobals,
                listNames,
                false,
                delegateWithoutReact,
              );
          if (keyedRanges) {
            plans.push({
              kind: "keyed-ranges",
              id: nextId++,
              parent,
              dependencies: keyedRanges.dependencies,
              source: child,
              ranges: keyedRanges.ranges,
              trailing: keyedRanges.trailing,
              staticBindings: keyedRanges.staticBindings,
            });
            for (const range of keyedRanges.ranges) {
              if (t.isJSXElement(range.source)) ownedElements.add(range.source);
              else keyedExpressions.add(range.source);
            }
            continue;
          }
          const conditionalRangeStart = nextId;
          const conditionalRangeId = nextId++;
          const conditionalRanges = insideConditional
            ? undefined
            : analyzeConditionalRangesContainer(
                child,
                statesByValue,
                safeGlobals,
                false,
                listNames,
                conditionalRangeId,
                () => nextId++,
              );
          if (conditionalRanges) {
            plans.push({
              kind: "conditional-ranges",
              id: conditionalRangeId,
              parent,
              dependencies: conditionalRanges.dependencies,
              source: child,
              ranges: conditionalRanges.ranges,
              trailing: conditionalRanges.trailing,
              staticBindings: conditionalRanges.staticBindings,
              descriptorBlocks: conditionalRanges.descriptorBlocks,
            });
            plans.push(...(conditionalRanges.nestedPlans || []));
            for (const range of conditionalRanges.ranges) {
              conditionalExpressions.add(range.source);
            }
            continue;
          }
          nextId = conditionalRangeStart;
          const hostConditionalStart = nextId;
          const hostConditionalId = nextId++;
          const hostConditional = analyzeHostConditionalContainer(
            child,
            statesByValue,
            safeGlobals,
            listNames,
            hostConditionalId,
            () => nextId++,
          );
          if (hostConditional) {
            plans.push({
              kind: "host-conditional",
              id: hostConditionalId,
              parent,
              source: child,
              ...hostConditional,
            });
            plans.push(...(hostConditional.nestedPlans || []));
            ownedElements.add(child);
            continue;
          }
          nextId = hostConditionalStart;
          const keyedRowsStart = nextId;
          const keyedRowsId = nextId++;
          const keyedRows = analyzeKeyedRowsContainer(child, statesByValue, safeGlobals, listNames);
          if (keyedRows) {
            const nestedStart = nextId;
            const hostBlocks = analyzeCompilerOwnedKeyedRowHostBlocks(
              keyedRows,
              child,
              statesByValue,
              safeGlobals,
              listNames,
              keyedRowsId,
              () => nextId++,
              delegateWithoutReact,
            );
            if (!hostBlocks) nextId = nestedStart;
            if (keyedRows.rowReason && !hostBlocks) {
              nextId = keyedRowsStart;
              const nested = visitHost(child, parent, insideConditional);
              if (nested.reason) return { dependencies, reason: nested.reason };
              mergeDependencies(dependencies, nested.dependencies);
              continue;
            }
            plans.push({
              kind: "keyed-rows",
              id: keyedRowsId,
              parent,
              dependencies: keyedRows.dependencies,
              source: child,
              collection: keyedRows.collection,
              collectionDependency: keyedRows.collectionDependency,
              structureDependencies: keyedRows.structureDependencies,
              keyCallback: keyedRows.keyCallback,
              renderCallback: keyedRows.renderCallback,
              row: hostBlocks?.row || keyedRows.row,
              bindings: hostBlocks?.bindings || keyedRows.bindings,
              events: hostBlocks?.events || keyedRows.events,
              conditionals: hostBlocks ? [] : keyedRows.conditionals,
              descriptorBlocks: hostBlocks?.descriptorBlocks,
              eventElements: hostBlocks?.eventElements,
              syntax: keyedRows.syntax,
            });
            plans.push(...(hostBlocks?.nestedPlans || []));
            ownedElements.add(child);
            continue;
          }
          nextId = keyedRowsStart;
          const nested = visitHost(child, parent, insideConditional);
          if (nested.reason) return { dependencies, reason: nested.reason };
          mergeDependencies(dependencies, nested.dependencies);
          continue;
        }

        if (isPublicListElement(child, listNames)) {
          const result = analyzePublicList(child, statesByValue, safeGlobals);
          if (result.reason) return { dependencies, reason: result.reason };
          const plan: KeyedListPlan = {
            kind: "keyed-list",
            id: nextId++,
            parent,
            dependencies: result.dependencies || [],
            source: child,
            syntax: "list",
          };
          plans.push(plan);
          ownedElements.add(child);
          continue;
        }

        const result = analyzeComponentIslandElement(
          child,
          statesByValue,
          safeGlobals,
          allowedComponentNames,
        );
        if (result.reason) return { dependencies, reason: result.reason };
        componentElements.add(child);
        if ((result.dependencies || []).length > 0) {
          plans.push({
            kind: "component",
            id: nextId++,
            parent,
            dependencies: result.dependencies || [],
            source: child,
          });
        }
        continue;
      }

      if (!t.isJSXExpressionContainer(child) || t.isJSXEmptyExpression(child.expression)) {
        continue;
      }

      const expression = child.expression;
      const shape = conditionalBlockShape(expression);
      if (shape) {
        const unsupported = validateDerivedExpression(shape.test, safeGlobals);
        if (unsupported) {
          return {
            dependencies,
            reason: `conditional block test cannot use ${unsupported}`,
          };
        }
        const plan: ConditionalBlockPlan = {
          kind: "conditional",
          id: nextId++,
          parent,
          dependencies: collectStateDependencies(shape.test, statesByValue),
          source: expression,
        };
        plans.push(plan);
        conditionalExpressions.add(expression);
        const ownedDependencies = new Set(plan.dependencies);
        for (const branch of shape.branches) {
          const nested = visitHost(branch, plan.id, true);
          if (nested.reason) return { dependencies, reason: nested.reason };
          mergeDependencies(ownedDependencies, nested.dependencies);
        }
        plan.dependencies = [...ownedDependencies].sort((left, right) => left - right);
        continue;
      }

      if (isMapCall(expression)) {
        const result = analyzeMapList(expression, statesByValue, safeGlobals);
        if (result.reason) return { dependencies, reason: result.reason };
        plans.push({
          kind: "keyed-list",
          id: nextId++,
          parent,
          dependencies: result.dependencies || [],
          source: expression,
          syntax: "map",
        });
        keyedExpressions.add(expression);
        continue;
      }

      if (insideConditional) {
        if (!isTextExpression(expression, statesByValue, safeGlobals)) {
          return {
            dependencies,
            reason: "conditional block children must keep one supported block or static host tree",
          };
        }
        mergeDependencies(dependencies, collectStateDependencies(expression, statesByValue));
      }
    }

    return { dependencies };
  };

  const rootMixedRangeStart = nextId;
  const rootMixedRangeId = nextId++;
  const rootMixedRanges = analyzeMixedRangesContainer(
    root,
    statesByValue,
    safeGlobals,
    listNames,
    rootMixedRangeId,
    () => nextId++,
  );
  if (rootMixedRanges) {
    plans.push({
      kind: "mixed-ranges",
      id: rootMixedRangeId,
      dependencies: rootMixedRanges.dependencies,
      source: root,
      ranges: rootMixedRanges.ranges,
      trailing: rootMixedRanges.trailing,
      staticBindings: rootMixedRanges.staticBindings,
      descriptorBlocks: rootMixedRanges.descriptorBlocks,
    });
    plans.push(...rootMixedRanges.nestedPlans);
    for (const range of rootMixedRanges.ranges) {
      if (range.rangeKind === "conditional") {
        conditionalExpressions.add(range.source);
      } else if (t.isJSXElement(range.source)) {
        ownedElements.add(range.source);
      } else {
        keyedExpressions.add(range.source);
      }
    }
    return {
      plans,
      componentElements,
      conditionalExpressions,
      ownedElements,
      keyedExpressions,
    };
  }
  nextId = rootMixedRangeStart;

  const rootRanges = analyzeKeyedRangesContainer(
    root,
    statesByValue,
    safeGlobals,
    listNames,
    true,
    delegateWithoutReact,
  );
  if (rootRanges) {
    plans.push({
      kind: "keyed-ranges",
      id: nextId++,
      dependencies: rootRanges.dependencies,
      source: root,
      ranges: rootRanges.ranges,
      trailing: rootRanges.trailing,
      staticBindings: rootRanges.staticBindings,
    });
    for (const range of rootRanges.ranges) {
      if (t.isJSXElement(range.source)) ownedElements.add(range.source);
      else keyedExpressions.add(range.source);
    }
    return {
      plans,
      componentElements,
      conditionalExpressions,
      ownedElements,
      keyedExpressions,
    };
  }

  // A root list whose rows hold conditional content, which keyed ranges do not support: the rows
  // block renders the root container itself and hands it to the component through rootRef.
  const rootKeyedRowsStart = nextId;
  const rootKeyedRowsId = nextId++;
  const rootKeyedRows = analyzeKeyedRowsContainer(root, statesByValue, safeGlobals, listNames);
  const rootHostBlocks =
    rootKeyedRows &&
    analyzeCompilerOwnedKeyedRowHostBlocks(
      rootKeyedRows,
      root,
      statesByValue,
      safeGlobals,
      listNames,
      rootKeyedRowsId,
      () => nextId++,
      delegateWithoutReact,
    );
  if (rootKeyedRows && rootHostBlocks) {
    plans.push({
      kind: "keyed-rows",
      id: rootKeyedRowsId,
      dependencies: rootKeyedRows.dependencies,
      source: root,
      collection: rootKeyedRows.collection,
      collectionDependency: rootKeyedRows.collectionDependency,
      structureDependencies: rootKeyedRows.structureDependencies,
      keyCallback: rootKeyedRows.keyCallback,
      renderCallback: rootKeyedRows.renderCallback,
      row: rootHostBlocks.row,
      bindings: rootHostBlocks.bindings,
      events: rootHostBlocks.events,
      conditionals: [],
      descriptorBlocks: rootHostBlocks.descriptorBlocks,
      eventElements: rootHostBlocks.eventElements,
      syntax: rootKeyedRows.syntax,
    });
    plans.push(...rootHostBlocks.nestedPlans);
    const list = meaningfulJsxChildren(root)[0];
    if (t.isJSXElement(list)) ownedElements.add(list);
    else if (t.isJSXExpressionContainer(list) && !t.isJSXEmptyExpression(list.expression)) {
      keyedExpressions.add(list.expression);
    }
    return {
      plans,
      componentElements,
      conditionalExpressions,
      ownedElements,
      keyedExpressions,
    };
  }
  nextId = rootKeyedRowsStart;

  const rootConditionalRangeStart = nextId;
  const rootConditionalRangeId = nextId++;
  const rootConditionalRanges = analyzeConditionalRangesContainer(
    root,
    statesByValue,
    safeGlobals,
    true,
    listNames,
    rootConditionalRangeId,
    () => nextId++,
  );
  if (rootConditionalRanges) {
    plans.push({
      kind: "conditional-ranges",
      id: rootConditionalRangeId,
      dependencies: rootConditionalRanges.dependencies,
      source: root,
      ranges: rootConditionalRanges.ranges,
      trailing: rootConditionalRanges.trailing,
      staticBindings: rootConditionalRanges.staticBindings,
      descriptorBlocks: rootConditionalRanges.descriptorBlocks,
    });
    plans.push(...(rootConditionalRanges.nestedPlans || []));
    for (const range of rootConditionalRanges.ranges) {
      conditionalExpressions.add(range.source);
    }
    return {
      plans,
      componentElements,
      conditionalExpressions,
      ownedElements,
      keyedExpressions,
    };
  }
  nextId = rootConditionalRangeStart;

  const result = visitHost(root, undefined, false);
  if (result.reason) return { reason: result.reason };
  return {
    plans,
    componentElements,
    conditionalExpressions,
    ownedElements,
    keyedExpressions,
  };
}

function conditionalBlockBoundary(
  blockRuntime: t.Identifier,
  plan: ConditionalBlockPlan,
  source: t.Expression,
): t.JSXElement {
  const name = t.jsxMemberExpression(
    t.jsxIdentifier(blockRuntime.name),
    t.jsxIdentifier("Conditional"),
  );
  return t.jsxElement(
    t.jsxOpeningElement(
      name,
      [
        t.jsxAttribute(t.jsxIdentifier("id"), t.jsxExpressionContainer(t.numericLiteral(plan.id))),
        t.jsxAttribute(
          t.jsxIdentifier("render"),
          t.jsxExpressionContainer(t.arrowFunctionExpression([], cloneExpression(source))),
        ),
      ],
      true,
    ),
    null,
    [],
    true,
  );
}

function lowerComposableBlocks(
  root: t.JSXElement,
  plans: readonly ComposableBlockPlan[],
  blockRuntime: t.Identifier,
  listNames: ReadonlySet<string>,
  keyedMapUpdateHints: boolean,
  keyedArrayFilterHintedStateIndices: ReadonlySet<number>,
  keyedArrayPrependHintedStateIndices: ReadonlySet<number>,
  keyedArrayPositionHintedStateIndices: ReadonlySet<number>,
  keyedArrayReorderHintedStateIndices: ReadonlySet<number>,
): t.JSXElement {
  const planBySource = new Map<t.Node, ComposableBlockPlan>(
    plans.map((plan) => [plan.source, plan]),
  );
  const rootPlan = planBySource.get(root);
  if (rootPlan?.kind === "mixed-ranges") {
    return mixedRangesBoundary(blockRuntime, rootPlan);
  }
  if (rootPlan?.kind === "keyed-ranges") {
    return keyedRangesBoundary(blockRuntime, rootPlan);
  }
  if (rootPlan?.kind === "conditional-ranges") {
    return conditionalRangesBoundary(blockRuntime, rootPlan);
  }
  if (rootPlan?.kind === "keyed-rows") {
    return keyedRowsBoundary(
      blockRuntime,
      rootPlan,
      keyedMapUpdateHints,
      keyedArrayFilterHintedStateIndices,
      keyedArrayPrependHintedStateIndices,
      keyedArrayPositionHintedStateIndices,
      keyedArrayReorderHintedStateIndices,
    );
  }

  const visit = (element: t.JSXElement): void => {
    element.children = element.children.map((child) => {
      if (t.isJSXElement(child)) {
        const plan = planBySource.get(child);
        if (plan?.kind === "host-conditional") {
          return hostConditionalBoundary(blockRuntime, plan);
        }
        if (plan?.kind === "mixed-ranges") {
          return mixedRangesBoundary(blockRuntime, plan);
        }
        if (plan?.kind === "keyed-rows") {
          return keyedRowsBoundary(
            blockRuntime,
            plan,
            keyedMapUpdateHints,
            keyedArrayFilterHintedStateIndices,
            keyedArrayPrependHintedStateIndices,
            keyedArrayPositionHintedStateIndices,
            keyedArrayReorderHintedStateIndices,
          );
        }
        if (plan?.kind === "keyed-ranges") {
          return keyedRangesBoundary(blockRuntime, plan);
        }
        if (plan?.kind === "conditional-ranges") {
          return conditionalRangesBoundary(blockRuntime, plan);
        }
        if (plan?.kind === "component") {
          return componentIslandBoundary(blockRuntime, plan, child);
        }
        if (plan?.kind === "keyed-list" && isPublicListElement(child, listNames)) {
          return keyedListBoundary(blockRuntime, plan, child);
        }
        if (isHostElement(child)) visit(child);
        return child;
      }
      if (!t.isJSXExpressionContainer(child) || t.isJSXEmptyExpression(child.expression)) {
        return child;
      }

      const plan = planBySource.get(child.expression);
      if (plan?.kind === "conditional") {
        const shape = conditionalBlockShape(child.expression);
        for (const branch of shape?.branches || []) visit(branch);
        return conditionalBlockBoundary(blockRuntime, plan, child.expression);
      }
      if (plan?.kind === "keyed-list") {
        return keyedListBoundary(blockRuntime, plan, child.expression);
      }
      return child;
    });
  };

  visit(root);
  return root;
}

function assignStableBindingTargets(bindings: readonly PendingBinding[]): void {
  const targetByPath = new Map<string, number>();
  for (const binding of bindings) {
    if (binding.kind === "block") continue;
    const key = binding.path.join(".");
    let target = targetByPath.get(key);
    if (target === undefined) {
      target = targetByPath.size;
      targetByPath.set(key, target);
    }
    binding.target = target;
  }
}

function markShortCircuitBindings(bindings: readonly PendingBinding[]): void {
  for (const binding of bindings) {
    if (binding.kind === "block" || binding.dependencies.length < 2) continue;
    let shortCircuits = false;
    traverse(expressionFile(t.cloneNode(binding.value, true)), {
      ConditionalExpression(path) {
        shortCircuits = true;
        path.stop();
      },
      LogicalExpression(path) {
        shortCircuits = true;
        path.stop();
      },
      OptionalCallExpression(path) {
        shortCircuits = true;
        path.stop();
      },
      OptionalMemberExpression(path) {
        shortCircuits = true;
        path.stop();
      },
    });
    if (shortCircuits) binding.tracking = "dynamic";
  }
}

function lowerStableBindingTargets(
  root: t.JSXElement,
  bindings: readonly PendingBinding[],
  blockRuntime: t.Identifier,
  ownedElements: ReadonlySet<t.JSXElement>,
): t.JSXElement {
  const targetByPath = new Map<string, number>();
  for (const binding of bindings) {
    if (binding.kind !== "block" && binding.target !== undefined) {
      targetByPath.set(binding.path.join("."), binding.target);
    }
  }

  const visit = (element: t.JSXElement, path: number[]): void => {
    const target = targetByPath.get(path.join("."));
    if (target !== undefined && path.length > 0) {
      // A useRef object on the same element goes through the binding target's ref, which also
      // sets it, since an element takes one ref.
      const attributes = element.openingElement.attributes;
      const userRefIndex = attributes.findIndex(
        (attribute) => t.isJSXAttribute(attribute) && jsxAttributeName(attribute) === "ref",
      );
      const userRef =
        userRefIndex >= 0
          ? (
              (attributes.splice(userRefIndex, 1)[0] as t.JSXAttribute)
                .value as t.JSXExpressionContainer
            ).expression
          : undefined;
      attributes.push(
        t.jsxAttribute(
          t.jsxIdentifier("ref"),
          t.jsxExpressionContainer(
            t.callExpression(
              t.memberExpression(t.cloneNode(blockRuntime), t.identifier("target")),
              [t.numericLiteral(target), ...(userRef && t.isExpression(userRef) ? [userRef] : [])],
            ),
          ),
        ),
      );
    }

    let elementIndex = 0;
    for (const child of element.children) {
      if (!t.isJSXElement(child) || !isHostElement(child)) continue;
      if (ownedElements.has(child)) continue;
      visit(child, [...path, elementIndex]);
      elementIndex += 1;
    }
  };

  visit(root, []);
  return root;
}

function analyzeHostTree(
  root: t.JSXElement,
  statesByValue: ReadonlyMap<string, StateBinding>,
  safeGlobals: ReadonlySet<string>,
  conditionalExpressions: ReadonlySet<t.Expression>,
  keyedExpressions: ReadonlySet<t.Expression>,
  ownedElements: ReadonlySet<t.JSXElement>,
  componentElements: ReadonlySet<t.JSXElement>,
): { bindings?: PendingBinding[]; reason?: string } {
  const bindings: PendingBinding[] = [];

  const analyzeStyle = (expression: t.Expression, path: number[]): string | undefined => {
    if (!t.isObjectExpression(expression)) {
      return "stateful style bindings must use one inline object literal";
    }
    for (const property of expression.properties) {
      if (!t.isObjectProperty(property) || property.computed) {
        return "stateful style bindings do not support spreads, methods, or computed properties";
      }
      const name = t.isIdentifier(property.key)
        ? property.key.name
        : t.isStringLiteral(property.key)
          ? property.key.value
          : undefined;
      if (!name || (name.includes("-") && !name.startsWith("--"))) {
        return "stateful style property names must use camelCase or a CSS custom property";
      }
      if (!t.isExpression(property.value)) {
        return `stateful style property ${name} must use an expression value`;
      }
      const dependencies = collectStateDependencies(property.value, statesByValue);
      if (dependencies.length === 0) continue;
      const unsupported = validateDerivedExpression(property.value, safeGlobals);
      if (unsupported) return `stateful style property ${name} cannot use ${unsupported}`;
      bindings.push({
        kind: "style",
        path: [...path],
        dependencies,
        name,
        value: cloneExpression(property.value),
      });
    }
    return undefined;
  };

  const visit = (element: t.JSXElement, path: number[]): string | undefined => {
    const tag = element.openingElement.name;
    if (!t.isJSXIdentifier(tag) || !/^[a-z]/.test(tag.name)) {
      return "compiled trees currently support host elements only";
    }
    if (tag.name.includes("-")) return "custom elements require React ownership";

    for (const attribute of element.openingElement.attributes) {
      if (t.isJSXSpreadAttribute(attribute)) return "JSX attribute spreads are not supported yet";
      const name = jsxAttributeName(attribute);
      if (!name) return "namespaced JSX attributes are not supported yet";
      if (name === "is") return "customized built-in elements require React ownership";
      if (name === "ref") {
        // A useRef object on a static element below the root, which the component's own root
        // ref replaces: React, or the compiled root, attaches it.
        const value = t.isJSXExpressionContainer(attribute.value)
          ? attribute.value.expression
          : undefined;
        if (path.length > 0 && t.isIdentifier(value) && statesByValue.get(value.name)?.ref) {
          continue;
        }
        return "ref requires React ownership";
      }
      if (name === "dangerouslySetInnerHTML") return `${name} requires React ownership`;
      if (
        !t.isJSXExpressionContainer(attribute.value) ||
        t.isJSXEmptyExpression(attribute.value.expression)
      ) {
        continue;
      }

      const expression = attribute.value.expression;
      const dependencies = collectStateDependencies(expression, statesByValue);
      if (dependencies.length === 0) continue;
      if (name === "contentEditable") return "stateful contentEditable requires React ownership";
      if (/^on[A-Z]/.test(name)) {
        if (!t.isArrowFunctionExpression(expression) && !t.isFunctionExpression(expression)) {
          return "stateful event handler selection requires React ownership";
        }
        continue;
      }
      if (name === "style") {
        const reason = analyzeStyle(expression, path);
        if (reason) return reason;
        continue;
      }
      if (name === "children" || name === "key") {
        return `stateful ${name} bindings are not supported yet`;
      }
      const unsupported = validateDerivedExpression(expression, safeGlobals);
      if (unsupported) return `stateful ${name} binding cannot use ${unsupported}`;
      bindings.push({
        kind: "attribute",
        path: [...path],
        dependencies,
        name,
        value: cloneExpression(expression),
      });
    }

    const nestedElements = element.children.filter(
      (child): child is t.JSXElement =>
        t.isJSXElement(child) && isHostElement(child) && !ownedElements.has(child),
    );
    const expressionChildren = element.children.filter((child): child is t.JSXExpressionContainer =>
      t.isJSXExpressionContainer(child),
    );
    for (const child of expressionChildren) {
      if (t.isJSXEmptyExpression(child.expression)) continue;
      if (conditionalExpressions.has(child.expression)) continue;
      if (keyedExpressions.has(child.expression)) continue;
      if (!isTextExpression(child.expression, statesByValue, safeGlobals)) {
        return "dynamic child structures require React reconciliation";
      }
    }

    const hasOwnedElement = element.children.some(
      (child) => t.isJSXElement(child) && ownedElements.has(child),
    );
    const hasComponentElement = element.children.some(
      (child) => t.isJSXElement(child) && componentElements.has(child),
    );
    const hasDynamicBlocks =
      hasOwnedElement ||
      hasComponentElement ||
      expressionChildren.some(
        (child) =>
          !t.isJSXEmptyExpression(child.expression) &&
          (conditionalExpressions.has(child.expression) || keyedExpressions.has(child.expression)),
      );
    if (nestedElements.length === 0 && !hasDynamicBlocks) {
      const dependencies = new Set<number>();
      const parts: t.Expression[] = [];
      for (const child of element.children) {
        if (t.isJSXText(child)) {
          const text = cleanJsxText(child.value);
          if (text) parts.push(t.stringLiteral(text));
        } else if (t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression)) {
          collectStateDependencies(child.expression, statesByValue).forEach((dependency) =>
            dependencies.add(dependency),
          );
          parts.push(cloneExpression(child.expression));
        }
      }
      if (dependencies.size > 0) {
        bindings.push({
          kind: "text",
          path: [...path],
          dependencies: [...dependencies].sort((left, right) => left - right),
          value: t.arrayExpression(parts),
        });
      }
    } else {
      for (const child of expressionChildren) {
        if (
          !t.isJSXEmptyExpression(child.expression) &&
          !conditionalExpressions.has(child.expression) &&
          !keyedExpressions.has(child.expression) &&
          collectStateDependencies(child.expression, statesByValue).length > 0
        ) {
          return "mixed element and stateful text children are not supported yet";
        }
      }
      let elementIndex = 0;
      for (const child of element.children) {
        if (!t.isJSXElement(child) || !isHostElement(child) || ownedElements.has(child)) continue;
        const reason = visit(child, [...path, elementIndex]);
        if (reason) return reason;
        elementIndex += 1;
      }
    }

    return undefined;
  };

  const reason = visit(root, []);
  return reason ? { reason } : { bindings };
}

function lazyInitialValue(expression?: t.Expression): t.Expression {
  const value = t.identifier("_initial");
  const initializer = expression ? cloneExpression(expression) : t.identifier("undefined");
  return t.callExpression(
    t.arrowFunctionExpression(
      [],
      t.blockStatement([
        t.variableDeclaration("const", [t.variableDeclarator(value, initializer)]),
        t.returnStatement(
          t.conditionalExpression(
            t.binaryExpression(
              "===",
              t.unaryExpression("typeof", t.cloneNode(value)),
              t.stringLiteral("function"),
            ),
            t.callExpression(t.cloneNode(value), []),
            t.cloneNode(value),
          ),
        ),
      ]),
    ),
    [],
  );
}

function analyzePropsParameter(
  path: NodePath<t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression>,
): PropsPlan | string {
  const parameter = path.node.params[0];
  if (!parameter) {
    return {
      definitionParameter: path.scope.generateUidIdentifier("props"),
      destructuredNames: new Set(),
    };
  }
  if (t.isIdentifier(parameter)) {
    return {
      definitionParameter: t.cloneNode(parameter, true) as t.Identifier,
      wrapperProps: t.cloneNode(parameter, true) as t.Identifier,
      destructuredNames: new Set(),
    };
  }
  if (!t.isObjectPattern(parameter)) {
    return "components must use zero parameters, one props identifier, or object props destructuring";
  }

  // The original parameter stays on the wrapper, which destructures (and
  // applies defaults) exactly as React would and passes every bound name on.
  const localNames = new Set<string>();
  const collect = (pattern: t.LVal | t.PatternLike | null): string | undefined => {
    if (!pattern) return undefined;
    if (t.isIdentifier(pattern)) {
      if (localNames.has(pattern.name)) {
        return "component props destructuring local names must be unique";
      }
      localNames.add(pattern.name);
      return undefined;
    }
    if (t.isAssignmentPattern(pattern)) return collect(pattern.left);
    if (t.isRestElement(pattern)) return collect(pattern.argument);
    if (t.isArrayPattern(pattern)) {
      for (const element of pattern.elements) {
        const reason = collect(element);
        if (reason) return reason;
      }
      return undefined;
    }
    if (t.isObjectPattern(pattern)) {
      for (const property of pattern.properties) {
        if (t.isObjectProperty(property) && property.computed) {
          return "computed component props destructuring is not supported yet";
        }
        const reason = collect(
          t.isRestElement(property) ? property : (property.value as t.PatternLike),
        );
        if (reason) return reason;
      }
      return undefined;
    }
    return "components must use zero parameters, one props identifier, or object props destructuring";
  };
  const reason = collect(parameter);
  if (reason) return reason;

  const definitionParameter = path.scope.generateUidIdentifier("props");
  return {
    definitionParameter,
    wrapperProps: t.objectExpression(
      [...localNames].map((name) =>
        t.objectProperty(t.identifier(name), t.identifier(name), false, true),
      ),
    ),
    destructuredNames: localNames,
  };
}

function bindingObject(
  binding: PendingBinding,
  propsParameter: t.Identifier,
  stateParameter: t.Identifier,
  statesByValue: ReadonlyMap<string, StateBinding>,
  statesBySetter: ReadonlyMap<string, StateBinding>,
): t.ObjectExpression {
  const properties: t.ObjectProperty[] = [
    t.objectProperty(t.identifier("kind"), t.stringLiteral(binding.kind)),
    t.objectProperty(
      t.identifier("dependencies"),
      t.arrayExpression(binding.dependencies.map((part) => t.numericLiteral(part))),
    ),
  ];
  if (binding.kind === "block") {
    properties.push(t.objectProperty(t.identifier("id"), t.numericLiteral(binding.id)));
    if (binding.parent !== undefined) {
      properties.push(t.objectProperty(t.identifier("parent"), t.numericLiteral(binding.parent)));
    }
    return t.objectExpression(properties);
  }
  properties.splice(
    1,
    0,
    t.objectProperty(
      t.identifier("path"),
      t.arrayExpression(binding.path.map((part) => t.numericLiteral(part))),
    ),
  );
  if (binding.target !== undefined) {
    properties.splice(
      2,
      0,
      t.objectProperty(t.identifier("target"), t.numericLiteral(binding.target)),
    );
  }
  if (binding.tracking) {
    properties.push(t.objectProperty(t.identifier("tracking"), t.stringLiteral(binding.tracking)));
  }
  if (binding.name)
    properties.push(t.objectProperty(t.identifier("name"), t.stringLiteral(binding.name)));
  properties.push(
    t.objectProperty(
      t.identifier("read"),
      t.arrowFunctionExpression(
        [t.cloneNode(propsParameter), t.cloneNode(stateParameter)],
        rewriteStateAccess(binding.value, stateParameter, statesByValue, statesBySetter),
      ),
    ),
  );
  return t.objectExpression(properties);
}

function wrapperElement(definitionIdentifier: t.Identifier, props?: t.Expression): t.JSXElement {
  const name = t.jsxIdentifier(definitionIdentifier.name);
  const attributes = props ? [t.jsxSpreadAttribute(t.cloneNode(props))] : [];
  return t.jsxElement(t.jsxOpeningElement(name, attributes, true), null, [], true);
}

function compileCandidate(
  candidate: Candidate,
  createComponentIdentifier: t.Identifier,
  keyedMapUpdateIdentifier: HelperIdentifier,
  keyedArrayAppendIdentifier: HelperIdentifier,
  keyedArrayFilterIdentifier: HelperIdentifier,
  keyedArrayMapPipelineIdentifier: HelperIdentifier,
  keyedArrayMappedStructuralAppendIdentifier: HelperIdentifier,
  keyedArrayStructuralAppendMapPipelineIdentifier: HelperIdentifier,
  keyedArrayMappedStructuralPrependIdentifier: HelperIdentifier,
  keyedArrayStructuralPrependMapPipelineIdentifier: HelperIdentifier,
  keyedArrayQueuedMapPipelineIdentifier: HelperIdentifier,
  keyedArrayRollingWindowMapPipelineIdentifier: HelperIdentifier,
  keyedArrayMappedRollingWindowIdentifier: HelperIdentifier,
  keyedArrayMapReorderIdentifier: HelperIdentifier,
  keyedArrayMappedStructuralIdentifier: HelperIdentifier,
  keyedArrayPrependIdentifier: HelperIdentifier,
  keyedArrayPositionIdentifier: HelperIdentifier,
  keyedArrayBatchInsertIdentifier: HelperIdentifier,
  keyedArrayWindowReplaceIdentifier: HelperIdentifier,
  keyedArrayReorderIdentifier: HelperIdentifier,
  keyedArrayStructuralReorderIdentifier: HelperIdentifier,
  keyedArraySortIdentifier: HelperIdentifier,
  keyedArrayStructuralSortIdentifier: HelperIdentifier,
  keyedArrayRollingWindowIdentifier: HelperIdentifier,
  keyedArraySliceIdentifier: HelperIdentifier,
  keyedCollectionUpdateIdentifier: HelperIdentifier,
  keyedCollectionMutationIdentifier: HelperIdentifier,
  runtimeFeatureIdentifiers: Map<CompilerRuntimeFeatureName, t.Identifier>,
  usedRuntimeFeatures: Set<CompilerRuntimeFeatureName>,
  optimizationCounts: {
    keyedArrayAppendHints: number;
    keyedArrayFilterHints: number;
    keyedArrayPrependHints: number;
    keyedArrayPositionHints: number;
    keyedArrayReorderHints: number;
    keyedArraySortHints: number;
    keyedArrayMappedRollingWindowChainHints: number;
    keyedArrayRollingWindowHints: number;
    keyedArraySliceHints: number;
    keyedCollectionUpdateHints: number;
    keyedIdentityTargets: number;
    keyedMapLookupTargets: number;
    keyedMembershipTargets: number;
    keyedMapUpdateHints: number;
  },
  compilerUsage: {
    keyedArrayBatchInsertHints: number;
    keyedArrayMapReorderHints: number;
    keyedArrayMapSortHints: number;
    keyedArrayMapUpdateHints: number;
    keyedArrayMappedRollingWindowHints: number;
    keyedArrayMappedRollingWindowChainHints: number;
    keyedArrayMappedStructuralHints: number;
    keyedArrayMappedStructuralAppendHints: number;
    keyedArrayMappedStructuralPrependHints: number;
    keyedArrayQueuedMapUpdateHints: number;
    keyedArrayStructuralAppendMapHints: number;
    keyedArrayStructuralRollingWindowHints: number;
    keyedArrayStructuralPrependMapHints: number;
    keyedArrayStructuralReorderHints: number;
    keyedArrayStructuralSortHints: number;
    keyedArrayWindowReplaceHints: number;
  },
  useStateNames: ReadonlySet<string>,
  hookNames: ReadonlyMap<string, ReactHook>,
  reactNames: ReadonlySet<string>,
  listNames: ReadonlySet<string>,
  moduleId: string,
  reactivity: NormalizedReactCompilerOptions["reactivity"],
  // Rows whose events only a root without React DOM can delegate (onChange) may stay
  // compiler-owned; React DOM renders them through the block's React fallback.
  delegateWithoutReact: boolean,
): string | undefined {
  const { path, name, statementPath } = candidate;
  if (path.node.async || path.node.generator)
    return "async and generator components are not supported";
  if (path.node.typeParameters) return "generic components are not supported yet";
  if (path.node.params.length > 1) return "components must use at most one props parameter";
  const analyzedPropsPlan = analyzePropsParameter(path);
  if (typeof analyzedPropsPlan === "string") return analyzedPropsPlan;
  let propsPlan: PropsPlan = analyzedPropsPlan;
  if (!t.isBlockStatement(path.node.body)) return "components must use a block body";
  const safeGlobals = new Set(
    [...SAFE_GLOBAL_CALLS, "Math", "JSON"].filter((name) => !path.scope.getBinding(name)),
  );
  const globalCollections = new Set(["Set", "Map"].filter((name) => !path.scope.getBinding(name)));

  const states: StateBinding[] = [];
  const locals: LocalBinding[] = [];
  const effects: Array<{
    callback: t.ArrowFunctionExpression | t.FunctionExpression;
    dependencies?: t.ArrayExpression;
    layout: boolean;
  }> = [];
  const memoDeclarations: Array<{
    name: string;
    hook: MemoHook;
    value: t.Expression;
    dependencies?: string[];
  }> = [];
  // The wrapper runs React-owned reads and passes their snapshots into the compiled plan.
  const wrapperDeclarations: t.VariableDeclaration[] = [];
  const wrapperNames: string[] = [];
  let hasStoreField = false;
  let returned: t.ReturnStatement | undefined;
  for (const statement of path.node.body.body) {
    if (t.isReturnStatement(statement)) {
      if (returned) return "components must have one unconditional return";
      returned = statement;
      continue;
    }
    if (t.isExpressionStatement(statement)) {
      const hook = reactHookCall(statement.expression, hookNames, reactNames);
      if (hook === "useEffect" || hook === "useLayoutEffect") {
        const [callback, dependencyList, ...rest] = (statement.expression as t.CallExpression)
          .arguments;
        if (
          rest.length > 0 ||
          (!t.isArrowFunctionExpression(callback) && !t.isFunctionExpression(callback)) ||
          callback.async ||
          callback.generator ||
          callback.params.length > 0
        ) {
          return `${hook} needs one inline synchronous callback`;
        }
        if (containsDirectHookCall(callback)) return `Hooks cannot be called inside ${hook}`;
        if (
          dependencyList &&
          (!t.isArrayExpression(dependencyList) ||
            !dependencyList.elements.every((element) => t.isIdentifier(element)))
        ) {
          return `${hook} dependencies must be an array of names`;
        }
        effects.push({
          callback,
          dependencies: dependencyList as t.ArrayExpression | undefined,
          layout: hook === "useLayoutEffect",
        });
        continue;
      }
    }
    if (t.isFunctionDeclaration(statement)) {
      if (!statement.id) return "named event handler declarations must have a name";
      if (statement.generator || statement.typeParameters) {
        return `event handler ${statement.id.name} must be a non-generator, non-generic function`;
      }
      locals.push({
        kind: "handler",
        name: statement.id.name,
        value: t.toExpression(t.cloneNode(statement, true)) as t.FunctionExpression,
        statesBefore: states.length,
      });
      continue;
    }
    if (
      !t.isVariableDeclaration(statement) ||
      statement.kind !== "const" ||
      statement.declarations.length !== 1
    ) {
      return "only top-level useState declarations, pure derived const values, named synchronous handlers, and one return are supported by the current compiler";
    }
    const declaration = statement.declarations[0];
    if (candidate.explicitlySelected && isFarmStoreFieldRead(declaration.init, path)) {
      if (path.node.body.body[wrapperDeclarations.length] !== statement) {
        return "store field reads must precede local declarations";
      }
      if (!t.isIdentifier(declaration.id)) return "store fields must be bound to one name";
      wrapperNames.push(declaration.id.name);
      wrapperDeclarations.push(statement);
      hasStoreField = true;
      continue;
    }
    const contextHook = reactHookCall(declaration.init, hookNames, reactNames);
    let contextLabel: string | undefined;
    if (contextHook === "useContext" || contextHook === "use") {
      if (!isContextRead(declaration.init, path, hookNames, reactNames)) {
        return `${contextHook} needs one context defined or imported at module level`;
      }
      contextLabel = contextHook;
    } else if (
      t.isCallExpression(declaration.init) &&
      t.isIdentifier(declaration.init.callee) &&
      /^use[A-Z0-9]/.test(declaration.init.callee.name) &&
      !hookNames.has(declaration.init.callee.name) &&
      !useStateNames.has(declaration.init.callee.name)
    ) {
      const reason = customContextHookReason(declaration.init, path, hookNames, reactNames);
      if (reason) return reason;
      contextLabel = declaration.init.callee.name;
    }
    if (contextLabel) {
      const names = contextDeclarationNames(declaration, contextLabel);
      if (typeof names === "string") return names;
      wrapperDeclarations.push(statement);
      wrapperNames.push(...names);
      continue;
    }
    if (t.isArrayPattern(declaration.id)) {
      if (
        declaration.id.elements.length !== 2 ||
        !t.isIdentifier(declaration.id.elements[0]) ||
        !t.isIdentifier(declaration.id.elements[1]) ||
        !isUseStateCall(declaration.init, useStateNames, reactNames) ||
        declaration.init.arguments.length > 1 ||
        (declaration.init.arguments[0] && !t.isExpression(declaration.init.arguments[0]))
      ) {
        return "only const [value, setValue] = useState(initial) state declarations are supported";
      }
      states.push({
        valueName: declaration.id.elements[0].name,
        setterName: declaration.id.elements[1].name,
        index: states.length,
        initialValue: declaration.init.arguments[0] as t.Expression | undefined,
      });
      continue;
    }
    if (!t.isIdentifier(declaration.id) || !t.isExpression(declaration.init)) {
      return "derived const values and event handlers must use one identifier and one expression";
    }
    let init = declaration.init;
    if (reactHookCall(init, hookNames, reactNames) === "useRef") {
      const [initial, ...rest] = (init as t.CallExpression).arguments;
      if (rest.length > 0 || (initial && !t.isExpression(initial))) {
        return "useRef takes at most one initial value";
      }
      states.push({
        valueName: declaration.id.name,
        setterName: path.scope.generateUidIdentifier("farmRef").name,
        index: states.length,
        initialValue: t.objectExpression([
          t.objectProperty(
            t.identifier("current"),
            initial ? (initial as t.Expression) : t.identifier("undefined"),
          ),
        ]),
        ref: true,
      });
      continue;
    }
    const memo = memoHookValue(init, hookNames, reactNames);
    if (typeof memo === "string") return memo;
    if (memo) {
      memoDeclarations.push({ name: declaration.id.name, ...memo });
      init = memo.value;
    }
    if (t.isArrowFunctionExpression(init) || t.isFunctionExpression(init)) {
      if (init.generator) {
        return `event handler ${declaration.id.name} cannot be a generator`;
      }
      locals.push({
        kind: "handler",
        name: declaration.id.name,
        value: init,
        statesBefore: states.length,
      });
    } else {
      locals.push({
        kind: "derived",
        name: declaration.id.name,
        value: init,
        statesBefore: states.length,
      });
    }
  }

  if (states.length === 0 && !hasStoreField) return "no local useState binding was found";
  if (!returned?.argument || !t.isJSXElement(returned.argument)) {
    return "the component must return one host JSX element";
  }
  if (wrapperNames.length > 0) {
    // The names join the wrapper's props, so the compiled component reads them as props: a
    // primitive snapshot patches its bindings when it changes, others render through React.
    // A props identifier is the component's own object, which must not gain a key.
    if (hasStoreField) {
      const reserved = ["key", "ref", "children", "__self", "__source", "__proto__"];
      if (
        [...wrapperNames, ...propsPlan.destructuredNames].some((name) => reserved.includes(name))
      ) {
        return "store field bindings cannot use reserved React prop names";
      }
    }
    const { wrapperProps } = propsPlan;
    if (wrapperProps && !t.isObjectExpression(wrapperProps)) {
      return hasStoreField
        ? "store field reads need destructured props or no props parameter"
        : "context reads need destructured props or no props parameter";
    }
    propsPlan = {
      definitionParameter: propsPlan.definitionParameter,
      wrapperProps: t.objectExpression([
        ...(wrapperProps?.properties ?? []),
        ...wrapperNames.map((name) =>
          t.objectProperty(t.identifier(name), t.identifier(name), false, true),
        ),
      ]),
      destructuredNames: new Set([...propsPlan.destructuredNames, ...wrapperNames]),
    };
  }

  const statesByValue = new Map(states.map((state) => [state.valueName, state]));
  const statesBySetter = new Map(states.map((state) => [state.setterName, state]));
  const localNames = new Set(locals.map((binding) => binding.name));
  if (localNames.size !== locals.length) return "local binding names must be unique";
  // A memoized value read where it is used matches React only when its dependency list names
  // every reactive value it reads; a shorter list keeps a stale value on purpose.
  const reactiveNames = [
    ...states.map((state) => state.valueName),
    ...propsPlan.destructuredNames,
    ...(propsPlan.wrapperProps ? [propsPlan.definitionParameter.name] : []),
    ...localNames,
  ];
  for (const memo of memoDeclarations) {
    if (!memo.dependencies) continue;
    const listed = new Set(memo.dependencies);
    const missing = reactiveNames.find(
      (name) => name !== memo.name && !listed.has(name) && referencesIdentifier(memo.value, name),
    );
    if (missing) {
      return `${memo.hook} ${memo.name} reads ${missing} without listing it as a dependency`;
    }
  }
  // A ref changes without rendering, so React reads it only in handlers and attaches it through
  // a ref attribute; a compiled binding that read it would never update.
  const refNames = new Set(states.filter((state) => state.ref).map((state) => state.valueName));
  if (refNames.size > 0) {
    for (const binding of locals) {
      if (binding.kind !== "derived") continue;
      const ref = [...refNames].find((name) => referencesIdentifier(binding.value, name));
      if (ref) return `derived local ${binding.name} cannot read the ref ${ref} during render`;
    }
    const ref = refReadDuringRender(returned.argument, refNames);
    if (ref) return `the ref ${ref} cannot be read during render`;
  }
  for (const state of states) {
    if (
      state.initialValue &&
      (collectStateDependencies(state.initialValue, statesByValue).length > 0 ||
        collectReferencedLocals(state.initialValue, localNames).length > 0 ||
        [...statesBySetter].some(([setterName]) =>
          referencesIdentifier(state.initialValue!, setterName),
        ))
    ) {
      return "useState initializers cannot reference another local binding";
    }
  }
  for (const binding of locals) {
    // Handlers run after render, but a derived value is read where it is
    // declared: React would throw for a state declared after it.
    if (
      binding.kind === "derived" &&
      states.some(
        (state) =>
          state.index >= binding.statesBefore &&
          (referencesIdentifier(binding.value, state.valueName) ||
            referencesIdentifier(binding.value, state.setterName)),
      )
    ) {
      return `derived local ${binding.name} reads a useState declared after it`;
    }
  }
  const derivedByName = new Map<string, t.Expression>();
  const handlersByName = new Map<string, HandlerBinding>();
  for (const binding of locals) {
    const forwardReferences = collectReferencedLocals(binding.value, localNames).filter(
      (reference) => !derivedByName.has(reference),
    );
    if (forwardReferences.length > 0) {
      return `${binding.kind === "handler" ? "event handler" : "derived local"} ${binding.name} can only reference earlier derived local values`;
    }
    const expanded = rewriteDerivedAccess(binding.value, derivedByName);
    if (binding.kind === "handler") {
      handlersByName.set(binding.name, {
        name: binding.name,
        value: expanded as t.ArrowFunctionExpression | t.FunctionExpression,
      });
      continue;
    }
    const unsupported = collectionPipelineMethod(expanded)
      ? validateCollectionPipeline(expanded, safeGlobals)
      : validateDerivedExpression(expanded, safeGlobals);
    if (unsupported) {
      return `derived local ${binding.name} cannot use ${unsupported}`;
    }
    derivedByName.set(binding.name, expanded);
  }
  // A fragment branch splits into one conditional per element on a copy, so a component that still
  // cannot compile keeps its source as written.
  const splitRoot = splitFragmentConditionals(t.cloneNode(returned.argument, true));
  const rootWithDerived = rewriteDerivedAccess(splitRoot, derivedByName) as t.JSXElement;
  const handlerRewrite = rewriteHandlerAccess(rootWithDerived, handlersByName);
  if (handlerRewrite.reason) return handlerRewrite.reason;
  if (!handlerRewrite.root) return "event handlers could not be prepared safely";
  const snapshotRoot = snapshotDeferredHandlerReads(
    handlerRewrite.root,
    new Set([...states.map((state) => state.valueName), ...propsPlan.destructuredNames]),
  );
  const expandedRootWithDeferredEvents = rewriteDestructuredPropAccess(
    snapshotRoot,
    propsPlan.destructuredNames,
    propsPlan.definitionParameter,
  );
  const expandedRoot = stabilizeDeferredEventCurrentTargets(
    expandedRootWithDeferredEvents,
    new Set(states.map((state) => state.setterName)),
  );
  const setterReason = validateSetterUsage(expandedRoot, statesBySetter);
  if (setterReason) return setterReason;
  const referencedPropNames = collectDestructuredPropNames(
    expandedRoot,
    propsPlan.destructuredNames,
    propsPlan.definitionParameter,
  );
  // React children and identity-bearing values remain on React's normal prop
  // reconciliation path. Other flat destructured props get runtime-validated
  // primitive cells so the compiled render plan can stay mounted.
  let propBindings = referencedPropNames.has("children")
    ? []
    : [...propsPlan.destructuredNames]
        .filter((propName) => referencedPropNames.has(propName))
        .map(
          (localName, propIndex): PropBinding => ({
            localName,
            valueName: path.scope.generateUidIdentifier(`farmProp${propIndex}`).name,
            index: states.length + propIndex,
          }),
        );
  const propBindingsByName = new Map(propBindings.map((binding) => [binding.localName, binding]));
  let reactiveByValue = new Map(statesByValue);
  for (const binding of propBindings) {
    reactiveByValue.set(binding.valueName, {
      valueName: binding.valueName,
      setterName: "",
      index: binding.index,
    });
  }
  let expandedReactiveRoot = rewriteTrackedPropAccess(
    expandedRoot,
    propsPlan.definitionParameter,
    propBindingsByName,
  ) as t.JSXElement;
  const referencedComponentNames = new Set<string>();
  traverse(expressionFile(t.cloneNode(expandedReactiveRoot, true)), {
    JSXOpeningElement(componentPath) {
      const componentName = componentPath.node.name;
      if (t.isJSXIdentifier(componentName) && isComponentName(componentName.name)) {
        referencedComponentNames.add(componentName.name);
      }
    },
  });
  const allowedComponentNames = new Set(
    [...referencedComponentNames].filter((componentName) => {
      if (listNames.has(componentName)) return false;
      const binding = path.scope.getBinding(componentName);
      return Boolean(
        binding?.constant &&
        binding.scope.path.isProgram() &&
        binding.kind !== "let" &&
        binding.kind !== "var",
      );
    }),
  );
  let blockAnalysis = analyzeComposableBlocks(
    expandedReactiveRoot,
    reactiveByValue,
    safeGlobals,
    listNames,
    allowedComponentNames,
    delegateWithoutReact,
  );
  let analysis = analyzeHostTree(
    expandedReactiveRoot,
    reactiveByValue,
    safeGlobals,
    blockAnalysis.conditionalExpressions || new Set<t.Expression>(),
    blockAnalysis.keyedExpressions || new Set<t.Expression>(),
    blockAnalysis.ownedElements || new Set<t.JSXElement>(),
    blockAnalysis.componentElements || new Set<t.JSXElement>(),
  );
  if (propBindings.length > 0 && (blockAnalysis.reason || analysis.reason)) {
    // Prop reactivity is optional inside an already eligible local-state
    // component. Preserve the established React prop path when the added prop
    // dependency makes a shape exceed the narrower prop-cell proof.
    propBindings = [];
    reactiveByValue = new Map(statesByValue);
    expandedReactiveRoot = t.cloneNode(expandedRoot, true);
    blockAnalysis = analyzeComposableBlocks(
      expandedReactiveRoot,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    analysis = analyzeHostTree(
      expandedReactiveRoot,
      reactiveByValue,
      safeGlobals,
      blockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      blockAnalysis.keyedExpressions || new Set<t.Expression>(),
      blockAnalysis.ownedElements || new Set<t.JSXElement>(),
      blockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
  }
  if (blockAnalysis.reason) return blockAnalysis.reason;
  if (analysis.reason) return analysis.reason;
  const hintedStateIndices = new Set(
    (blockAnalysis.plans || [])
      .filter(
        (plan): plan is KeyedRowsPlan =>
          plan.kind === "keyed-rows" && plan.collectionDependency !== undefined,
      )
      .map((plan) => plan.collectionDependency as number),
  );
  const hintedRoot = rewriteKeyedMapUpdateHints(
    expandedReactiveRoot,
    hintedStateIndices,
    statesBySetter,
    keyedMapUpdateIdentifier,
    safeGlobals,
  );
  let appliedKeyedMapUpdateHints = 0;
  if (hintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      hintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      hintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = hintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedMapUpdateHints = hintedRoot.count;
      optimizationCounts.keyedMapUpdateHints += hintedRoot.count;
    }
  }
  const appendHintedStateIndices = new Set(hintedStateIndices);
  for (const plan of blockAnalysis.plans || []) {
    if (plan.kind !== "keyed-rows" || plan.collectionDependency === undefined) continue;
    const keyExpression = returnedExpression(plan.keyCallback);
    if (
      !keyExpression ||
      collectStateDependencies(keyExpression, reactiveByValue).includes(plan.collectionDependency)
    ) {
      // Appending changes collection-derived keys on every existing row. Do not
      // emit a suffix-only hint for any boundary that consumes this state.
      appendHintedStateIndices.delete(plan.collectionDependency);
    }
  }
  const appendHintedRoot = rewriteKeyedArrayAppendHints(
    expandedReactiveRoot,
    appendHintedStateIndices,
    statesBySetter,
    keyedArrayAppendIdentifier,
    safeGlobals,
  );
  let appliedKeyedArrayAppendHints = 0;
  if (appendHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      appendHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      appendHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = appendHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArrayAppendHints = appendHintedRoot.count;
      optimizationCounts.keyedArrayAppendHints += appendHintedRoot.count;
    }
  }
  const shiftedIndexIndependentStateIndices = new Set(hintedStateIndices);
  for (const plan of blockAnalysis.plans || []) {
    if (plan.kind !== "keyed-rows" || plan.collectionDependency === undefined) continue;
    const keyExpression = returnedExpression(plan.keyCallback);
    if (
      plan.renderCallback.params.length > 1 ||
      !keyExpression ||
      collectStateDependencies(keyExpression, reactiveByValue).includes(plan.collectionDependency)
    ) {
      // Removing or prepending rows shifts existing indexes. A row callback
      // that accepts the index, or a key that reads the whole collection,
      // must take the full reconciliation path so row state cannot go stale.
      shiftedIndexIndependentStateIndices.delete(plan.collectionDependency);
    }
  }
  const prependHintedRoot = rewriteKeyedArrayPrependHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArrayPrependIdentifier,
    safeGlobals,
  );
  let appliedKeyedArrayPrependHints = 0;
  let appliedPrependHintedStateIndices: ReadonlySet<number> = new Set();
  if (prependHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      prependHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      prependHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = prependHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArrayPrependHints = prependHintedRoot.count;
      appliedPrependHintedStateIndices = prependHintedRoot.stateIndices;
      optimizationCounts.keyedArrayPrependHints += prependHintedRoot.count;
    }
  }
  const rollingWindowHintedRoot = rewriteKeyedArrayRollingWindowHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArraySliceIdentifier,
    keyedArrayRollingWindowIdentifier,
    safeGlobals,
  );
  let appliedKeyedArrayRollingWindowHints = 0;
  let appliedRollingWindowHintedStateIndices: ReadonlySet<number> = new Set();
  if (rollingWindowHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      rollingWindowHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      rollingWindowHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = rollingWindowHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArrayRollingWindowHints = rollingWindowHintedRoot.count;
      appliedRollingWindowHintedStateIndices = rollingWindowHintedRoot.stateIndices;
      optimizationCounts.keyedArrayRollingWindowHints += rollingWindowHintedRoot.count;
    }
  }
  const positionHintedRoot = rewriteKeyedArrayPositionHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArrayPositionIdentifier,
    keyedArrayBatchInsertIdentifier,
    keyedArrayWindowReplaceIdentifier,
    safeGlobals,
  );
  let appliedKeyedArrayPositionHints = 0;
  let appliedKeyedArrayBatchInsertHints = 0;
  let appliedKeyedArrayWindowReplaceHints = 0;
  let appliedPositionHintedStateIndices: ReadonlySet<number> = new Set();
  if (positionHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      positionHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      positionHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = positionHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArrayPositionHints = positionHintedRoot.count;
      appliedKeyedArrayBatchInsertHints = positionHintedRoot.batchInsertCount;
      appliedKeyedArrayWindowReplaceHints = positionHintedRoot.windowReplaceCount;
      appliedPositionHintedStateIndices = positionHintedRoot.stateIndices;
      optimizationCounts.keyedArrayPositionHints += positionHintedRoot.count;
      compilerUsage.keyedArrayBatchInsertHints += positionHintedRoot.batchInsertCount;
      compilerUsage.keyedArrayWindowReplaceHints += positionHintedRoot.windowReplaceCount;
    }
  }
  const allowKeyedArrayMapPipelines = (blockAnalysis.plans || []).every(
    (plan) =>
      plan.kind !== "keyed-rows" ||
      (plan.conditionals.length === 0 && !plan.descriptorBlocks?.size),
  );
  const reorderPipelineHintedRoot = rewriteKeyedArrayReorderPipelineHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArrayFilterIdentifier,
    keyedArrayMapPipelineIdentifier,
    keyedArrayMapReorderIdentifier,
    keyedArrayMappedStructuralIdentifier,
    keyedArrayReorderIdentifier,
    keyedArrayStructuralReorderIdentifier,
    keyedArraySliceIdentifier,
    keyedArraySortIdentifier,
    keyedArrayStructuralSortIdentifier,
    safeGlobals,
    allowKeyedArrayMapPipelines,
  );
  let appliedPipelineFilterHints = 0;
  let appliedPipelineMapHints = 0;
  let appliedPipelineReorderHints = 0;
  let appliedPipelineSliceHints = 0;
  let appliedPipelineSortHints = 0;
  let appliedPipelineHintedStateIndices: ReadonlySet<number> = new Set();
  if (
    reorderPipelineHintedRoot.filterCount > 0 ||
    reorderPipelineHintedRoot.reorderCount > 0 ||
    reorderPipelineHintedRoot.sliceCount > 0 ||
    reorderPipelineHintedRoot.sortCount > 0
  ) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      reorderPipelineHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      reorderPipelineHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = reorderPipelineHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedPipelineFilterHints = reorderPipelineHintedRoot.filterCount;
      appliedPipelineMapHints = reorderPipelineHintedRoot.mapCount;
      appliedKeyedMapUpdateHints += reorderPipelineHintedRoot.mapCount;
      appliedPipelineReorderHints =
        reorderPipelineHintedRoot.reorderCount +
        reorderPipelineHintedRoot.terminalStructuralPipelineCount;
      appliedPipelineSliceHints = reorderPipelineHintedRoot.sliceCount;
      appliedPipelineSortHints = reorderPipelineHintedRoot.sortCount;
      appliedPipelineHintedStateIndices = reorderPipelineHintedRoot.stateIndices;
      optimizationCounts.keyedArrayFilterHints += reorderPipelineHintedRoot.filterCount;
      optimizationCounts.keyedMapUpdateHints += reorderPipelineHintedRoot.mapCount;
      optimizationCounts.keyedArrayReorderHints += reorderPipelineHintedRoot.reorderCount;
      optimizationCounts.keyedArraySliceHints += reorderPipelineHintedRoot.sliceCount;
      optimizationCounts.keyedArraySortHints += reorderPipelineHintedRoot.sortCount;
      compilerUsage.keyedArrayStructuralReorderHints +=
        reorderPipelineHintedRoot.structuralReorderCount;
      compilerUsage.keyedArrayStructuralSortHints += reorderPipelineHintedRoot.structuralSortCount;
      compilerUsage.keyedArrayMapUpdateHints += reorderPipelineHintedRoot.mapCount;
      compilerUsage.keyedArrayMapReorderHints += reorderPipelineHintedRoot.mapReorderCount;
      compilerUsage.keyedArrayMapSortHints += reorderPipelineHintedRoot.mapSortCount;
      compilerUsage.keyedArrayMappedStructuralHints +=
        reorderPipelineHintedRoot.terminalStructuralPipelineCount;
    }
  }
  const reorderHintedRoot = rewriteKeyedArrayReorderHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArrayReorderIdentifier,
  );
  let appliedKeyedArrayReorderHints = appliedPipelineReorderHints;
  let appliedReorderHintedStateIndices: ReadonlySet<number> = appliedPipelineHintedStateIndices;
  if (reorderHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      reorderHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      reorderHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = reorderHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArrayReorderHints += reorderHintedRoot.count;
      appliedReorderHintedStateIndices = new Set([
        ...appliedReorderHintedStateIndices,
        ...reorderHintedRoot.stateIndices,
      ]);
      optimizationCounts.keyedArrayReorderHints += reorderHintedRoot.count;
    }
  }
  const sortHintedRoot = rewriteKeyedArraySortHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArraySortIdentifier,
    safeGlobals,
  );
  let appliedKeyedArraySortHints = appliedPipelineSortHints;
  let appliedSortHintedStateIndices: ReadonlySet<number> = appliedPipelineHintedStateIndices;
  if (sortHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      sortHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      sortHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = sortHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArraySortHints += sortHintedRoot.count;
      appliedSortHintedStateIndices = new Set([
        ...appliedSortHintedStateIndices,
        ...sortHintedRoot.stateIndices,
      ]);
      optimizationCounts.keyedArraySortHints += sortHintedRoot.count;
    }
  }
  const sliceHintedRoot = rewriteKeyedArraySliceHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArraySliceIdentifier,
    safeGlobals,
  );
  let appliedKeyedArraySliceHints = appliedPipelineSliceHints;
  let appliedSliceHintedStateIndices: ReadonlySet<number> =
    appliedPipelineSliceHints > 0 ? appliedPipelineHintedStateIndices : new Set();
  if (sliceHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      sliceHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      sliceHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = sliceHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArraySliceHints += sliceHintedRoot.count;
      appliedSliceHintedStateIndices = new Set([
        ...appliedSliceHintedStateIndices,
        ...sliceHintedRoot.stateIndices,
      ]);
      optimizationCounts.keyedArraySliceHints += sliceHintedRoot.count;
    }
  }
  const filterHintedRoot = rewriteKeyedArrayFilterHints(
    expandedReactiveRoot,
    shiftedIndexIndependentStateIndices,
    statesBySetter,
    keyedArrayFilterIdentifier,
    safeGlobals,
  );
  let appliedKeyedArrayFilterHints = appliedPipelineFilterHints;
  let appliedFilterHintedStateIndices: ReadonlySet<number> =
    appliedPipelineFilterHints > 0 ? appliedPipelineHintedStateIndices : new Set();
  if (filterHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      filterHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      filterHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = filterHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedKeyedArrayFilterHints += filterHintedRoot.count;
      appliedFilterHintedStateIndices = new Set([
        ...appliedFilterHintedStateIndices,
        ...filterHintedRoot.stateIndices,
      ]);
      optimizationCounts.keyedArrayFilterHints += filterHintedRoot.count;
    }
  }
  const queuedMappedStructuralHintedRoot = rewriteQueuedKeyedArrayMappedStructuralHints(
    expandedReactiveRoot,
    statesBySetter,
    keyedMapUpdateIdentifier,
    keyedArrayQueuedMapPipelineIdentifier,
    keyedArrayMappedStructuralIdentifier,
    keyedArrayFilterIdentifier,
    keyedArraySliceIdentifier,
    allowKeyedArrayMapPipelines,
  );
  let appliedQueuedMappedStructuralHints = 0;
  if (
    queuedMappedStructuralHintedRoot.mapCount > 0 &&
    queuedMappedStructuralHintedRoot.structuralCount > 0
  ) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      queuedMappedStructuralHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      queuedMappedStructuralHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = queuedMappedStructuralHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedQueuedMappedStructuralHints =
        queuedMappedStructuralHintedRoot.mapCount +
        queuedMappedStructuralHintedRoot.structuralCount;
      appliedKeyedArrayReorderHints += queuedMappedStructuralHintedRoot.structuralCount;
      appliedReorderHintedStateIndices = new Set([
        ...appliedReorderHintedStateIndices,
        ...queuedMappedStructuralHintedRoot.stateIndices,
      ]);
      compilerUsage.keyedArrayMapUpdateHints += queuedMappedStructuralHintedRoot.mapCount;
      compilerUsage.keyedArrayQueuedMapUpdateHints += queuedMappedStructuralHintedRoot.mapCount;
      compilerUsage.keyedArrayMappedStructuralHints +=
        queuedMappedStructuralHintedRoot.structuralCount;
    }
  }
  const queuedStructuralMapHintedRoot = rewriteQueuedKeyedArrayStructuralMapHints(
    expandedReactiveRoot,
    statesBySetter,
    keyedMapUpdateIdentifier,
    keyedArrayMapPipelineIdentifier,
    keyedArrayAppendIdentifier,
    keyedArrayMappedStructuralAppendIdentifier,
    keyedArrayStructuralAppendMapPipelineIdentifier,
    keyedArrayFilterIdentifier,
    keyedArraySliceIdentifier,
    keyedArrayMappedStructuralIdentifier,
    allowKeyedArrayMapPipelines,
  );
  let appliedQueuedStructuralMapHints = 0;
  let appliedQueuedStructuralAppendMapHints = 0;
  if (
    queuedStructuralMapHintedRoot.mapCount > 0 ||
    queuedStructuralMapHintedRoot.mappedStructuralAppendCount > 0
  ) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      queuedStructuralMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      queuedStructuralMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = queuedStructuralMapHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedQueuedStructuralMapHints = queuedStructuralMapHintedRoot.mapCount;
      appliedQueuedStructuralAppendMapHints =
        queuedStructuralMapHintedRoot.structuralAppendMapCount +
        queuedStructuralMapHintedRoot.mappedStructuralAppendCount;
      appliedKeyedArrayReorderHints += queuedStructuralMapHintedRoot.mapCount;
      appliedReorderHintedStateIndices = new Set([
        ...appliedReorderHintedStateIndices,
        ...queuedStructuralMapHintedRoot.stateIndices,
      ]);
      compilerUsage.keyedArrayMapUpdateHints += queuedStructuralMapHintedRoot.mapCount;
      compilerUsage.keyedArrayMappedStructuralAppendHints +=
        queuedStructuralMapHintedRoot.mappedStructuralAppendCount;
      compilerUsage.keyedArrayStructuralAppendMapHints +=
        queuedStructuralMapHintedRoot.structuralAppendMapCount;
    }
  }
  const queuedStructuralPrependMapHintedRoot = rewriteQueuedKeyedArrayStructuralPrependMapHints(
    expandedReactiveRoot,
    statesBySetter,
    keyedMapUpdateIdentifier,
    keyedArrayMapPipelineIdentifier,
    keyedArrayPrependIdentifier,
    keyedArrayMappedStructuralPrependIdentifier,
    keyedArrayStructuralPrependMapPipelineIdentifier,
    keyedArrayFilterIdentifier,
    keyedArraySliceIdentifier,
    keyedArrayMappedStructuralIdentifier,
    allowKeyedArrayMapPipelines,
  );
  let appliedQueuedStructuralPrependMapHints = 0;
  if (
    queuedStructuralPrependMapHintedRoot.structuralPrependMapCount > 0 ||
    queuedStructuralPrependMapHintedRoot.mappedStructuralPrependCount > 0
  ) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      queuedStructuralPrependMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      queuedStructuralPrependMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = queuedStructuralPrependMapHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedQueuedStructuralPrependMapHints =
        queuedStructuralPrependMapHintedRoot.structuralPrependMapCount +
        queuedStructuralPrependMapHintedRoot.mappedStructuralPrependCount;
      compilerUsage.keyedArrayMappedStructuralPrependHints +=
        queuedStructuralPrependMapHintedRoot.mappedStructuralPrependCount;
      compilerUsage.keyedArrayStructuralPrependMapHints +=
        queuedStructuralPrependMapHintedRoot.structuralPrependMapCount;
    }
  }
  const queuedRollingWindowMapHintedRoot = rewriteQueuedKeyedArrayRollingWindowMapHints(
    expandedReactiveRoot,
    statesBySetter,
    keyedMapUpdateIdentifier,
    keyedArrayMapPipelineIdentifier,
    keyedArrayQueuedMapPipelineIdentifier,
    keyedArrayRollingWindowMapPipelineIdentifier,
    keyedArrayMappedRollingWindowIdentifier,
    keyedArrayRollingWindowIdentifier,
    keyedArrayAppendIdentifier,
    keyedArrayMappedStructuralAppendIdentifier,
    keyedArrayStructuralAppendMapPipelineIdentifier,
    keyedArrayMappedStructuralIdentifier,
    allowKeyedArrayMapPipelines,
  );
  let appliedMappedRollingWindowHints = 0;
  let appliedMappedRollingWindowChainHints = 0;
  if (queuedRollingWindowMapHintedRoot.rollingWindowCount > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      queuedRollingWindowMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      queuedRollingWindowMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = queuedRollingWindowMapHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedMappedRollingWindowHints =
        queuedRollingWindowMapHintedRoot.rollingWindowCount -
        queuedRollingWindowMapHintedRoot.chainedRollingWindowCount;
      appliedMappedRollingWindowChainHints =
        queuedRollingWindowMapHintedRoot.chainedRollingWindowCount;
      appliedQueuedStructuralAppendMapHints +=
        queuedRollingWindowMapHintedRoot.mappedRollingWindowCount +
        queuedRollingWindowMapHintedRoot.trailingMapCount;
      compilerUsage.keyedArrayMapUpdateHints +=
        queuedRollingWindowMapHintedRoot.leadingMapCount +
        queuedRollingWindowMapHintedRoot.trailingMapCount +
        queuedRollingWindowMapHintedRoot.chainedMapCount;
      compilerUsage.keyedArrayQueuedMapUpdateHints +=
        queuedRollingWindowMapHintedRoot.leadingMapCount;
      compilerUsage.keyedArrayStructuralAppendMapHints +=
        queuedRollingWindowMapHintedRoot.trailingMapCount;
      compilerUsage.keyedArrayMappedRollingWindowHints +=
        queuedRollingWindowMapHintedRoot.mappedRollingWindowCount +
        queuedRollingWindowMapHintedRoot.chainedRollingWindowCount;
      compilerUsage.keyedArrayMappedRollingWindowChainHints +=
        queuedRollingWindowMapHintedRoot.chainedRollingWindowCount;
      optimizationCounts.keyedArrayMappedRollingWindowChainHints +=
        queuedRollingWindowMapHintedRoot.chainedRollingWindowCount;
      compilerUsage.keyedArrayMappedStructuralHints +=
        queuedRollingWindowMapHintedRoot.mappedRollingWindowCount;
      compilerUsage.keyedArrayStructuralRollingWindowHints +=
        queuedRollingWindowMapHintedRoot.structuralRollingWindowCount;
    }
  }
  const queuedMapReorderHintedRoot = rewriteQueuedKeyedArrayMapReorderHints(
    expandedReactiveRoot,
    statesBySetter,
    keyedMapUpdateIdentifier,
    keyedArrayQueuedMapPipelineIdentifier,
    keyedArrayMapReorderIdentifier,
    keyedArrayReorderIdentifier,
    keyedArraySortIdentifier,
    keyedArrayStructuralReorderIdentifier,
    keyedArrayStructuralSortIdentifier,
    allowKeyedArrayMapPipelines,
  );
  const queuedReorderMapHintedRoot = rewriteQueuedKeyedArrayReorderMapHints(
    queuedMapReorderHintedRoot.root,
    statesBySetter,
    keyedMapUpdateIdentifier,
    keyedArrayQueuedMapPipelineIdentifier,
    keyedArrayMapReorderIdentifier,
    keyedArrayReorderIdentifier,
    keyedArraySortIdentifier,
    keyedArrayStructuralReorderIdentifier,
    keyedArrayStructuralSortIdentifier,
    allowKeyedArrayMapPipelines,
  );
  let appliedQueuedReorderMapHints = 0;
  const queuedMapCount = queuedMapReorderHintedRoot.mapCount + queuedReorderMapHintedRoot.mapCount;
  const queuedMapReorderCount =
    queuedMapReorderHintedRoot.mapReorderCount + queuedMapReorderHintedRoot.mapSortCount;
  if (queuedMapCount > 0 || queuedMapReorderCount > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      queuedReorderMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      queuedReorderMapHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = queuedReorderMapHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      appliedQueuedReorderMapHints = queuedMapCount + queuedMapReorderCount;
      compilerUsage.keyedArrayMapUpdateHints += queuedMapCount;
      compilerUsage.keyedArrayQueuedMapUpdateHints += queuedMapCount;
      compilerUsage.keyedArrayMapReorderHints += queuedMapReorderHintedRoot.mapReorderCount;
      compilerUsage.keyedArrayMapSortHints += queuedMapReorderHintedRoot.mapSortCount;
    }
  }
  const queuedStructuralReorderHintedRoot = rewriteQueuedKeyedArrayStructuralReorderHints(
    expandedReactiveRoot,
    statesBySetter,
    keyedArrayFilterIdentifier,
    keyedArraySliceIdentifier,
    keyedArrayMapPipelineIdentifier,
    keyedArrayQueuedMapPipelineIdentifier,
    keyedArrayMappedStructuralIdentifier,
    keyedArrayMapReorderIdentifier,
    keyedArrayReorderIdentifier,
    keyedArraySortIdentifier,
    keyedArrayStructuralReorderIdentifier,
    keyedArrayStructuralSortIdentifier,
    allowKeyedArrayMapPipelines,
  );
  if (
    queuedStructuralReorderHintedRoot.reorderCount > 0 ||
    queuedStructuralReorderHintedRoot.sortCount > 0 ||
    queuedStructuralReorderHintedRoot.replacedQueuedMapCount > 0
  ) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      queuedStructuralReorderHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      queuedStructuralReorderHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = queuedStructuralReorderHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      compilerUsage.keyedArrayQueuedMapUpdateHints -=
        queuedStructuralReorderHintedRoot.replacedQueuedMapCount;
      compilerUsage.keyedArrayMapReorderHints -=
        queuedStructuralReorderHintedRoot.replacedMapReorderCount;
      compilerUsage.keyedArrayMapSortHints -=
        queuedStructuralReorderHintedRoot.replacedMapSortCount;
      compilerUsage.keyedArrayStructuralReorderHints +=
        queuedStructuralReorderHintedRoot.reorderCount;
      compilerUsage.keyedArrayStructuralSortHints += queuedStructuralReorderHintedRoot.sortCount;
    }
  }
  const keyedCollectionTargetKinds = new Map<number, KeyedCollectionTargetKind>();
  const conflictingKeyedCollectionTargets = new Set<number>();
  for (const plan of blockAnalysis.plans || []) {
    if (plan.kind !== "keyed-rows") continue;
    for (const binding of plan.bindings) {
      const target = binding.membershipTarget || binding.mapLookupTarget;
      if (!target) continue;
      const kind: KeyedCollectionTargetKind = binding.membershipTarget ? "set" : "map";
      const previousKind = keyedCollectionTargetKinds.get(target.dependency);
      if (previousKind && previousKind !== kind) {
        conflictingKeyedCollectionTargets.add(target.dependency);
      } else {
        keyedCollectionTargetKinds.set(target.dependency, kind);
      }
    }
  }
  for (const dependency of conflictingKeyedCollectionTargets) {
    keyedCollectionTargetKinds.delete(dependency);
  }
  const keyedCollectionHintedRoot = rewriteKeyedCollectionUpdateHints(
    expandedReactiveRoot,
    keyedCollectionTargetKinds,
    states,
    statesBySetter,
    keyedCollectionUpdateIdentifier,
    keyedCollectionMutationIdentifier,
    globalCollections,
  );
  if (keyedCollectionHintedRoot.count > 0) {
    const hintedBlockAnalysis = analyzeComposableBlocks(
      keyedCollectionHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      listNames,
      allowedComponentNames,
      delegateWithoutReact,
    );
    const hintedAnalysis = analyzeHostTree(
      keyedCollectionHintedRoot.root,
      reactiveByValue,
      safeGlobals,
      hintedBlockAnalysis.conditionalExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.keyedExpressions || new Set<t.Expression>(),
      hintedBlockAnalysis.ownedElements || new Set<t.JSXElement>(),
      hintedBlockAnalysis.componentElements || new Set<t.JSXElement>(),
    );
    if (!hintedBlockAnalysis.reason && !hintedAnalysis.reason) {
      expandedReactiveRoot = keyedCollectionHintedRoot.root;
      blockAnalysis = hintedBlockAnalysis;
      analysis = hintedAnalysis;
      optimizationCounts.keyedCollectionUpdateHints += keyedCollectionHintedRoot.count;
    }
  }
  const blockPlans = blockAnalysis.plans || [];
  optimizationCounts.keyedIdentityTargets += blockPlans.reduce(
    (count, plan) =>
      count +
      (plan.kind === "keyed-rows"
        ? plan.bindings.filter((binding) => binding.identityTarget !== undefined).length
        : 0),
    0,
  );
  optimizationCounts.keyedMembershipTargets += blockPlans.reduce(
    (count, plan) =>
      count +
      (plan.kind === "keyed-rows"
        ? plan.bindings.filter((binding) => binding.membershipTarget !== undefined).length
        : 0),
    0,
  );
  optimizationCounts.keyedMapLookupTargets += blockPlans.reduce(
    (count, plan) =>
      count +
      (plan.kind === "keyed-rows"
        ? plan.bindings.filter((binding) => binding.mapLookupTarget !== undefined).length
        : 0),
    0,
  );
  const hasKeyedUpdateHints =
    appliedKeyedMapUpdateHints > 0 ||
    appliedKeyedArrayAppendHints > 0 ||
    appliedKeyedArrayFilterHints > 0 ||
    appliedKeyedArrayPrependHints > 0 ||
    appliedKeyedArrayPositionHints > 0 ||
    appliedKeyedArrayReorderHints > 0 ||
    appliedKeyedArraySortHints > 0 ||
    appliedKeyedArrayRollingWindowHints > 0 ||
    appliedKeyedArraySliceHints > 0;
  const hasKeyedArrayRemovalHints =
    appliedKeyedArrayFilterHints > 0 ||
    appliedKeyedArrayRollingWindowHints > 0 ||
    appliedKeyedArraySliceHints > 0;
  const runtimeFeatures = runtimeFeaturesForPlans(
    blockPlans,
    hasKeyedUpdateHints,
    hasKeyedArrayRemovalHints,
    (appliedKeyedArrayAppendHints > 0 &&
      (appliedKeyedArrayFilterHints > 0 || appliedKeyedArraySliceHints > 0)) ||
      compilerUsage.keyedArrayStructuralRollingWindowHints > 0,
    appliedQueuedStructuralAppendMapHints > 0,
    appliedKeyedArrayPrependHints > 0,
    appliedKeyedArrayPrependHints > 0 && hasKeyedArrayRemovalHints,
    appliedQueuedStructuralPrependMapHints > 0,
    appliedKeyedArrayPositionHints > 0,
    appliedKeyedArrayBatchInsertHints > 0,
    appliedKeyedArrayWindowReplaceHints > 0,
    appliedKeyedArrayReorderHints > 0 || appliedKeyedArraySortHints > 0,
    appliedPipelineMapHints > 0 ||
      appliedQueuedReorderMapHints > 0 ||
      appliedQueuedMappedStructuralHints > 0 ||
      appliedQueuedStructuralMapHints > 0,
    appliedMappedRollingWindowChainHints > 0,
    appliedKeyedArrayRollingWindowHints > appliedMappedRollingWindowHints,
    appliedKeyedMapUpdateHints > 0 || appliedKeyedArrayAppendHints > 0,
    appliedKeyedArrayAppendHints > 0 && appliedKeyedMapUpdateHints === 0,
  );
  if (effects.length > 0) runtimeFeatures.push("effects");
  // Reserve only features this module actually uses, once per program. Babel
  // still owns collision avoidance for bindings and referenced global names.
  for (const feature of runtimeFeatures) {
    if (!runtimeFeatureIdentifiers.has(feature)) {
      runtimeFeatureIdentifiers.set(
        feature,
        path.scope
          .getProgramParent()
          .generateUidIdentifier(COMPILER_RUNTIME_FEATURE_EXPORTS[feature]),
      );
    }
  }
  markShortCircuitBindings(analysis.bindings || []);
  assignStableBindingTargets(analysis.bindings || []);

  const stateParameter = path.scope.generateUidIdentifier("farmState");
  const blockParameter = path.scope.generateUidIdentifier("farmBlocks");
  const definitionIdentifier = path.scope.generateUidIdentifier(`${name}Compiled`);
  const propsParameter = propsPlan.definitionParameter;
  const rootWithTargets = lowerStableBindingTargets(
    expandedReactiveRoot,
    analysis.bindings || [],
    blockParameter,
    blockAnalysis.ownedElements || new Set<t.JSXElement>(),
  );
  const appliedRemovalHintedStateIndices = new Set([
    ...appliedFilterHintedStateIndices,
    ...appliedRollingWindowHintedStateIndices,
    ...appliedSliceHintedStateIndices,
  ]);
  const rootWithBlocks = lowerComposableBlocks(
    rootWithTargets,
    blockPlans,
    blockParameter,
    listNames,
    hasKeyedUpdateHints,
    appliedRemovalHintedStateIndices,
    appliedPrependHintedStateIndices,
    appliedPositionHintedStateIndices,
    new Set([...appliedReorderHintedStateIndices, ...appliedSortHintedStateIndices]),
  );
  const rewrittenRoot = rewriteStateAccess(
    rootWithBlocks,
    stateParameter,
    reactiveByValue,
    statesBySetter,
  ) as t.JSXElement;
  const definition = t.callExpression(t.cloneNode(createComponentIdentifier), [
    t.objectExpression([
      t.objectProperty(t.identifier("displayName"), t.stringLiteral(name)),
      t.objectProperty(t.identifier("reactivity"), t.stringLiteral(reactivity)),
      t.spreadElement(
        t.conditionalExpression(
          t.memberExpression(
            t.metaProperty(t.identifier("import"), t.identifier("meta")),
            t.identifier("hot"),
          ),
          t.objectExpression([
            t.objectProperty(t.identifier("hmrId"), t.stringLiteral(`${moduleId}#${name}`)),
            t.objectProperty(
              t.identifier("stateSignature"),
              t.stringLiteral(
                propBindings.length === 0
                  ? String(states.length)
                  : `${states.length}:${propBindings.map((binding) => binding.localName).join(",")}`,
              ),
            ),
          ]),
          t.objectExpression([]),
        ),
      ),
      t.objectProperty(
        t.identifier("initialize"),
        t.arrowFunctionExpression(
          [t.cloneNode(propsParameter)],
          t.arrayExpression(
            states.map((state) =>
              lazyInitialValue(
                state.initialValue
                  ? rewriteDestructuredPropAccess(
                      state.initialValue,
                      propsPlan.destructuredNames,
                      propsParameter,
                    )
                  : undefined,
              ),
            ),
          ),
        ),
      ),
      ...(propBindings.length > 0
        ? [
            t.objectProperty(
              t.identifier("readProps"),
              t.arrowFunctionExpression(
                [t.cloneNode(propsParameter)],
                t.arrayExpression(
                  propBindings.map((binding) =>
                    t.memberExpression(
                      t.cloneNode(propsParameter),
                      t.identifier(binding.localName),
                    ),
                  ),
                ),
              ),
            ),
          ]
        : []),
      t.objectProperty(
        t.identifier("render"),
        t.arrowFunctionExpression(
          [t.cloneNode(propsParameter), t.cloneNode(stateParameter), t.cloneNode(blockParameter)],
          rewrittenRoot,
        ),
      ),
      ...(effects.length > 0
        ? [
            t.objectProperty(
              t.identifier("effects"),
              t.arrowFunctionExpression(
                [t.cloneNode(propsParameter), t.cloneNode(stateParameter)],
                effectScope(
                  path,
                  effects,
                  statesByValue,
                  locals,
                  propsParameter,
                  stateParameter,
                  wrapperNames,
                ),
              ),
            ),
          ]
        : []),
      t.objectProperty(
        t.identifier("bindings"),
        t.arrayExpression(
          [
            ...(analysis.bindings || []),
            ...blockPlans.map((block) => ({
              kind: "block" as const,
              id: block.id,
              parent: block.parent,
              dependencies: block.dependencies,
            })),
          ].map((binding) =>
            bindingObject(binding, propsParameter, stateParameter, reactiveByValue, statesBySetter),
          ),
        ),
      ),
    ]),
    t.arrayExpression(
      runtimeFeatures.map((feature) => t.cloneNode(runtimeFeatureIdentifiers.get(feature)!)),
    ),
  ]);

  path
    .get("body")
    .replaceWith(
      t.blockStatement([
        ...wrapperDeclarations,
        t.returnStatement(wrapperElement(definitionIdentifier, propsPlan.wrapperProps)),
      ]),
    );
  statementPath.insertAfter(
    t.variableDeclaration("const", [t.variableDeclarator(definitionIdentifier, definition)]),
  );
  for (const feature of runtimeFeatures) usedRuntimeFeatures.add(feature);
  return undefined;
}

function collectCandidates(
  programPath: NodePath<t.Program>,
  options: NormalizedReactCompilerOptions,
  moduleSelected: boolean,
): Candidate[] {
  const candidates: Candidate[] = [];
  function collect(name: string, path: Candidate["path"], statementPath: NodePath): void {
    const functionDirectives = new Set(
      t.isBlockStatement(path.node.body) ? directiveValues(path.node.body) : [],
    );
    const explicitlySelected = moduleSelected || functionDirectives.has(options.directive);
    if (functionDirectives.has("use no compiler")) return;
    if (options.mode === "annotation" && !explicitlySelected) return;
    candidates.push({ name, path, statementPath, explicitlySelected });
  }
  programPath.traverse({
    FunctionDeclaration(path) {
      if (!path.node.id || !isComponentName(path.node.id.name)) return;
      const parent = path.parentPath;
      if (
        !parent.isProgram() &&
        !parent.isExportNamedDeclaration() &&
        !parent.isExportDefaultDeclaration()
      ) {
        return;
      }
      collect(path.node.id.name, path, parent.isProgram() ? path : parent);
    },
    VariableDeclarator(path) {
      if (
        !t.isIdentifier(path.node.id) ||
        !isComponentName(path.node.id.name) ||
        (!t.isFunctionExpression(path.node.init) && !t.isArrowFunctionExpression(path.node.init))
      ) {
        return;
      }
      const declaration = path.parentPath;
      const statement = declaration.parentPath;
      if (!statement) return;
      const topLevel = statement.isProgram()
        ? declaration
        : statement.isExportNamedDeclaration() && statement.parentPath.isProgram()
          ? statement
          : null;
      if (!topLevel) return;
      collect(path.node.id.name, path.get("init") as Candidate["path"], topLevel);
    },
  });
  return candidates;
}

export async function compileReactModule(
  code: string,
  id: string,
  options: NormalizedReactCompilerOptions,
): Promise<CompileReactModuleResult> {
  const compiled: string[] = [];
  const diagnostics: CompilerDiagnostic[] = [];
  const optimizationCounts = {
    keyedArrayAppendHints: 0,
    keyedArrayFilterHints: 0,
    keyedArrayPrependHints: 0,
    keyedArrayPositionHints: 0,
    keyedArrayReorderHints: 0,
    keyedArraySortHints: 0,
    keyedArrayMappedRollingWindowChainHints: 0,
    keyedArrayRollingWindowHints: 0,
    keyedArraySliceHints: 0,
    keyedCollectionUpdateHints: 0,
    keyedIdentityTargets: 0,
    keyedMapLookupTargets: 0,
    keyedMembershipTargets: 0,
    keyedMapUpdateHints: 0,
  };
  const compilerUsage = {
    keyedArrayBatchInsertHints: 0,
    keyedArrayMapReorderHints: 0,
    keyedArrayMapSortHints: 0,
    keyedArrayMapUpdateHints: 0,
    keyedArrayMappedRollingWindowHints: 0,
    keyedArrayMappedRollingWindowChainHints: 0,
    keyedArrayMappedStructuralHints: 0,
    keyedArrayMappedStructuralAppendHints: 0,
    keyedArrayMappedStructuralPrependHints: 0,
    keyedArrayQueuedMapUpdateHints: 0,
    keyedArrayStructuralAppendMapHints: 0,
    keyedArrayStructuralRollingWindowHints: 0,
    keyedArrayStructuralPrependMapHints: 0,
    keyedArrayStructuralReorderHints: 0,
    keyedArrayStructuralSortHints: 0,
    keyedArrayWindowReplaceHints: 0,
  };
  const plugin = (): PluginObj => ({
    name: "farm-react-aot",
    visitor: {
      Program(programPath) {
        const moduleDirectives = new Set(directiveValues(programPath.node));
        markForeignContent(programPath);
        const useStateNames = new Set<string>();
        const hookNames = new Map<string, ReactHook>();
        const reactNames = new Set<string>();
        const listNames = new Set<string>();
        for (const statement of programPath.node.body) {
          if (!t.isImportDeclaration(statement)) continue;
          if (statement.source.value === "@farm.js/react/list") {
            for (const specifier of statement.specifiers) {
              if (
                t.isImportSpecifier(specifier) &&
                t.isIdentifier(specifier.imported, { name: "List" })
              ) {
                listNames.add(specifier.local.name);
              }
            }
            continue;
          }
          if (statement.source.value !== "react") continue;
          for (const specifier of statement.specifiers) {
            if (t.isImportDefaultSpecifier(specifier) || t.isImportNamespaceSpecifier(specifier)) {
              reactNames.add(specifier.local.name);
            } else if (
              t.isImportSpecifier(specifier) &&
              t.isIdentifier(specifier.imported, { name: "useState" })
            ) {
              useStateNames.add(specifier.local.name);
            } else if (
              t.isImportSpecifier(specifier) &&
              t.isIdentifier(specifier.imported) &&
              (specifier.imported.name === "useMemo" ||
                specifier.imported.name === "useCallback" ||
                specifier.imported.name === "useRef" ||
                specifier.imported.name === "useEffect" ||
                specifier.imported.name === "useLayoutEffect" ||
                specifier.imported.name === "useContext" ||
                specifier.imported.name === "use")
            ) {
              hookNames.set(specifier.local.name, specifier.imported.name);
            }
          }
        }

        // Select before reserving helper names: a module with only opted-out or
        // annotation-unselected components needs none of the compiler helpers.
        const candidates = collectCandidates(
          programPath,
          options,
          moduleDirectives.has(options.directive),
        );
        if (candidates.length === 0) return;
        const createComponentIdentifier =
          programPath.scope.generateUidIdentifier("createCompiledComponent");
        const createRefreshComponentIdentifier =
          programPath.scope.generateUidIdentifier("createRefreshComponent");
        const createProductionComponentIdentifier = programPath.scope.generateUidIdentifier(
          "createProductionComponent",
        );
        // Reserve each helper in the module scope only when a rewrite or its
        // recognizer needs it. Repeated candidates share the same identifier.
        const helperIdentifier = (name: string): HelperIdentifier => {
          let identifier: t.Identifier | undefined;
          return () => (identifier ??= programPath.scope.generateUidIdentifier(name));
        };
        const keyedMapUpdateIdentifier = helperIdentifier("createCompilerKeyedMapUpdate");
        const keyedArrayAppendIdentifier = helperIdentifier("createCompilerKeyedArrayAppend");
        const keyedArrayFilterIdentifier = helperIdentifier("createCompilerKeyedArrayFilter");
        const keyedArrayMapPipelineIdentifier = helperIdentifier(
          "createCompilerKeyedArrayMapPipeline",
        );
        const keyedArrayMappedStructuralAppendIdentifier = helperIdentifier(
          "createCompilerKeyedArrayMappedStructuralAppend",
        );
        const keyedArrayStructuralAppendMapPipelineIdentifier = helperIdentifier(
          "createCompilerKeyedArrayStructuralAppendMapPipeline",
        );
        const keyedArrayMappedStructuralPrependIdentifier = helperIdentifier(
          "createCompilerKeyedArrayMappedStructuralPrepend",
        );
        const keyedArrayStructuralPrependMapPipelineIdentifier = helperIdentifier(
          "createCompilerKeyedArrayStructuralPrependMapPipeline",
        );
        const keyedArrayQueuedMapPipelineIdentifier = helperIdentifier(
          "createCompilerKeyedArrayQueuedMapPipeline",
        );
        const keyedArrayRollingWindowMapPipelineIdentifier = helperIdentifier(
          "createCompilerKeyedArrayRollingWindowMapPipeline",
        );
        const keyedArrayMappedRollingWindowIdentifier = helperIdentifier(
          "createCompilerKeyedArrayMappedRollingWindow",
        );
        const keyedArrayMapReorderIdentifier = helperIdentifier(
          "createCompilerKeyedArrayMapReorder",
        );
        const keyedArrayMappedStructuralIdentifier = helperIdentifier(
          "finalizeCompilerKeyedArrayMappedStructuralUpdate",
        );
        const keyedArrayPrependIdentifier = helperIdentifier("createCompilerKeyedArrayPrepend");
        const keyedArrayPositionIdentifier = helperIdentifier(
          "createCompilerKeyedArrayPositionUpdate",
        );
        const keyedArrayBatchInsertIdentifier = helperIdentifier(
          "createCompilerKeyedArrayBatchInsert",
        );
        const keyedArrayWindowReplaceIdentifier = helperIdentifier(
          "createCompilerKeyedArrayWindowReplace",
        );
        const keyedArrayReorderIdentifier = helperIdentifier("createCompilerKeyedArrayReorder");
        const keyedArrayStructuralReorderIdentifier = helperIdentifier(
          "createCompilerKeyedArrayStructuralReorder",
        );
        const keyedArraySortIdentifier = helperIdentifier("createCompilerKeyedArraySort");
        const keyedArrayStructuralSortIdentifier = helperIdentifier(
          "createCompilerKeyedArrayStructuralSort",
        );
        const keyedArrayRollingWindowIdentifier = helperIdentifier(
          "createCompilerKeyedArrayRollingWindow",
        );
        const keyedArraySliceIdentifier = helperIdentifier("createCompilerKeyedArraySlice");
        const keyedCollectionUpdateIdentifier = helperIdentifier(
          "createCompilerKeyedCollectionUpdate",
        );
        const keyedCollectionMutationIdentifier = helperIdentifier(
          "applyCompilerKeyedCollectionMutation",
        );
        const runtimeFeatureIdentifiers = new Map<CompilerRuntimeFeatureName, t.Identifier>();
        const usedRuntimeFeatures = new Set<CompilerRuntimeFeatureName>();
        for (const candidate of candidates) {
          hoistConstantListCollections(candidate.path, programPath);
          inlineStatelessChildren(
            candidate.path,
            programPath,
            new Set(
              [...SAFE_GLOBAL_CALLS, "Math", "JSON"].filter(
                (name) => !candidate.path.scope.getBinding(name),
              ),
            ),
          );
          const reason = compileCandidate(
            candidate,
            createComponentIdentifier,
            keyedMapUpdateIdentifier,
            keyedArrayAppendIdentifier,
            keyedArrayFilterIdentifier,
            keyedArrayMapPipelineIdentifier,
            keyedArrayMappedStructuralAppendIdentifier,
            keyedArrayStructuralAppendMapPipelineIdentifier,
            keyedArrayMappedStructuralPrependIdentifier,
            keyedArrayStructuralPrependMapPipelineIdentifier,
            keyedArrayQueuedMapPipelineIdentifier,
            keyedArrayRollingWindowMapPipelineIdentifier,
            keyedArrayMappedRollingWindowIdentifier,
            keyedArrayMapReorderIdentifier,
            keyedArrayMappedStructuralIdentifier,
            keyedArrayPrependIdentifier,
            keyedArrayPositionIdentifier,
            keyedArrayBatchInsertIdentifier,
            keyedArrayWindowReplaceIdentifier,
            keyedArrayReorderIdentifier,
            keyedArrayStructuralReorderIdentifier,
            keyedArraySortIdentifier,
            keyedArrayStructuralSortIdentifier,
            keyedArrayRollingWindowIdentifier,
            keyedArraySliceIdentifier,
            keyedCollectionUpdateIdentifier,
            keyedCollectionMutationIdentifier,
            runtimeFeatureIdentifiers,
            usedRuntimeFeatures,
            optimizationCounts,
            compilerUsage,
            useStateNames,
            hookNames,
            reactNames,
            listNames,
            id,
            options.reactivity,
            options.compiledRoot !== false,
          );
          if (reason) {
            diagnostics.push({
              component: candidate.name,
              reason,
              selected: candidate.explicitlySelected,
            });
          } else {
            compiled.push(candidate.name);
          }
        }

        const hasEagerKeyedArrayMapUpdateHints =
          compilerUsage.keyedArrayMapUpdateHints >
          compilerUsage.keyedArrayQueuedMapUpdateHints +
            compilerUsage.keyedArrayStructuralAppendMapHints +
            compilerUsage.keyedArrayStructuralPrependMapHints;
        const hasKeyedArrayMapReorderHints =
          compilerUsage.keyedArrayMapReorderHints + compilerUsage.keyedArrayMapSortHints > 0;
        const hasKeyedArrayStructuralAppendHints =
          (optimizationCounts.keyedArrayAppendHints > 0 &&
            (optimizationCounts.keyedArrayFilterHints > 0 ||
              optimizationCounts.keyedArraySliceHints > 0)) ||
          compilerUsage.keyedArrayStructuralRollingWindowHints > 0;
        const hasUnmappedKeyedArrayAppendHints =
          optimizationCounts.keyedArrayAppendHints >
          compilerUsage.keyedArrayMappedStructuralAppendHints;
        const hasKeyedArrayStructuralPrependHints =
          optimizationCounts.keyedArrayPrependHints > 0 &&
          (optimizationCounts.keyedArrayFilterHints > 0 ||
            optimizationCounts.keyedArraySliceHints > 0);
        const hasUnmappedKeyedArrayPrependHints =
          optimizationCounts.keyedArrayPrependHints >
          compilerUsage.keyedArrayMappedStructuralPrependHints;
        if (compiled.length > 0) {
          programPath.unshiftContainer(
            "body",
            t.variableDeclaration("const", [
              t.variableDeclarator(
                t.cloneNode(createComponentIdentifier),
                t.conditionalExpression(
                  t.memberExpression(
                    t.metaProperty(t.identifier("import"), t.identifier("meta")),
                    t.identifier("hot"),
                  ),
                  t.cloneNode(createRefreshComponentIdentifier),
                  t.cloneNode(createProductionComponentIdentifier),
                ),
              ),
            ]),
          );
          programPath.unshiftContainer(
            "body",
            t.importDeclaration(
              [
                t.importSpecifier(
                  createRefreshComponentIdentifier,
                  t.identifier("createCompiledComponentWithFeatures"),
                ),
                t.importSpecifier(
                  createProductionComponentIdentifier,
                  t.identifier("createCompiledComponentWithoutRefresh"),
                ),
                ...(optimizationCounts.keyedMapUpdateHints > compilerUsage.keyedArrayMapUpdateHints
                  ? [
                      t.importSpecifier(
                        keyedMapUpdateIdentifier(),
                        t.identifier("createCompilerKeyedMapUpdate"),
                      ),
                    ]
                  : []),
                ...(hasEagerKeyedArrayMapUpdateHints
                  ? [
                      t.importSpecifier(
                        keyedArrayMapPipelineIdentifier(),
                        t.identifier("createCompilerKeyedArrayMapPipeline"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayStructuralAppendMapHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayStructuralAppendMapPipelineIdentifier(),
                        t.identifier("createCompilerKeyedArrayStructuralAppendMapPipeline"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayStructuralPrependMapHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayStructuralPrependMapPipelineIdentifier(),
                        t.identifier("createCompilerKeyedArrayStructuralPrependMapPipeline"),
                      ),
                    ]
                  : []),
                ...(hasKeyedArrayMapReorderHints
                  ? [
                      t.importSpecifier(
                        keyedArrayMapReorderIdentifier(),
                        t.identifier("createCompilerKeyedArrayMapReorder"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayMappedStructuralHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayMappedStructuralIdentifier(),
                        t.identifier("finalizeCompilerKeyedArrayMappedStructuralUpdate"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayMappedStructuralAppendHints > 0 ||
                compilerUsage.keyedArrayMappedRollingWindowHints >
                  compilerUsage.keyedArrayMappedRollingWindowChainHints
                  ? [
                      t.importSpecifier(
                        keyedArrayMappedStructuralAppendIdentifier(),
                        t.identifier("createCompilerKeyedArrayMappedStructuralAppend"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayMappedStructuralPrependHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayMappedStructuralPrependIdentifier(),
                        t.identifier("createCompilerKeyedArrayMappedStructuralPrepend"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayQueuedMapUpdateHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayQueuedMapPipelineIdentifier(),
                        t.identifier("createCompilerKeyedArrayQueuedMapPipeline"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayMappedRollingWindowChainHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayRollingWindowMapPipelineIdentifier(),
                        t.identifier("createCompilerKeyedArrayRollingWindowMapPipeline"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayMappedRollingWindowChainHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayMappedRollingWindowIdentifier(),
                        t.identifier("createCompilerKeyedArrayMappedRollingWindow"),
                      ),
                    ]
                  : []),
                ...(hasUnmappedKeyedArrayAppendHints ||
                compilerUsage.keyedArrayStructuralRollingWindowHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayAppendIdentifier(),
                        t.identifier(
                          hasKeyedArrayStructuralAppendHints
                            ? "createCompilerKeyedArrayStructuralAppend"
                            : "createCompilerKeyedArrayAppend",
                        ),
                      ),
                    ]
                  : []),
                ...(optimizationCounts.keyedArrayFilterHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayFilterIdentifier(),
                        t.identifier("createCompilerKeyedArrayFilter"),
                      ),
                    ]
                  : []),
                ...(hasUnmappedKeyedArrayPrependHints
                  ? [
                      t.importSpecifier(
                        keyedArrayPrependIdentifier(),
                        t.identifier(
                          hasKeyedArrayStructuralPrependHints
                            ? "createCompilerKeyedArrayStructuralPrepend"
                            : "createCompilerKeyedArrayPrepend",
                        ),
                      ),
                    ]
                  : []),
                ...(optimizationCounts.keyedArrayPositionHints >
                compilerUsage.keyedArrayBatchInsertHints +
                  compilerUsage.keyedArrayWindowReplaceHints
                  ? [
                      t.importSpecifier(
                        keyedArrayPositionIdentifier(),
                        t.identifier("createCompilerKeyedArrayPositionUpdate"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayBatchInsertHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayBatchInsertIdentifier(),
                        t.identifier("createCompilerKeyedArrayBatchInsert"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayWindowReplaceHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayWindowReplaceIdentifier(),
                        t.identifier("createCompilerKeyedArrayWindowReplace"),
                      ),
                    ]
                  : []),
                ...(optimizationCounts.keyedArrayReorderHints >
                compilerUsage.keyedArrayStructuralReorderHints +
                  compilerUsage.keyedArrayMapReorderHints
                  ? [
                      t.importSpecifier(
                        keyedArrayReorderIdentifier(),
                        t.identifier("createCompilerKeyedArrayReorder"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayStructuralReorderHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayStructuralReorderIdentifier(),
                        t.identifier("createCompilerKeyedArrayStructuralReorder"),
                      ),
                    ]
                  : []),
                ...(optimizationCounts.keyedArraySortHints >
                compilerUsage.keyedArrayStructuralSortHints + compilerUsage.keyedArrayMapSortHints
                  ? [
                      t.importSpecifier(
                        keyedArraySortIdentifier(),
                        t.identifier("createCompilerKeyedArraySort"),
                      ),
                    ]
                  : []),
                ...(compilerUsage.keyedArrayStructuralSortHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArrayStructuralSortIdentifier(),
                        t.identifier("createCompilerKeyedArrayStructuralSort"),
                      ),
                    ]
                  : []),
                ...(optimizationCounts.keyedArrayRollingWindowHints >
                compilerUsage.keyedArrayMappedRollingWindowHints +
                  compilerUsage.keyedArrayStructuralRollingWindowHints
                  ? [
                      t.importSpecifier(
                        keyedArrayRollingWindowIdentifier(),
                        t.identifier("createCompilerKeyedArrayRollingWindow"),
                      ),
                    ]
                  : []),
                ...(optimizationCounts.keyedArraySliceHints > 0 ||
                optimizationCounts.keyedArrayRollingWindowHints > 0
                  ? [
                      t.importSpecifier(
                        keyedArraySliceIdentifier(),
                        t.identifier("createCompilerKeyedArraySlice"),
                      ),
                    ]
                  : []),
                ...(optimizationCounts.keyedCollectionUpdateHints > 0
                  ? [
                      t.importSpecifier(
                        keyedCollectionUpdateIdentifier(),
                        t.identifier("createCompilerKeyedCollectionUpdate"),
                      ),
                      t.importSpecifier(
                        keyedCollectionMutationIdentifier(),
                        t.identifier("applyCompilerKeyedCollectionMutation"),
                      ),
                    ]
                  : []),
                ...[...usedRuntimeFeatures]
                  .sort()
                  .map((feature) =>
                    t.importSpecifier(
                      t.cloneNode(runtimeFeatureIdentifiers.get(feature)!),
                      t.identifier(COMPILER_RUNTIME_FEATURE_EXPORTS[feature]),
                    ),
                  ),
              ],
              t.stringLiteral("@farm.js/react/compiler-runtime"),
            ),
          );
        }
      },
    },
  });

  const result = await transformAsync(code, {
    filename: id,
    sourceType: "module",
    ast: false,
    code: true,
    sourceMaps: true,
    sourceFileName: id,
    configFile: false,
    babelrc: false,
    parserOpts: {
      plugins: ["jsx", "typescript"],
    },
    generatorOpts: {
      comments: true,
      compact: false,
    },
    plugins: [plugin],
  });

  return {
    code: result?.code || code,
    map: result?.map || null,
    compiled,
    diagnostics,
    optimizations: optimizationCounts,
  };
}
