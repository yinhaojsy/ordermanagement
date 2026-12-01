import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAppSelector } from "../../app/hooks";
import { PROFIT_PANEL_HIDDEN_KEY, useFloatingPanelHidden } from "../../hooks/useFloatingPanelHidden";
import { useProfitPanelLayout } from "../../hooks/useProfitPanelLayout";
import { useProfitSummary } from "../../hooks/useProfitSummary";
import {
  useGetAccountsQuery,
  useGetCurrenciesQuery,
  useGetCustomerDepositTotalsByCurrencyQuery,
  useGetProfitCalculationQuery,
  useGetProfitCalculationsQuery,
} from "../../services/api";
import { hasActionPermission } from "../../utils/permissions";

const DRAG_THRESHOLD_PX = 6;
const POLL_MS = 30_000;

const formatAmount = (amount: number) =>
  amount.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });

export default function ProfitFloatingPanel() {
  const { t } = useTranslation();
  const user = useAppSelector((s) => s.auth.user);
  const canView = hasActionPermission(user, "viewDashboardStats");
  const { hidden } = useFloatingPanelHidden(PROFIT_PANEL_HIDDEN_KEY);
  const shown = Boolean(user) && canView && !hidden;

  const { data: currencies = [], isLoading: currenciesLoading, isError: currenciesError } = useGetCurrenciesQuery(
    undefined,
    { skip: !shown, pollingInterval: shown ? POLL_MS : 0 },
  );
  const { data: accounts = [], isLoading: accountsLoading, isError: accountsError } = useGetAccountsQuery(undefined, {
    skip: !shown,
    pollingInterval: shown ? POLL_MS : 0,
  });
  const { data: calculations = [], isLoading: calculationsLoading, isError: calculationsError } =
    useGetProfitCalculationsQuery(undefined, {
      skip: !shown,
      pollingInterval: shown ? POLL_MS : 0,
    });
  const defaultCalculation = calculations.find((calc) => calc.isDefault === 1 || calc.isDefault === true);
  const { data: calculationDetails, isLoading: detailsLoading, isError: detailsError } = useGetProfitCalculationQuery(
    defaultCalculation?.id || 0,
    {
      skip: !shown || !defaultCalculation,
      pollingInterval: shown && defaultCalculation ? POLL_MS : 0,
    },
  );
  const { data: depositTotalsData, isLoading: depositsLoading, isError: depositsError } =
    useGetCustomerDepositTotalsByCurrencyQuery(undefined, {
      skip: !shown,
      pollingInterval: shown ? POLL_MS : 0,
    });

  const profitSummary = useProfitSummary(
    calculationDetails,
    accounts,
    currencies,
    depositTotalsData?.currencies ?? [],
  );

  const { position, persistPosition, clampPosition } = useProfitPanelLayout();

  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const movedRef = useRef(false);
  const [dragging, setDragging] = useState(false);

  const isLoading =
    currenciesLoading ||
    accountsLoading ||
    calculationsLoading ||
    (Boolean(defaultCalculation) && detailsLoading) ||
    depositsLoading;
  const isError = currenciesError || accountsError || calculationsError || detailsError || depositsError;

  const amountLabel = profitSummary
    ? `${formatAmount(profitSummary.totalProfit)} ${profitSummary.targetCurrency}`
    : null;
  const amountClass =
    profitSummary && profitSummary.totalProfit > 0
      ? "text-emerald-600"
      : profitSummary && profitSummary.totalProfit < 0
        ? "text-red-600"
        : "";

  const handleResizeClamp = useCallback(() => {
    const w = panelRef.current?.offsetWidth ?? 80;
    const h = panelRef.current?.offsetHeight ?? 48;
    persistPosition(clampPosition(position, w, h));
  }, [clampPosition, persistPosition, position]);

  useEffect(() => {
    window.addEventListener("resize", handleResizeClamp);
    return () => window.removeEventListener("resize", handleResizeClamp);
  }, [handleResizeClamp]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    movedRef.current = false;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: position.x,
      originY: position.y,
    };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (!movedRef.current && Math.abs(dx) <= DRAG_THRESHOLD_PX && Math.abs(dy) <= DRAG_THRESHOLD_PX) return;
    if (!movedRef.current) {
      movedRef.current = true;
      setDragging(true);
    }
    const w = panelRef.current?.offsetWidth ?? 80;
    const h = panelRef.current?.offsetHeight ?? 48;
    persistPosition(
      clampPosition(
        {
          x: dragRef.current.originX + dx,
          y: dragRef.current.originY + dy,
        },
        w,
        h,
      ),
    );
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    dragRef.current = null;
    movedRef.current = false;
    setDragging(false);
  };

  if (!shown) return null;

  return (
    <div
      ref={panelRef}
      className="fixed z-[8000] w-max select-none"
      style={{ left: position.x, top: position.y }}
    >
      <div
        className={`theme-card flex min-h-[2.5rem] w-max flex-row items-center whitespace-nowrap rounded-xl border px-3 py-2 shadow-lg ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
        style={{
          borderColor: "var(--theme-border)",
          backgroundColor: "var(--theme-card-bg)",
          touchAction: "none",
        }}
        aria-label={
          amountLabel
            ? `${t("dashboard.totalProfit")}: ${amountLabel}`
            : isError
              ? t("profitPanel.loadError")
              : t("dashboard.totalProfit")
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <span
          className={`text-sm font-semibold tabular-nums ${amountLabel ? amountClass : ""}`}
          style={amountLabel ? undefined : { color: "var(--theme-text-secondary)" }}
          title={amountLabel ?? (isError ? t("profitPanel.loadError") : t("dashboard.totalProfit"))}
        >
          {amountLabel ?? (isLoading ? t("common.loading") : "—")}
        </span>
      </div>
    </div>
  );
}
