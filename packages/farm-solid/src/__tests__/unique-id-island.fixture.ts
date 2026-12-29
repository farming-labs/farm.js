/**
 * Server HTML for an island whose root component calls `createUniqueId()`
 * before its first element. renderer.test.ts asserts the server renderer
 * produces it; client-island.test.tsx hydrates it.
 */
export const UNIQUE_ID_ISLAND_HTML =
  '<div data-hk="10" id="__farm_page__" data-farm-island="page" data-farm-solid-render-id="0">' +
  '<button data-hk="01" type="button" id="00">count: <!--$-->0<!--/--></button></div>';

/**
 * The same island as the page of a server-only layout that reads a resource.
 * The layout keeps its hydration keys, but its resource is not serialized, so
 * the document carries no hydration script.
 */
export const SERVER_LAYOUT_ISLAND_HTML =
  '<section data-hk="01"><p>a@example.com</p><div data-hk="030" id="__farm_page__" data-farm-segment="page" data-farm-client="true" data-farm-island="page" data-farm-solid-render-id="02">' +
  '<button data-hk="021" type="button" id="020">count: <!--$-->0<!--/--></button></div></section>';

/**
 * A page made of elements, which stays server HTML, in a layout that hydrates. To the layout, the
 * page is one id and the element around it the next.
 */
export const ELEMENT_PAGE_LAYOUT_HTML =
  '<div data-hk="10" data-farm-layout-boundary="true" data-farm-layout-pattern="/" ><section data-hk="00"><b>Menu</b><!--$-->' +
  '<div data-hk="020" id="__farm_page__" data-farm-segment="page" data-farm-client="false" data-farm-layout-client="true" data-farm-island="page" data-farm-solid-render-id="01">' +
  '<main data-hk="0120" ><h1 data-hk="0100" >404</h1><p data-hk="0110" >Not found</p></main></div><!--/--></section></div>';

/**
 * Server HTML for a root render whose outermost element is its eleventh host
 * element. Farm's Solid runtime creates children before their parent, so the
 * outermost key is `a100`: Solid writes counts from 10 as a letter that says
 * how many digits follow, then the digits.
 */
export const ROOT_RENDER_HTML =
  '<div data-hk="a100" id="root" >' +
  Array.from({ length: 10 }, (_, index) => `<span data-hk="${index}0" >${index}</span>`).join("") +
  "</div>";

/**
 * What Solid streams for content that arrives late, with more late content inside it, without the
 * scripts. renderer.test.ts asserts it; client-island.test.tsx puts the content into place.
 */
export const LATE_CONTENT_HTML =
  '<main data-hk="20" ><template id="pl-000"></template><i>Loading outer</i><!--pl-000--><p data-hk="10" >After</p></main>' +
  '<template id="000"><b>outer</b><template id="pl-000010"></template><i>Loading inner</i><!--pl-000010--></template>' +
  '<template id="000010"><b>inner</b></template>';

/** The function Solid streams once, and calls with each late content's key to put it into place. */
export const LATE_CONTENT_SCRIPT = `function $df(e,n,o,t){if(n=document.getElementById(e),o=document.getElementById("pl-"+e)){for(;o&&8!==o.nodeType&&o.nodeValue!=="pl-"+e;)t=o.nextSibling,o.remove(),o=t;_$HY.done?o.remove():o.replaceWith(n.content)}n.remove(),_$HY.fe(e)}`;
