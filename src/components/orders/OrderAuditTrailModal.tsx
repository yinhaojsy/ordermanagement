import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useGetOrderChangesQuery } from "../../services/api";
import type { OrderAuditChange, OrderAuditLine } from "../../types";
import { formatDateTime } from "../../utils/format";

interface OrderAuditTrailModalProps {
  orderId: number;
  onClose: () => void;
}

function formatAmount(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  return amount.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

function isLineList(value: OrderAuditChange["before"]): value is OrderAuditLine[] {
  return Array.isArray(value) && (value.length === 0 || typeof value[0] === "object");
}

function isTagList(value: OrderAuditChange["before"]): value is string[] {
  return Array.isArray(value) && (value.length === 0 || typeof value[0] === "string");
}

function fieldLabel(field: OrderAuditChange["field"], t: (key: string) => string): string {
  switch (field) {
    case "amountBuy":
      return t("orders.auditAmountBuy");
    case "amountSell":
      return t("orders.auditAmountSell");
    case "remarks":
      return t("orders.auditRemarks");
    case "tags":
      return t("orders.auditTags");
    case "receipts":
      return t("orders.auditReceipts");
    case "payments":
      return t("orders.auditPayments");
    case "serviceCharges":
      return t("orders.auditServiceCharges");
    case "buyAccount":
      return t("orders.auditBuyAccount");
    case "sellAccount":
      return t("orders.auditSellAccount");
    default:
      return field;
  }
}

function fundingLabel(
  line: OrderAuditLine,
  field: OrderAuditChange["field"],
  t: (key: string) => string,
): string {
  if (line.fundedFrom === "customer_balance") {
    if (field === "payments") return t("orders.paymentFundedBalanceShort");
    if (field === "serviceCharges") return t("orders.serviceChargeFundedFromBalance");
    return t("orders.receiptFundedBalanceShort");
  }
  return line.accountName || (line.accountId ? `#${line.accountId}` : t("orders.auditEmpty"));
}

function LineList({
  lines,
  currency,
  field,
  t,
}: {
  lines: OrderAuditLine[];
  currency?: string;
  field: OrderAuditChange["field"];
  t: (key: string) => string;
}) {
  if (!lines.length) {
    return <span className="text-slate-400">{t("orders.auditEmpty")}</span>;
  }
  return (
    <ul className="space-y-1">
      {lines.map((line, index) => {
        const lineCurrency = line.currency || currency || "";
        const signed = field === "serviceCharges" && line.amount > 0 ? "+" : "";
        return (
          <li key={`${line.accountId ?? "bal"}-${line.amount}-${index}`}>
            {signed}
            {formatAmount(line.amount)}
            {lineCurrency ? ` ${lineCurrency}` : ""}
            {" · "}
            {fundingLabel(line, field, t)}
          </li>
        );
      })}
    </ul>
  );
}

function ChangeValue({
  change,
  side,
  t,
}: {
  change: OrderAuditChange;
  side: "before" | "after";
  t: (key: string) => string;
}) {
  const value = change[side];
  if (change.field === "receipts" || change.field === "payments" || change.field === "serviceCharges") {
    const lines = isLineList(value) ? value : [];
    return <LineList lines={lines} currency={change.currency} field={change.field} t={t} />;
  }
  if (change.field === "tags") {
    const names = isTagList(value) ? value : [];
    if (!names.length) return <span className="text-slate-400">{t("orders.auditEmpty")}</span>;
    return <span>{names.join(", ")}</span>;
  }
  if (change.field === "remarks") {
    if (value == null || value === "") {
      return <span className="text-slate-400">{t("orders.auditEmpty")}</span>;
    }
    return <span className="whitespace-pre-wrap">{String(value)}</span>;
  }
  if (change.field === "amountBuy" || change.field === "amountSell") {
    const amount = typeof value === "number" ? value : Number(value);
    return (
      <span>
        {formatAmount(amount)}
        {change.currency ? ` ${change.currency}` : ""}
      </span>
    );
  }
  if (value == null || value === "") {
    return <span className="text-slate-400">{t("orders.auditEmpty")}</span>;
  }
  return <span>{String(value)}</span>;
}

export function OrderAuditTrailModal({ orderId, onClose }: OrderAuditTrailModalProps) {
  const { t } = useTranslation();
  const { data: entries = [], isLoading } = useGetOrderChangesQuery(orderId);

  useEffect(() => {
    const handleEscKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleEscKey);
    return () => document.removeEventListener("keydown", handleEscKey);
  }, [onClose]);

  return (
    <div
      className="fixed top-0 left-0 right-0 bottom-0 w-full h-full z-[9999] flex items-center justify-center bg-black bg-opacity-50"
      style={{ margin: 0, padding: 0 }}
    >
      <div
        className="w-full max-w-4xl rounded-2xl border border-slate-200 bg-white p-6 shadow-lg max-h-[90vh] overflow-y-auto"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-xl font-semibold text-slate-900">
            {t("orders.auditTrailTitle", { id: orderId })}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 transition-colors"
            aria-label={t("common.close")}
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <h3 className="font-semibold text-slate-900 mb-3">{t("orders.changeHistory")}</h3>
        {isLoading ? (
          <div className="text-center py-4 text-slate-500">{t("common.loading")}</div>
        ) : entries.length === 0 ? (
          <div className="text-center py-4 text-slate-500">{t("orders.noAuditChanges")}</div>
        ) : (
          <div className="space-y-4">
            {entries.map((entry) => (
              <div key={entry.id} className="rounded-lg border border-slate-200 p-4">
                <div className="mb-3 text-sm text-slate-600">
                  <span className="font-medium text-slate-800">{formatDateTime(entry.changedAt)}</span>
                  {" · "}
                  {entry.changedByName || t("orders.auditEmpty")}
                </div>
                <div className="space-y-3">
                  {entry.changes.map((change) => (
                    <div key={change.field} className="text-sm">
                      <div className="font-medium text-slate-800 mb-1">{fieldLabel(change.field, t)}</div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-start">
                        <div className="rounded-md bg-rose-50 px-3 py-2 text-slate-700">
                          <ChangeValue change={change} side="before" t={t} />
                        </div>
                        <div className="hidden sm:block px-1 pt-2 text-slate-400">→</div>
                        <div className="rounded-md bg-emerald-50 px-3 py-2 text-slate-800">
                          <ChangeValue change={change} side="after" t={t} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
