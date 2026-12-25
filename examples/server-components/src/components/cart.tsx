"use client";
import { cart } from "../lib/cart";

export function CartButton() {
  return (
    <button type="button" onClick={() => cart.items.set((items) => items + 1)}>
      {`Items: ${cart.items()}`}
    </button>
  );
}
