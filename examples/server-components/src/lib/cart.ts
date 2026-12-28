import { createStore } from "@farm.js/core/client";

// One module for both: the page reads the limit and the first count, the browser keeps the store.
export const cartLimit = 7;
export const cart = createStore({ items: 1 });
