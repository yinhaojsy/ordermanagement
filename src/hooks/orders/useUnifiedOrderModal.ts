import { useState, useEffect, useCallback, useRef, useLayoutEffect, type FormEvent } from "react";
import {
  useCommitOrderMutation,
  useGetOrderDetailsQuery,
  useGetCustomerFundingBalancesQuery,
  useGetCustomerLedgerBalanceQuery,
} from "../../services/api";
import type { Account, AuthResponse, Currency, ReceiptFundedFrom, Tag } from "../../types";
import { ORDER_RECEIPT_PAYMENT_TOLERANCE } from "../../utils/orders/orderAmountTolerance";
import {
  orderUsesCustomerFunding,
  validateCofBalancesBeforeComplete,
} from "../../utils/orders/cofBalanceValidation";
import { canCompleteOrConfirmOrders } from "../../utils/orderPermissions";

export type UnifiedLineKind = "receipt" | "payment" | "profit" | "service_charge";

export type OrderModalMode = "exchange" | "ledger_swap";

export type ResolvedServiceChargeLine = {
  id?: number;
  amount: number;
  currencyCode: string;
  accountId?: number;
  fundedFrom: ReceiptFundedFrom;
};

export type UnifiedLine = {
  localId: string;
  kind: UnifiedLineKind;
  amount: string;
  accountId: string;
  fundedFrom?: ReceiptFundedFrom;
  file: File | null;
  serverImagePath?: string;
  serverReceiptId?: number;
  serverPaymentId?: number;
  serverServiceChargeId?: number;
  serviceChargeMode?: "fixed" | "percentage";
  serviceChargePercent?: string;
  /** Currency selected for this service charge (free choice, not restricted to the pair) */
  serviceChargeCurrency?: string;
};

function newLine(kind: UnifiedLineKind, orderMode: OrderModalMode = "exchange"): UnifiedLine {
  const fundedFrom: ReceiptFundedFrom | undefined =
    kind === "receipt" || kind === "payment" || kind === "service_charge"
      ? orderMode === "ledger_swap" && (kind === "receipt" || kind === "payment")
        ? "customer_balance"
        : "cash"
      : undefined;
  return {
    localId: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    kind,
    amount: "",
    accountId: "",
    fundedFrom,
    file: null,
    ...(kind === "service_charge" ? { serviceChargeMode: "fixed" as const, serviceChargePercent: "", serviceChargeCurrency: "" } : {}),
  };
}

function applyOrderModeToLine(line: UnifiedLine, orderMode: OrderModalMode): UnifiedLine {
  if (orderMode !== "ledger_swap") return line;
  if (line.kind === "receipt" || line.kind === "payment") {
    return { ...line, fundedFrom: "customer_balance", accountId: "" };
  }
  return line;
}

function existingLineId(id: unknown): number | undefined {
  const n = typeof id === "number" ? id : typeof id === "string" && id.trim() !== "" ? Number(id) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function lineHasStoredImage(line: UnifiedLine): boolean {
  const path = line.serverImagePath;
  return Boolean(path && path !== "OTC_NO_IMAGE");
}

function existingFundingLineId(line: UnifiedLine): number | undefined {
  if (line.kind === "receipt") return existingLineId(line.serverReceiptId);
  if (line.kind === "payment") return existingLineId(line.serverPaymentId);
  return undefined;
}

function editSaveBlockReason(editingOrderId: number | null, editLinesReady: boolean, lines: UnifiedLine[]): string | null {
  if (editingOrderId && !editLinesReady) return "Order details are still loading.";
  for (const line of lines) {
    if (line.kind !== "receipt" && line.kind !== "payment") continue;
    const existingId = existingFundingLineId(line);
    if (existingId && (Number(line.amount) || 0) <= 0) {
      return "An existing receipt or payment line has no amount. Enter the amount, or remove the line to delete it.";
    }
    if (lineHasStoredImage(line) && !existingId) {
      return "This order is still loading its saved lines. Wait a moment and try again.";
    }
  }
  return null;
}

function toDatetimeLocal(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

export function useUnifiedOrderModal(
  currencies: Currency[],
  accounts: Account[],
  authUser: AuthResponse | null,
  customers: { id: number; name: string }[] = [],
) {
  const [isOpen, setIsOpen] = useState(false);
  const [editingOrderId, setEditingOrderId] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [editLinesReady, setEditLinesReady] = useState(true);
  const isSubmittingRef = useRef(false);
  const hydratedOrderIdRef = useRef<number | null>(null);

  const [customerName, setCustomerName] = useState("");
  const [fromCurrency, setFromCurrency] = useState("");
  const [toCurrency, setToCurrency] = useState("");
  const [amountBuy, setAmountBuy] = useState("");
  const [amountSell, setAmountSell] = useState("");
  const [rate, setRate] = useState("");
  const [handlerId, setHandlerId] = useState("");
  const [lines, setLines] = useState<UnifiedLine[]>([newLine("receipt"), newLine("payment")]);
  const [remarks, setRemarks] = useState("");
  const [showRemarks, setShowRemarks] = useState(false);
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [orderDate, setOrderDate] = useState(() => toDatetimeLocal(new Date()));
  const [orderMode, setOrderMode] = useState<OrderModalMode>("exchange");
  const isLedgerSwap = orderMode === "ledger_swap";
  const amountsRef = useRef({ amountBuy, amountSell, rate, fromCurrency, toCurrency });
  amountsRef.current = { amountBuy, amountSell, rate, fromCurrency, toCurrency };

  const { data: orderDetails } = useGetOrderDetailsQuery(editingOrderId || 0, {
    skip: !editingOrderId,
  });

  const selectedCustomerId = (() => {
    if (editingOrderId && orderDetails?.order?.customerId) {
      return orderDetails.order.customerId;
    }
    const match = customers.find(
      (c) => c.name.toLowerCase() === customerName.trim().toLowerCase(),
    );
    return match?.id ?? null;
  })();

  const { data: prepaidBalance } = useGetCustomerLedgerBalanceQuery(
    { customerId: selectedCustomerId!, currencyCode: fromCurrency },
    { skip: !selectedCustomerId || !fromCurrency },
  );

  const { data: advanceBalance } = useGetCustomerLedgerBalanceQuery(
    { customerId: selectedCustomerId!, currencyCode: toCurrency },
    { skip: !selectedCustomerId || !toCurrency },
  );

  const { data: fundingBalances, isFetching: fundingSummaryLoading } =
    useGetCustomerFundingBalancesQuery(selectedCustomerId!, {
      skip: !selectedCustomerId,
    });
  const fundingSummary = (fundingBalances?.currencies ?? []).filter(
    (c) => c.allocatable >= 0.005 || c.allocatableAdvance >= 0.005,
  );

  const [commitOrder] = useCommitOrderMutation();

  const getBaseCurrency = useCallback(
    (from: string, to: string): boolean | null => {
      const fromC = currencies.find((c) => c.code === from);
      const toC = currencies.find((c) => c.code === to);
      if (!fromC || !toC) return null;
      const fromRate =
        fromC.conversionRateBuy ?? fromC.baseRateBuy ?? fromC.baseRateSell ?? fromC.conversionRateSell;
      const toRate =
        toC.conversionRateBuy ?? toC.baseRateBuy ?? toC.baseRateSell ?? toC.conversionRateSell;
      const fromIs = typeof fromRate === "number" ? fromRate <= 1 : from === "USDT";
      const toIs = typeof toRate === "number" ? toRate <= 1 : to === "USDT";
      if (fromIs !== toIs) return fromIs;
      if (typeof fromRate === "number" && typeof toRate === "number" && fromRate !== toRate) {
        return fromRate < toRate;
      }
      return true;
    },
    [currencies],
  );

  /** Same rules as OtcOrderModal: baseIsFrom → sell = buy×rate, else sell = buy/rate */
  const computeSellFromBuyStr = useCallback(
    (buyStr: string, rateStr: string): string | null => {
      if (!buyStr || !rateStr || !fromCurrency || !toCurrency) return null;
      const r = Number(rateStr);
      const buy = Number(buyStr);
      if (Number.isNaN(r) || r <= 0 || Number.isNaN(buy)) return null;
      const baseIsFrom = getBaseCurrency(fromCurrency, toCurrency);
      let sell: number;
      if (baseIsFrom === true) {
        sell = buy * r;
      } else if (baseIsFrom === false) {
        sell = buy / r;
      } else {
        sell = buy * r;
      }
      return sell.toFixed(4);
    },
    [fromCurrency, toCurrency, getBaseCurrency],
  );

  const computeBuyFromSellStr = useCallback(
    (sellStr: string, rateStr: string): string | null => {
      if (!sellStr || !rateStr || !fromCurrency || !toCurrency) return null;
      const r = Number(rateStr);
      const sell = Number(sellStr);
      if (Number.isNaN(r) || r <= 0 || Number.isNaN(sell)) return null;
      const baseIsFrom = getBaseCurrency(fromCurrency, toCurrency);
      let buy: number;
      if (baseIsFrom === true) {
        buy = sell / r;
      } else if (baseIsFrom === false) {
        buy = sell * r;
      } else {
        buy = sell / r;
      }
      return buy.toFixed(4);
    },
    [fromCurrency, toCurrency, getBaseCurrency],
  );

  const handleAmountBuyChange = useCallback(
    (value: string) => {
      setAmountBuy(value);
      if (value && rate && fromCurrency && toCurrency) {
        const next = computeSellFromBuyStr(value, rate);
        if (next != null) setAmountSell(next);
      }
    },
    [rate, fromCurrency, toCurrency, computeSellFromBuyStr],
  );

  const handleAmountSellChange = useCallback(
    (value: string) => {
      setAmountSell(value);
      if (value && rate && fromCurrency && toCurrency) {
        const next = computeBuyFromSellStr(value, rate);
        if (next != null) setAmountBuy(next);
      }
    },
    [rate, fromCurrency, toCurrency, computeBuyFromSellStr],
  );

  const handleRateChange = useCallback((value: string) => {
    setRate(value);
  }, []);

  // When pair or rate changes, refresh the derived side (same as OTC) without tying to every keystroke on amounts
  useLayoutEffect(() => {
    if (!isOpen || !fromCurrency || !toCurrency) return;
    const { amountBuy: b, amountSell: s, rate: rt } = amountsRef.current;
    const r = Number(rt);
    if (Number.isNaN(r) || r <= 0) return;
    const buyTrim = b.trim();
    const sellTrim = s.trim();
    if (buyTrim) {
      const next = computeSellFromBuyStr(buyTrim, rt);
      if (next != null) setAmountSell(next);
    } else if (sellTrim) {
      const next = computeBuyFromSellStr(sellTrim, rt);
      if (next != null) setAmountBuy(next);
    }
  }, [
    isOpen,
    fromCurrency,
    toCurrency,
    rate,
    computeSellFromBuyStr,
    computeBuyFromSellStr,
  ]);

  /** Set amounts on the first receipt and first payment rows from buy/sell totals. */
  const fillReceiptPaymentFromTotals = useCallback(() => {
    const buy = amountBuy.trim();
    const sell = amountSell.trim();
    if (!buy || !sell || Number(buy) <= 0 || Number(sell) <= 0) return;
    const allocatable = isLedgerSwap ? prepaidBalance?.allocatable : null;
    let receiptAmount = buy;
    if (allocatable != null && allocatable > 0 && Number(buy) > allocatable) {
      receiptAmount = String(allocatable);
    }
    setLines((prev) => {
      let receiptDone = false;
      let paymentDone = false;
      return prev.map((line) => {
        if (line.kind === "receipt" && !receiptDone) {
          receiptDone = true;
          return { ...line, amount: receiptAmount };
        }
        if (line.kind === "payment" && !paymentDone) {
          paymentDone = true;
          return { ...line, amount: sell };
        }
        return line;
      });
    });
  }, [amountBuy, amountSell, isLedgerSwap, prepaidBalance?.allocatable]);

  const resetForm = useCallback(() => {
    setCustomerName("");
    setFromCurrency("");
    setToCurrency("");
    setAmountBuy("");
    setAmountSell("");
    setRate("");
    setHandlerId("");
    setOrderMode("exchange");
    setLines([newLine("receipt"), newLine("payment")]);
    setRemarks("");
    setShowRemarks(false);
    setSelectedTagIds([]);
    setShowTagPicker(false);
    setOrderDate(toDatetimeLocal(new Date()));
    hydratedOrderIdRef.current = null;
    setEditLinesReady(true);
  }, []);

  const closeModal = useCallback(() => {
    resetForm();
    setIsOpen(false);
    setEditingOrderId(null);
    isSubmittingRef.current = false;
    setIsSaving(false);
  }, [resetForm]);

  useEffect(() => {
    if (!editingOrderId || !orderDetails?.order) return;
    if (Number(orderDetails.order.id) !== Number(editingOrderId)) return;
    if (hydratedOrderIdRef.current === editingOrderId) return;
    const order = orderDetails.order;
    setCustomerName(order.customerName || "");
    setFromCurrency(order.fromCurrency);
    setToCurrency(order.toCurrency);
    setAmountBuy(String(order.amountBuy));
    setAmountSell(String(order.amountSell));
    setRate(String(order.rate));
    setHandlerId((order as { handlerId?: number | null }).handlerId ? String((order as { handlerId?: number | null }).handlerId) : "");
    setOrderMode(order.orderMode === "ledger_swap" ? "ledger_swap" : "exchange");
    const nextLines: UnifiedLine[] = [];
    for (const r of orderDetails.receipts || []) {
      nextLines.push({
        localId: `r-${r.id}`,
        kind: "receipt",
        amount: String(r.amount ?? ""),
        accountId: r.accountId ? String(r.accountId) : "",
        fundedFrom: r.fundedFrom === "customer_balance" ? "customer_balance" : "cash",
        file: null,
        serverImagePath: r.imagePath,
        serverReceiptId: existingLineId(r.id),
      });
    }
    for (const p of orderDetails.payments || []) {
      nextLines.push({
        localId: `p-${p.id}`,
        kind: "payment",
        amount: String(p.amount ?? ""),
        accountId: p.accountId ? String(p.accountId) : "",
        fundedFrom: p.fundedFrom === "customer_balance" ? "customer_balance" : "cash",
        file: null,
        serverImagePath: p.imagePath,
        serverPaymentId: existingLineId(p.id),
      });
    }
    const scs = orderDetails.serviceCharges || [];
    for (const sc of scs) {
      nextLines.push({
        localId: `sc-${sc.id}`,
        kind: "service_charge",
        amount: String(sc.amount ?? ""),
        accountId: sc.accountId ? String(sc.accountId) : "",
        file: null,
        serviceChargeMode: "fixed",
        serviceChargePercent: "",
        serviceChargeCurrency: sc.currencyCode || "",
        fundedFrom: sc.fundedFrom === "customer_balance" ? "customer_balance" : "cash",
        serverServiceChargeId: existingLineId(sc.id),
      });
    }
    if (nextLines.length === 0) {
      nextLines.push(newLine("receipt"), newLine("payment"));
    }
    setLines(nextLines);
    const rm = (order as { remarks?: string | null }).remarks;
    if (rm && rm.trim()) {
      setRemarks(rm);
      setShowRemarks(true);
    } else {
      setRemarks("");
      setShowRemarks(false);
    }
    const tagList = (order as { tags?: Tag[] }).tags;
    if (tagList && Array.isArray(tagList) && tagList.length > 0) {
      setSelectedTagIds(tagList.map((x) => x.id));
      setShowTagPicker(true);
    } else {
      setSelectedTagIds([]);
      setShowTagPicker(false);
    }
    const existingDate = (order as { orderDate?: string | null; createdAt?: string | null }).orderDate
      || (order as { createdAt?: string | null }).createdAt;
    if (existingDate) {
      try {
        setOrderDate(toDatetimeLocal(new Date(existingDate)));
      } catch {
        setOrderDate(toDatetimeLocal(new Date()));
      }
    }
    hydratedOrderIdRef.current = editingOrderId;
    setEditLinesReady(true);
  }, [editingOrderId, orderDetails]);

  const addLineRow = useCallback(
    (kind: UnifiedLineKind) => {
      setLines((prev) => [...prev, newLine(kind, orderMode)]);
    },
    [orderMode],
  );

  const addPresetServiceCharge = useCallback((amount: string) => {
    setLines((prev) => [...prev, { ...newLine("service_charge"), amount }]);
  }, []);

  const setOrderModeAndSyncLines = useCallback((mode: OrderModalMode) => {
    setOrderMode(mode);
    setLines((prev) =>
      prev.map((line) => {
        if (mode === "ledger_swap" && (line.kind === "receipt" || line.kind === "payment")) {
          return { ...line, fundedFrom: "customer_balance", accountId: "" };
        }
        if (mode === "exchange" && (line.kind === "receipt" || line.kind === "payment")) {
          return { ...line, fundedFrom: "cash", accountId: "" };
        }
        return line;
      }),
    );
  }, []);

  const buildPayload = useCallback(() => {
    const rawReceiptLines = lines.filter((l) => l.kind === "receipt");
    const rawPaymentLines = lines.filter((l) => l.kind === "payment");
    const receiptLines = rawReceiptLines.map((l) => applyOrderModeToLine(l, orderMode));
    const paymentLines = rawPaymentLines.map((l) => applyOrderModeToLine(l, orderMode));
    const scLines = lines.filter((l) => l.kind === "service_charge");
    const firstReceiptAcc = receiptLines.find(
      (l) => l.accountId && (l.fundedFrom ?? "cash") === "cash",
    )?.accountId;
    const firstPayAcc = paymentLines.find(
      (l) => l.accountId && (l.fundedFrom ?? "cash") === "cash",
    )?.accountId;
    const payload: Record<string, unknown> = {
      fromCurrency,
      toCurrency,
      amountBuy: Number(amountBuy || 0),
      amountSell: Number(amountSell || 0),
      rate: Number(rate || 1),
      handlerId: handlerId ? Number(handlerId) : null,
      buyAccountId: isLedgerSwap ? undefined : firstReceiptAcc ? Number(firstReceiptAcc) : undefined,
      sellAccountId: isLedgerSwap ? undefined : firstPayAcc ? Number(firstPayAcc) : undefined,
      orderMode,
      remarks: showRemarks && remarks.trim() ? remarks.trim() : null,
      orderDate: orderDate ? new Date(orderDate).toISOString() : new Date().toISOString(),
      tagIds: selectedTagIds,
    };

    // Resolve service charge amounts (percentage → fixed)
    const resolvedScLines: ResolvedServiceChargeLine[] = [];
    for (const scLine of scLines) {
      const fundedFrom = scLine.fundedFrom ?? "cash";
      const currencyCode = scLine.serviceChargeCurrency;
      if (!currencyCode) continue;
      if (fundedFrom === "cash" && !scLine.accountId) continue;

      let resolvedAmount: number;
      if (scLine.serviceChargeMode === "percentage" && scLine.serviceChargePercent) {
        const pct = Number(scLine.serviceChargePercent);
        const base =
          currencyCode === fromCurrency
            ? Number(amountBuy || 0)
            : Number(amountSell || 0);
        resolvedAmount = (pct / 100) * base;
      } else {
        resolvedAmount = Number(scLine.amount || 0);
      }
      if (!resolvedAmount || resolvedAmount === 0) continue;

      resolvedScLines.push({
        id: scLine.serverServiceChargeId,
        amount: resolvedAmount,
        currencyCode,
        accountId: fundedFrom === "cash" ? Number(scLine.accountId) : undefined,
        fundedFrom,
      });
    }

    return { payload, receiptLines, paymentLines, resolvedScLines };
  }, [
    lines,
    fromCurrency,
    toCurrency,
    amountBuy,
    amountSell,
    rate,
    handlerId,
    remarks,
    showRemarks,
    accounts,
    orderDate,
    selectedTagIds,
    orderMode,
    isLedgerSwap,
  ]);

  const toCommitRequest = (status: "saved" | "completed") => {
    const { payload, receiptLines, paymentLines, resolvedScLines } = buildPayload();
    const receipts = receiptLines.flatMap((line) => {
      const amount = Number(line.amount) || 0;
      if (amount <= 0) return [];
      return [
        {
          id: existingLineId(line.serverReceiptId),
          amount,
          accountId: line.accountId ? Number(line.accountId) : undefined,
          fundedFrom: line.fundedFrom ?? "cash",
          fileKey: line.file ? line.localId : undefined,
        },
      ];
    });
    const payments = paymentLines.flatMap((line) => {
      const amount = Number(line.amount) || 0;
      if (amount <= 0) return [];
      return [
        {
          id: existingLineId(line.serverPaymentId),
          amount,
          accountId: line.accountId ? Number(line.accountId) : undefined,
          fundedFrom: line.fundedFrom ?? "cash",
          fileKey: line.file ? line.localId : undefined,
        },
      ];
    });
    const body = {
      id: editingOrderId ?? undefined,
      customerId: selectedCustomerId ?? undefined,
      customerName: customerName.trim(),
      fromCurrency: payload.fromCurrency,
      toCurrency: payload.toCurrency,
      amountBuy: payload.amountBuy,
      amountSell: payload.amountSell,
      rate: payload.rate,
      handlerId: payload.handlerId,
      orderMode: payload.orderMode,
      remarks: payload.remarks,
      orderDate: payload.orderDate,
      tagIds: payload.tagIds,
      status,
      receipts,
      payments,
      serviceCharges: resolvedScLines.map((sc) => ({
        id: sc.id,
        amount: sc.amount,
        currencyCode: sc.currencyCode,
        accountId: sc.accountId,
        fundedFrom: sc.fundedFrom,
      })),
    };
    const files = [...receiptLines, ...paymentLines].filter((line) => line.file);
    if (files.length === 0) return body;
    const form = new FormData();
    form.append("payload", JSON.stringify(body));
    for (const line of files) {
      if (line.file) form.append(`file:${line.localId}`, line.file);
    }
    return form;
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (isSaving || isSubmittingRef.current) return;
    const editBlock = editSaveBlockReason(editingOrderId, editLinesReady, lines);
    if (editBlock) {
      alert(editBlock);
      return;
    }
    if (editingOrderId && orderDetails?.order?.status === "completed") {
      alert("This order is already completed. Use Complete order to save changes.");
      return;
    }
    if (!customerName.trim() || !fromCurrency || !toCurrency) {
      alert("Customer name and currency pair are required.");
      return;
    }
    isSubmittingRef.current = true;
    setIsSaving(true);
    try {
      await commitOrder(toCommitRequest("saved")).unwrap();
      closeModal();
    } catch (err: any) {
      console.error(err);
      alert(err?.data?.message || err?.message || "Failed to save order");
    } finally {
      isSubmittingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleComplete = async (e: FormEvent) => {
    e.preventDefault();
    if (isSaving || isSubmittingRef.current) return;
    if (!canCompleteOrConfirmOrders(authUser)) {
      alert("This role can save orders, but completing or confirming them requires approval.");
      return;
    }
    const editBlock = editSaveBlockReason(editingOrderId, editLinesReady, lines);
    if (editBlock) {
      alert(editBlock);
      return;
    }
    if (!customerName.trim() || !fromCurrency || !toCurrency) {
      alert("Customer name and currency pair are required.");
      return;
    }
    if (isLedgerSwap && !selectedCustomerId) {
      alert("Customer is required for ledger swap orders.");
      return;
    }
    const { receiptLines, paymentLines, resolvedScLines } = buildPayload();
    const hasCofUsage = orderUsesCustomerFunding({
      receiptLines: receiptLines.map((l) => ({
        amount: Number(l.amount) || 0,
        fundedFrom: (l.fundedFrom ?? "cash") as "cash" | "customer_balance",
      })),
      paymentLines: paymentLines.map((l) => ({
        amount: Number(l.amount) || 0,
        fundedFrom: (l.fundedFrom ?? "cash") as "cash" | "customer_balance",
      })),
      scLines: resolvedScLines,
    });
    if (hasCofUsage && !selectedCustomerId) {
      alert("Customer is required to use prepaid balance or customer advance.");
      return;
    }
    const hasValidReceiptLine = receiptLines.some((l) => {
      const amt = Number(l.amount) || 0;
      if (amt <= 0) return false;
      const funded = l.fundedFrom ?? "cash";
      return funded === "customer_balance" || !!l.accountId;
    });
    const hasValidPaymentLine = paymentLines.some((l) => {
      const amt = Number(l.amount) || 0;
      if (amt <= 0) return false;
      const funded = l.fundedFrom ?? "cash";
      return funded === "customer_balance" || !!l.accountId;
    });
    if (!hasValidReceiptLine) {
      alert("At least one receipt line must have an amount and either a company account or prepaid balance.");
      return;
    }
    if (!hasValidPaymentLine) {
      alert(
        isLedgerSwap
          ? "At least one payment line with amount is required."
          : "At least one payment line must have an amount and either a company account or customer advance (Bal).",
      );
      return;
    }

    if (!isLedgerSwap) {
    const partialReceiptLines = receiptLines.filter((l) => {
      const hasAmount = (Number(l.amount) || 0) > 0;
      if (!hasAmount) return false;
      const funded = l.fundedFrom ?? "cash";
      if (funded === "customer_balance") return false;
      return !l.accountId;
    });
    if (partialReceiptLines.length > 0) {
      alert("Cash receipt lines need a company account.");
      return;
    }

    const partialPaymentLines = paymentLines.filter((l) => {
      const hasAmount = (Number(l.amount) || 0) > 0;
      if (!hasAmount) return false;
      const funded = l.fundedFrom ?? "cash";
      if (funded === "customer_balance") return false;
      return !l.accountId;
    });
    if (partialPaymentLines.length > 0) {
      alert("Cash payment lines need a company account.");
      return;
    }
    }

    const receiptTotal = receiptLines.reduce((s, l) => s + (Number(l.amount) || 0), 0);
    const paymentTotal = paymentLines.reduce((s, l) => s + (Number(l.amount) || 0), 0);
    const buy = Number(amountBuy || 0);
    const sell = Number(amountSell || 0);
    if (Math.abs(receiptTotal - buy) > ORDER_RECEIPT_PAYMENT_TOLERANCE) {
      alert(`Receipt total (${receiptTotal.toFixed(2)}) must match Amount Buy (${buy.toFixed(2)})`);
      return;
    }
    if (Math.abs(paymentTotal - sell) > ORDER_RECEIPT_PAYMENT_TOLERANCE) {
      alert(`Payment total (${paymentTotal.toFixed(2)}) must match Amount Sell (${sell.toFixed(2)})`);
      return;
    }
    const badR = isLedgerSwap
      ? []
      : receiptLines.filter((l) => {
          const amt = Number(l.amount) || 0;
          if (amt <= 0) return false;
          return (l.fundedFrom ?? "cash") === "cash" && !l.accountId;
        });
    if (badR.length) {
      alert("Each cash receipt line needs a company account.");
      return;
    }
    const badP = isLedgerSwap
      ? []
      : paymentLines.filter((l) => {
          const amt = Number(l.amount) || 0;
          if (amt <= 0) return false;
          return (l.fundedFrom ?? "cash") === "cash" && !l.accountId;
        });
    if (badP.length) {
      alert("Each cash payment line needs a company account.");
      return;
    }

    const cofError = validateCofBalancesBeforeComplete({
      receiptLines: receiptLines.map((l) => ({
        amount: Number(l.amount) || 0,
        fundedFrom: (l.fundedFrom ?? "cash") as "cash" | "customer_balance",
      })),
      paymentLines: paymentLines.map((l) => ({
        amount: Number(l.amount) || 0,
        fundedFrom: (l.fundedFrom ?? "cash") as "cash" | "customer_balance",
      })),
      scLines: resolvedScLines,
      fromCurrency,
      toCurrency,
      isLedgerSwap,
      fundingCurrencies: fundingBalances?.currencies ?? [],
    });
    if (cofError) {
      alert(cofError);
      return;
    }

    isSubmittingRef.current = true;
    setIsSaving(true);
    try {
      await commitOrder(toCommitRequest("completed")).unwrap();
      closeModal();
    } catch (err: any) {
      console.error(err);
      alert(err?.data?.message || err?.message || "Failed to complete order");
    } finally {
      isSubmittingRef.current = false;
      setIsSaving(false);
    }
  };

  const openNew = useCallback(
    (mode: OrderModalMode = "exchange") => {
      resetForm();
      setOrderMode(mode);
      if (mode === "ledger_swap") {
        setLines([newLine("receipt", "ledger_swap"), newLine("payment", "ledger_swap")]);
      }
      setEditingOrderId(null);
      setIsOpen(true);
    },
    [resetForm],
  );

  const openEdit = useCallback((orderId: number) => {
    resetForm();
    setEditLinesReady(false);
    setEditingOrderId(orderId);
    setIsOpen(true);
  }, [resetForm]);

  return {
    isOpen,
    setIsOpen,
    editingOrderId,
    setEditingOrderId,
    isSaving,
    editLinesReady,
    customerName,
    setCustomerName,
    fromCurrency,
    setFromCurrency,
    toCurrency,
    setToCurrency,
    amountBuy,
    setAmountBuy,
    amountSell,
    setAmountSell,
    rate,
    setRate,
    handlerId,
    setHandlerId,
    lines,
    setLines,
    remarks,
    setRemarks,
    showRemarks,
    setShowRemarks,
    selectedTagIds,
    setSelectedTagIds,
    showTagPicker,
    setShowTagPicker,
    orderDate,
    setOrderDate,
    orderDetails,
    selectedCustomerId,
    prepaidBalance,
    advanceBalance,
    fundingSummary,
    fundingSummaryLoading,
    closeModal,
    openNew,
    openEdit,
    handleSave,
    handleComplete,
    addLineRow,
    addPresetServiceCharge,
    fillReceiptPaymentFromTotals,
    handleAmountBuyChange,
    handleAmountSellChange,
    handleRateChange,
    getBaseCurrency,
    orderMode,
    setOrderMode: setOrderModeAndSyncLines,
    isLedgerSwap,
  };
}
