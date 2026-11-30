import type { Order, OrderStatus } from "../../types";
import { formatDate } from "../format";

/**
 * Get the tone/badge color for an order status
 */
export function getStatusTone(status: OrderStatus): "amber" | "blue" | "emerald" | "rose" | "slate" | "orange" {
  switch (status) {
    case "saved":
      return "amber";
    case "completed":
      return "emerald";
    case "cancelled":
      return "rose";
    default:
      return "slate";
  }
}

function formatCopyAmount(amount: number): string {
  const rounded = Math.round(Math.abs(Number(amount) || 0));
  return rounded.toLocaleString();
}

/** One-line clipboard summary: date, rate, FROM>TO, -from amount, +to amount. */
export function formatOrderCopyText(order: Pick<
  Order,
  "orderDate" | "createdAt" | "rate" | "fromCurrency" | "toCurrency" | "amountBuy" | "amountSell"
>): string {
  const dateSource = order.orderDate || order.createdAt;
  const date = dateSource ? formatDate(dateSource) : "";
  const rate = order.rate == null || Number.isNaN(Number(order.rate)) ? "" : String(order.rate);
  const pair = `${order.fromCurrency}>${order.toCurrency}`;
  const fromAmount = `-${formatCopyAmount(order.amountBuy)} ${order.fromCurrency}`;
  const toAmount = `+${formatCopyAmount(order.amountSell)} ${order.toCurrency}`;
  return [date, rate, pair, fromAmount, toAmount].filter((part) => part !== "").join(" ");
}

