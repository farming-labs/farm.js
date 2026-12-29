<script>
  import {
    ErrorBoundary,
    Fragment,
    Suspense,
    createElement,
    getFarmSvelteChildren,
    getFarmSvelteInnerHtml,
    isFarmFunctionComponent,
    isFarmSvelteElement,
    normalizeFarmSvelteProps,
    renderFarmFunctionComponent,
  } from "../runtime";

  let { element: initialElement } = $props();
  // Raw: a page gets the props it was given, not deep proxies of them. render() replaces them all.
  let element = $state.raw(initialElement);

  export function render(nextElement) {
    element = nextElement;
  }
</script>

{#snippet renderNode(value)}
  {#if Array.isArray(value)}
    {#each value as child}
      {@render renderNode(child)}
    {/each}
  {:else if isFarmSvelteElement(value)}
    {@const type = value.type}
    {@const childNodes = getFarmSvelteChildren(value)}
    {#if type === Fragment || type === Suspense}
      {#each childNodes as child}
        {@render renderNode(child)}
      {/each}
    {:else if type === ErrorBoundary}
      {@const boundaryProps = value.props || {}}
      <svelte:boundary>
        {#each childNodes as child}
          {@render renderNode(child)}
        {/each}
        {#snippet failed(error, reset)}
          {@render renderNode(createElement(boundaryProps.Fallback, {
            ...(boundaryProps.fallbackProps || {}),
            error,
            reset,
          }))}
        {/snippet}
      </svelte:boundary>
    {:else if typeof type === "string"}
      {@const props = normalizeFarmSvelteProps(value)}
      {@const innerHtml = getFarmSvelteInnerHtml(value)}
      {#if innerHtml !== undefined}
        <svelte:element this={type} {...props}>{@html innerHtml}</svelte:element>
      {:else}
        <svelte:element this={type} {...props}>
          {#each childNodes as child}
            {@render renderNode(child)}
          {/each}
        </svelte:element>
      {/if}
    {:else if isFarmFunctionComponent(type)}
      {@render renderNode(renderFarmFunctionComponent(type, value))}
    {:else}
      {@const Component = type}
      {@const props = normalizeFarmSvelteProps(value)}
      {#if childNodes.length > 0}
        <Component {...props}>
          {#each childNodes as child}
            {@render renderNode(child)}
          {/each}
        </Component>
      {:else}
        <Component {...props} />
      {/if}
    {/if}
  {:else if value !== null && value !== undefined && value !== false && value !== true}
    {value}
  {/if}
{/snippet}

{@render renderNode(element)}
