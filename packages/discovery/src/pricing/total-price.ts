import { addMoney } from "@pricewatch/shared";
import type { ShippingResolution } from "./shipping-calculator.js";

export interface TotalPrice {
  productPrice: string;
  /** null = UNKNOWN shipping. */
  shippingCost: string | null;
  extraCosts: string;
  /**
   * productPrice + shipping + mandatory extra costs. When shipping is UNKNOWN this is
   * the known part only and `complete` is false: such a total must not confirm an alert.
   */
  totalPrice: string;
  complete: boolean;
}

export function computeTotalPrice(
  productPrice: string,
  shipping: ShippingResolution,
  extraCosts = "0.00",
): TotalPrice {
  if (shipping.status === "KNOWN") {
    return {
      productPrice,
      shippingCost: shipping.cost,
      extraCosts: addMoney(extraCosts),
      totalPrice: addMoney(productPrice, shipping.cost, extraCosts),
      complete: true,
    };
  }
  return {
    productPrice,
    shippingCost: null,
    extraCosts: addMoney(extraCosts),
    totalPrice: addMoney(productPrice, extraCosts),
    complete: false,
  };
}
