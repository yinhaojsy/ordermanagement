import { useMemo, useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useAppSelector } from "../app/hooks";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  rectSortingStrategy,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import StatCard from "../components/common/StatCard";
import { CustomerDepositDashboardCard } from "../components/customerDeposits/CustomerDepositPoolsSection";
import {
  useGetAccountsQuery,
  useGetCurrenciesQuery,
  useGetCustomerOptionsQuery,
  useGetOrdersQuery,
  useGetUsersQuery,
  useGetProfitCalculationsQuery,
  useGetProfitCalculationQuery,
  useGetCustomerDepositTotalsByCurrencyQuery,
} from "../services/api";
import { useProfitSummary } from "../hooks/useProfitSummary";
import type { Account } from "../types";
import { isUserSuspended } from "../utils/users/activeUsers";
import { hasActionPermission } from "../utils/permissions";
import { OrderStatus } from "../types";

const FONT_MIN = 10;
const FONT_MAX = 32;
const FONT_DEFAULT = 14;
const COLUMN_MIN = 2;
const COLUMN_MAX = 8;
const COLUMN_DEFAULT = 5;

type DashboardDisplay = {
  fontSize: number;
  columns: number;
};

type DashboardTextScale = {
  label: number;
  value: number;
  meta: number;
  section: number;
  count: number;
};

function clampFontSize(value: number) {
  return Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(value)));
}

function textScale(fontSize: number): DashboardTextScale {
  return {
    label: fontSize,
    value: Math.round(fontSize * (20 / 14)),
    meta: fontSize,
    section: fontSize,
    count: Math.max(10, fontSize - 2),
  };
}

function loadDisplay(key: string): DashboardDisplay {
  const fallback = { fontSize: FONT_DEFAULT, columns: COLUMN_DEFAULT };
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return fallback;
    const parsed = JSON.parse(saved) as {
      fontSize?: unknown;
      textSize?: unknown;
      columns?: unknown;
    };
    const rawFont = Number(parsed.fontSize);
    const fontSize = Number.isFinite(rawFont)
      ? clampFontSize(rawFont)
      : parsed.textSize === "sm"
        ? 12
        : parsed.textSize === "lg"
          ? 16
          : FONT_DEFAULT;
    const rawColumns = Number(parsed.columns);
    const columns = Number.isFinite(rawColumns)
      ? Math.min(COLUMN_MAX, Math.max(COLUMN_MIN, Math.round(rawColumns)))
      : COLUMN_DEFAULT;
    return { fontSize, columns };
  } catch {
    return fallback;
  }
}

function useNarrowScreen() {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches
  );

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return narrow;
}

function DashboardDisplayMenu({
  fontSize,
  columns,
  onFontSize,
  onColumns,
}: {
  fontSize: number;
  columns: number;
  onFontSize: (fontSize: number) => void;
  onColumns: (columns: number) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [fontDraft, setFontDraft] = useState(String(fontSize));
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFontDraft(String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function commitFontDraft(raw: string) {
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      setFontDraft(String(fontSize));
      return;
    }
    onFontSize(clampFontSize(value));
  }

  return (
    <div className="relative z-30" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        {t("dashboard.display")}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={t("dashboard.display")}
          className="absolute right-0 z-20 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-3 shadow-lg"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
              {t("dashboard.textSize")}
            </div>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min={FONT_MIN}
                max={FONT_MAX}
                value={fontDraft}
                onChange={(event) => {
                  const raw = event.target.value;
                  setFontDraft(raw);
                  const value = Number(raw);
                  if (raw !== "" && Number.isFinite(value) && value >= FONT_MIN && value <= FONT_MAX) {
                    onFontSize(Math.round(value));
                  }
                }}
                onBlur={() => commitFontDraft(fontDraft)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
                aria-label={t("dashboard.textSize")}
                className="w-14 rounded-md border border-slate-200 px-1.5 py-1 text-right text-sm tabular-nums text-slate-800"
              />
              <span className="text-xs text-slate-500">px</span>
            </div>
          </div>
          <input
            type="range"
            min={FONT_MIN}
            max={FONT_MAX}
            step={1}
            value={fontSize}
            onChange={(event) => onFontSize(Number(event.target.value))}
            aria-label={t("dashboard.textSize")}
            className="mt-3 h-1.5 w-full cursor-pointer accent-slate-900"
          />
          <div className="mt-1 flex justify-between text-[10px] text-slate-400">
            <span>{FONT_MIN}</span>
            <span>{FONT_MAX}</span>
          </div>
          <div className="mt-3 text-xs font-medium uppercase tracking-wide text-slate-500">
            {t("dashboard.columns")}
          </div>
          <p className="mt-1 text-xs text-slate-500">{t("dashboard.columnsHint")}</p>
          <div className="mt-2 flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={columns <= COLUMN_MIN}
              onClick={() => onColumns(columns - 1)}
              className="h-8 w-8 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              aria-label={t("dashboard.fewerColumns")}
            >
              −
            </button>
            <span className="text-sm font-semibold tabular-nums text-slate-800">{columns}</span>
            <button
              type="button"
              disabled={columns >= COLUMN_MAX}
              onClick={() => onColumns(columns + 1)}
              className="h-8 w-8 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              aria-label={t("dashboard.moreColumns")}
            >
              +
            </button>
          </div>
          <p className="mt-3 text-[11px] leading-snug text-slate-400">{t("dashboard.displaySavedLocally")}</p>
        </div>
      )}
    </div>
  );
}

// ── Shared SVG icons ─────────────────────────────────────────────────────────

function GripIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
    >
      <circle cx="9" cy="5" r="1.5" />
      <circle cx="15" cy="5" r="1.5" />
      <circle cx="9" cy="12" r="1.5" />
      <circle cx="15" cy="12" r="1.5" />
      <circle cx="9" cy="19" r="1.5" />
      <circle cx="15" cy="19" r="1.5" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 text-slate-400 transition-transform duration-200 ${
        open ? "rotate-180" : ""
      }`}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

// ── Sortable account card ────────────────────────────────────────────────────

function SortableAccountCard({
  account,
  nameSize,
  valueSize,
  metaSize,
}: {
  account: Account;
  nameSize: number;
  valueSize: number;
  metaSize: number;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: account.id });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        zIndex: isDragging ? 50 : undefined,
      }}
      className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-slate-800 truncate" style={{ fontSize: nameSize }}>
            {account.name}
          </div>
          <div
            className={`mt-1 font-semibold leading-tight ${
              account.balance < 0
                ? "text-red-600"
                : account.balance > 0
                  ? "text-emerald-600"
                  : "text-slate-800"
            }`}
            style={{ fontSize: valueSize }}
          >
            {account.balance.toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}{" "}
            <span className="font-medium text-slate-500" style={{ fontSize: metaSize }}>
              {account.currencyCode}
            </span>
          </div>
        </div>
        <button
          {...attributes}
          {...listeners}
          className="mt-0.5 flex-shrink-0 cursor-grab touch-none text-slate-300 hover:text-slate-500 active:cursor-grabbing"
          tabIndex={-1}
          aria-label="Drag to reorder account"
        >
          <GripIcon />
        </button>
      </div>
    </div>
  );
}

// ── Sortable currency pool section ───────────────────────────────────────────

function SortableCurrencyPool({
  currencyCode,
  currencyName,
  accounts,
  onReorderAccounts,
  columns,
  text,
}: {
  currencyCode: string;
  currencyName?: string;
  accounts: Account[];
  onReorderAccounts: (currencyCode: string, newOrder: Account[]) => void;
  columns: number;
  text: DashboardTextScale;
}) {
  const [expanded, setExpanded] = useState(true);

  // Sortable for the pool itself (outer DnD)
  const {
    attributes: poolAttributes,
    listeners: poolListeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: currencyCode });

  // Inner DnD for accounts within this pool
  const accountSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const totalBalance = accounts.reduce((sum, a) => sum + a.balance, 0);

  function handleAccountDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = accounts.findIndex((a) => a.id === active.id);
      const newIndex = accounts.findIndex((a) => a.id === over.id);
      onReorderAccounts(currencyCode, arrayMove(accounts, oldIndex, newIndex));
    }
  }

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        zIndex: isDragging ? 100 : undefined,
      }}
      className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden"
    >
      {/* Pool header */}
      <div className="flex items-center gap-2 px-3 py-3 hover:bg-slate-100 transition-colors">
        {/* Pool drag handle */}
        <button
          {...poolAttributes}
          {...poolListeners}
          className="flex-shrink-0 cursor-grab touch-none text-slate-300 hover:text-slate-500 active:cursor-grabbing p-0.5"
          tabIndex={-1}
          aria-label="Drag to reorder pool"
        >
          <GripIcon size={14} />
        </button>

        {/* Expand/collapse — takes up remaining space */}
        <button
          onClick={() => setExpanded((v) => !v)}
          className="flex-1 flex items-center justify-between gap-3 min-w-0"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-semibold text-slate-800" style={{ fontSize: text.label }}>
              {currencyName ? `${currencyName} (${currencyCode})` : currencyCode}
            </span>
            <span
              className={`whitespace-nowrap font-medium ${
                totalBalance < 0
                  ? "text-red-600"
                  : totalBalance > 0
                    ? "text-emerald-600"
                    : "text-slate-500"
              }`}
              style={{ fontSize: text.meta }}
            >
              {totalBalance.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{" "}
              {currencyCode}
            </span>
            <span
              className="text-slate-400 bg-slate-200 rounded-full px-2 py-0.5 flex-shrink-0"
              style={{ fontSize: text.count }}
            >
              {accounts.length}
            </span>
          </div>
          <ChevronIcon open={expanded} />
        </button>
      </div>

      {/* Account cards */}
      {expanded && (
        <div className="px-4 pb-4">
          <DndContext
            sensors={accountSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleAccountDragEnd}
          >
            <SortableContext
              items={accounts.map((a) => a.id)}
              strategy={rectSortingStrategy}
            >
              <div
                className="grid gap-3"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
              >
                {accounts.map((account) => (
                  <SortableAccountCard
                    key={account.id}
                    account={account}
                    nameSize={text.label}
                    valueSize={text.value}
                    metaSize={text.meta}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </div>
      )}
    </div>
  );
}

// ── Dashboard page ───────────────────────────────────────────────────────────

export default function DashboardPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const authUser = useAppSelector((s) => s.auth.user);
  const userId = authUser?.id;
  const canViewStats = hasActionPermission(authUser, "viewDashboardStats");
  const canViewCurrencyPool = hasActionPermission(authUser, "viewDashboardCurrencyPool");

  const { data: currencies = [] } = useGetCurrenciesQuery(undefined, { skip: !canViewStats });
  const { data: customersData } = useGetCustomerOptionsQuery(undefined, { skip: !canViewStats });
  const customers = customersData?.customers ?? [];
  const { data: users = [] } = useGetUsersQuery(undefined, { skip: !canViewStats });
  const { data: ordersData } = useGetOrdersQuery({ limit: 10000 }, { skip: !canViewStats });
  const { data: fetchedAccounts = [] } = useGetAccountsQuery(undefined, {
    skip: !canViewStats && !canViewCurrencyPool,
  });

  // Profit calculation (same as AccountsPage)
  const { data: calculations = [] } = useGetProfitCalculationsQuery(undefined, { skip: !canViewStats });
  const defaultCalculation = calculations.find((calc) => calc.isDefault === 1 || calc.isDefault === true);
  const { data: defaultCalculationDetails } = useGetProfitCalculationQuery(
    defaultCalculation?.id || 0,
    { skip: !canViewStats || !defaultCalculation }
  );
  const { data: depositTotalsData } = useGetCustomerDepositTotalsByCurrencyQuery(undefined, {
    skip: !canViewStats,
  });
  const profitSummary = useProfitSummary(
    defaultCalculationDetails,
    fetchedAccounts,
    currencies,
    depositTotalsData?.currencies ?? [],
  );

  // localStorage keys scoped to the logged-in user
  const poolOrderKey = `dashboard_pool_order_${userId}`;
  const accountOrderKey = `dashboard_account_order_${userId}`;

  // Per-pool account drag order: { currencyCode: [accountId, ...] }
  const [accountOrders, setAccountOrders] = useState<Record<string, number[]>>(() => {
    try {
      const saved = localStorage.getItem(accountOrderKey);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  // Pool section drag order: [currencyCode, ...]
  const [poolOrder, setPoolOrder] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(poolOrderKey);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Persist orders to localStorage whenever they change
  useEffect(() => {
    localStorage.setItem(poolOrderKey, JSON.stringify(poolOrder));
  }, [poolOrder, poolOrderKey]);

  useEffect(() => {
    localStorage.setItem(accountOrderKey, JSON.stringify(accountOrders));
  }, [accountOrders, accountOrderKey]);

  const displayKey = `dashboard_display_${userId ?? "anon"}`;
  const [display, setDisplay] = useState<DashboardDisplay>(() => loadDisplay(displayKey));
  const displayKeyRef = useRef(displayKey);
  const narrow = useNarrowScreen();
  const text = textScale(display.fontSize);
  const accountColumns = narrow ? Math.min(display.columns, COLUMN_MIN) : display.columns;

  useEffect(() => {
    if (displayKeyRef.current !== displayKey) {
      displayKeyRef.current = displayKey;
      setDisplay(loadDisplay(displayKey));
      return;
    }
    localStorage.setItem(displayKey, JSON.stringify(display));
  }, [display, displayKey]);

  const orders = ordersData?.orders ?? [];
  const totalOrders = ordersData?.total ?? 0;

  const stats = useMemo(() => {
    const ordersArray = Array.isArray(orders) ? orders : [];
    return {
      orders: totalOrders,
      saved: ordersArray.filter((o) => o.status === "saved").length,
      completed: ordersArray.filter((o) => o.status === "completed").length,
      cancelled: ordersArray.filter((o) => o.status === "cancelled").length,
      currencies: currencies.length,
      customers: customers.length,
      users: users.filter((user) => !isUserSuspended(user)).length,
    };
  }, [orders, totalOrders, currencies.length, customers.length, users]);

  // Build ordered pool list
  const orderedPools = useMemo(() => {
    const map: Record<string, { currencyName?: string; accounts: Account[] }> = {};
    for (const account of fetchedAccounts) {
      if (!map[account.currencyCode]) {
        map[account.currencyCode] = {
          currencyName: account.currencyName,
          accounts: [],
        };
      }
      map[account.currencyCode].accounts.push(account);
    }

    // Apply per-pool account drag order; append accounts not in saved order so stale IDs cannot hide them
    for (const code of Object.keys(map)) {
      const order = accountOrders[code];
      if (!order?.length) continue;

      const allAccounts = map[code].accounts;
      const indexed = Object.fromEntries(allAccounts.map((a) => [a.id, a]));
      const knownIds = new Set<number>();
      const ordered: Account[] = [];
      for (const id of order) {
        const account = indexed[id];
        if (account) {
          ordered.push(account);
          knownIds.add(id);
        }
      }
      const remainder = allAccounts.filter((a) => !knownIds.has(a.id));
      map[code].accounts = [...ordered, ...remainder];
    }

    // Apply pool section drag order
    const allCodes = Object.keys(map);
    const ordered = poolOrder.length
      ? [
          ...poolOrder.filter((c) => allCodes.includes(c)),
          ...allCodes.filter((c) => !poolOrder.includes(c)),
        ]
      : allCodes;

    return ordered.map((code) => ({ code, ...map[code] }));
  }, [fetchedAccounts, accountOrders, poolOrder]);

  function handleAccountReorder(currencyCode: string, newOrder: Account[]) {
    setAccountOrders((prev) => ({
      ...prev,
      [currencyCode]: newOrder.map((a) => a.id),
    }));
  }

  const poolSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  function handlePoolDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const codes = orderedPools.map((p) => p.code);
      const oldIndex = codes.indexOf(active.id as string);
      const newIndex = codes.indexOf(over.id as string);
      setPoolOrder(arrayMove(codes, oldIndex, newIndex));
    }
  }

  return (
    <div className="space-y-6">
      {(canViewStats || canViewCurrencyPool) && (
        <div className="flex justify-end">
          <DashboardDisplayMenu
            fontSize={display.fontSize}
            columns={display.columns}
            onFontSize={(fontSize) => setDisplay((prev) => ({ ...prev, fontSize }))}
            onColumns={(columns) => setDisplay((prev) => ({ ...prev, columns }))}
          />
        </div>
      )}
      {canViewStats && (
      <div className="grid gap-4 grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard
          label={t("dashboard.totalOrders")}
          value={stats.orders}
          tone="amber"
          labelFontSize={text.label}
          valueFontSize={text.value}
          onClick={() => navigate("/orders")}
        />
        <StatCard
          label={t("dashboard.pendingOrders")}
          value={stats.saved}
          tone="amber"
          labelFontSize={text.label}
          valueFontSize={text.value}
          onClick={() =>
            navigate("/orders", {
              state: { initialFilters: { status: "saved" as OrderStatus } },
            })
          }
        />
        <StatCard
          label={t("dashboard.completedOrders")}
          value={stats.completed}
          tone="emerald"
          labelFontSize={text.label}
          valueFontSize={text.value}
          onClick={() =>
            navigate("/orders", {
              state: { initialFilters: { status: "completed" as OrderStatus } },
            })
          }
        />
        <StatCard
          label={t("dashboard.cancelledOrders")}
          value={stats.cancelled}
          tone="rose"
          labelFontSize={text.label}
          valueFontSize={text.value}
          onClick={() =>
            navigate("/orders", {
              state: { initialFilters: { status: "cancelled" as OrderStatus } },
            })
          }
        />
        {profitSummary ? (
          <div
            className={`rounded-xl border-2 px-4 py-3 shadow-sm ${
              profitSummary.totalProfit > 0
                ? "border-emerald-400 bg-emerald-50"
                : profitSummary.totalProfit < 0
                  ? "border-red-400 bg-red-50"
                  : "border-slate-200 bg-white"
            }`}
          >
            <div className="text-slate-600" style={{ fontSize: text.label }}>{t("dashboard.totalProfit")}</div>
            <div
              className={`mt-1.5 font-semibold tabular-nums leading-tight ${
                profitSummary.totalProfit > 0
                  ? "text-emerald-600"
                  : profitSummary.totalProfit < 0
                    ? "text-red-600"
                    : "text-slate-800"
              }`}
              style={{ fontSize: text.value }}
            >
              {profitSummary.totalProfit.toLocaleString("en-US", {
                minimumFractionDigits: 0,
                maximumFractionDigits: 0,
              })}
              <span className="ml-1 font-medium text-slate-500" style={{ fontSize: text.meta }}>
                {profitSummary.targetCurrency}
              </span>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <div className="text-slate-600" style={{ fontSize: text.label }}>{t("dashboard.totalProfit")}</div>
            <div className="mt-1.5 font-semibold text-slate-300" style={{ fontSize: text.value }}>—</div>
          </div>
        )}
        <CustomerDepositDashboardCard
          labelFontSize={text.label}
          valueFontSize={text.value}
          metaFontSize={text.meta}
        />
      </div>
      )}

      {canViewCurrencyPool && orderedPools.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-medium text-slate-500 uppercase tracking-wide" style={{ fontSize: text.section }}>
            {t("dashboard.currencyPools")}
          </h2>

          <DndContext
            sensors={poolSensors}
            collisionDetection={closestCenter}
            onDragEnd={handlePoolDragEnd}
          >
            <SortableContext
              items={orderedPools.map((p) => p.code)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-2">
                {orderedPools.map((pool) => (
                  <SortableCurrencyPool
                    key={pool.code}
                    currencyCode={pool.code}
                    currencyName={pool.currencyName}
                    accounts={pool.accounts}
                    onReorderAccounts={handleAccountReorder}
                    columns={accountColumns}
                    text={text}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </div>
      )}
    </div>
  );
}
