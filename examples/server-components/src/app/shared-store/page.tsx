import { CartButton } from "../../components/cart";
import { cart, cartLimit } from "../../lib/cart";

export default function SharedStorePage() {
  return (
    <section>
      <h1>Shared store</h1>
      <p data-testid="server-read">{`${cart.get("items")} of ${cartLimit}`}</p>
      <CartButton />
    </section>
  );
}
