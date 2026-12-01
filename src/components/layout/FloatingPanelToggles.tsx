import { useTranslation } from "react-i18next";
import { useAppSelector } from "../../app/hooks";
import {
  PROFIT_PANEL_HIDDEN_KEY,
  RATES_PANEL_HIDDEN_KEY,
  useFloatingPanelHidden,
} from "../../hooks/useFloatingPanelHidden";
import { hasActionPermission } from "../../utils/permissions";

const buttonClass = (shown: boolean) =>
  `px-3 py-1 rounded text-sm font-medium transition-colors ${
    shown ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
  }`;

export default function FloatingPanelToggles() {
  const { t } = useTranslation();
  const user = useAppSelector((s) => s.auth.user);
  const canShowRates = hasActionPermission(user, "displayReferenceRatesPanel");
  const canShowProfit = hasActionPermission(user, "viewDashboardStats");
  const rates = useFloatingPanelHidden(RATES_PANEL_HIDDEN_KEY);
  const profit = useFloatingPanelHidden(PROFIT_PANEL_HIDDEN_KEY);

  if (!canShowRates && !canShowProfit) return null;

  return (
    <>
      {canShowRates && (
        <button
          type="button"
          onClick={rates.toggle}
          aria-pressed={!rates.hidden}
          title={rates.hidden ? t("referenceRates.showPanel") : t("referenceRates.hidePanel")}
          className={buttonClass(!rates.hidden)}
        >
          {t("referenceRates.shortTitle")}
        </button>
      )}
      {canShowProfit && (
        <button
          type="button"
          onClick={profit.toggle}
          aria-pressed={!profit.hidden}
          title={profit.hidden ? t("profitPanel.show") : t("profitPanel.hide")}
          className={buttonClass(!profit.hidden)}
        >
          {t("profitPanel.shortTitle")}
        </button>
      )}
    </>
  );
}
