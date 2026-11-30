import type { ReferenceRatePairId, ReferenceRatePairKind } from "../types";

export const CONFIG_PAIR_ORDER: ReferenceRatePairId[] = [
  "CNY_USDT",
  "PKR_AED",
  "AED_USDT",
  "HKD_USDT",
  "PKR_USDT",
  "USD_USDT_HK",
  "USD_USDT_INTL",
];

export const DERIVED_PAIR_ORDER: ReferenceRatePairId[] = ["HKD_PKR", "CNY_PKR", "PKR_SWIFT"];

/** One-way 结汇 quotes. PKR first matches the settings section order. */
export const SETTLEMENT_PAIR_ORDER: ReferenceRatePairId[] = ["PKR_CNY_JIEHUI", "USDT_CNY_JIEHUI"];

/**
 * Which published direction each 结汇 rate is adjusted from.
 * USDT>CNY uses markdown on the CNY/USDT buy; PKR>CNY uses markup on the CNY/PKR sell.
 */
export const SETTLEMENT_SOURCE: Record<
  "USDT_CNY_JIEHUI" | "PKR_CNY_JIEHUI",
  { pairId: "CNY_USDT" | "CNY_PKR"; side: "buy" | "sell"; direction: string }
> = {
  USDT_CNY_JIEHUI: { pairId: "CNY_USDT", side: "buy", direction: "USDT>CNY" },
  PKR_CNY_JIEHUI: { pairId: "CNY_PKR", side: "sell", direction: "PKR>CNY" },
};

export const REFERENCE_RATE_PAIR_ORDER: ReferenceRatePairId[] = [
  "CNY_USDT",
  "USDT_CNY_JIEHUI",
  "PKR_AED",
  "AED_USDT",
  "HKD_USDT",
  "PKR_USDT",
  "USD_USDT_HK",
  "USD_USDT_INTL",
  "HKD_PKR",
  "CNY_PKR",
  "PKR_CNY_JIEHUI",
  "PKR_SWIFT",
];

export const REFERENCE_RATE_PAIR_LABELS: Record<ReferenceRatePairId, string> = {
  CNY_USDT: "CNY/USDT",
  PKR_AED: "PKR/AED",
  AED_USDT: "AED/USDT",
  HKD_USDT: "HKD/USDT",
  PKR_USDT: "PKR/USDT",
  USD_USDT_HK: "USD/USDT (HK)",
  USD_USDT_INTL: "USD/USDT (INTL)",
  HKD_PKR: "HKD/PKR",
  CNY_PKR: "CNY/PKR",
  PKR_SWIFT: "PKR/SWIFT",
  USDT_CNY_JIEHUI: "USDT>CNY (结汇)",
  PKR_CNY_JIEHUI: "PKR>CNY (结汇)",
};

export const PAIR_KINDS: Record<ReferenceRatePairId, ReferenceRatePairKind> = {
  CNY_USDT: "standalone",
  PKR_AED: "standalone",
  AED_USDT: "benchmark",
  HKD_USDT: "benchmark",
  PKR_USDT: "chain",
  USD_USDT_HK: "standalone",
  USD_USDT_INTL: "standalone",
  HKD_PKR: "derived",
  CNY_PKR: "derived",
  PKR_SWIFT: "derived",
  USDT_CNY_JIEHUI: "settlement",
  PKR_CNY_JIEHUI: "settlement",
};
