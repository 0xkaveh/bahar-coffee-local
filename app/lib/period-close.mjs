import { calculateFinancials } from "./finance.mjs";
import { buildPaymentLedger } from "./payments.mjs";
import {
  buildManualAccountLedger,
  buildSupplierPayables,
  calculateInvestorPortfolio,
  jalaaliPeriodBounds,
} from "./management-reporting.mjs";

const n = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const toToman = (millionToman) => Math.round(n(millionToman) * 1_000_000);
const hasOwn = (row, key) =>
  row != null && Object.prototype.hasOwnProperty.call(row, key);
const validIsoDate = (value) => {
  const date = String(value || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
};

/**
 * Builds the immutable accounting snapshot and the explicit blocker list used
 * before closing a Solar-Hijri month. Outstanding debts are warnings; unknown
 * or contradictory source data are blockers.
 */
export function preparePeriodClose(data = {}, { periodKey } = {}) {
  const bounds = jalaaliPeriodBounds(periodKey);
  if (!bounds) throw new Error("INVALID_PERIOD_KEY");

  const report = calculateFinancials(data, bounds),
    accountLedger = buildManualAccountLedger(data, { asOf: bounds.to }),
    supplierLedger = buildSupplierPayables(data, { asOf: bounds.to }),
    investorPortfolio = calculateInvestorPortfolio(data, {
      from: bounds.from,
      to: bounds.to,
    }),
    paymentLedger = buildPaymentLedger(data, bounds),
    incompletePurchases = (data.purchases || []).filter((row) =>
      String(row.date || "") >= bounds.from &&
      String(row.date || "") <= bounds.to &&
      (!String(row.supplier || row.supplierName || "").trim() ||
        !String(row.paymentStatus || "").trim()),
    ),
    reserve = data.settings?.workingCapitalReserve,
    reserveKeys = [
      "fixedAmountToman", "greenBeanBudgetToman",
      "workshopBudgetToman", "safetyBufferToman",
    ],
    reserveValid = reserve && typeof reserve === "object" &&
      reserveKeys.every((key) =>
        hasOwn(reserve, key) &&
        reserve[key] != null &&
        String(reserve[key]).trim() !== "" &&
        Number.isFinite(Number(reserve[key])) &&
        Number(reserve[key]) >= 0,
      ),
    invalidInvestorCases = investorPortfolio.investors.filter((investor) => {
      if (investor.status !== "received" && investor.status !== "closed") return false;
      const firstFunding = investor.funding?.[0];
      if (!firstFunding) return true;
      return investor.status === "closed" &&
        (!validIsoDate(investor.closedDate) || investor.closedDate < firstFunding.date);
    }),
    investorDataComplete = investorPortfolio.complete && invalidInvestorCases.length === 0,
    investorPaymentsAllocated = investorPortfolio.totals.unallocatedPayments <= 1e-9,
    workingCapitalReserveToman = reserveValid
      ? reserveKeys.reduce((sum, key) => sum + Number(reserve[key]), 0)
      : null,
    blockers = [
      ...(!report.cogsComplete ? [{
        code: "cogs_incomplete",
        message: `بهای واقعی دان کامل نیست${report.cogsMissingBeans?.length ? `: ${report.cogsMissingBeans.join("، ")}` : ""}`,
      }] : []),
      ...(!accountLedger.complete ? [{
        code: "account_balances_incomplete",
        message: "مانده دستی همه حساب‌های فعال تا پایان ماه کامل نیست",
      }] : []),
      ...(!supplierLedger.complete || incompletePurchases.length ? [{
        code: "supplier_settlement_unverified",
        message: "وضعیت نقدی/اعتباری یا تأمین‌کننده بعضی خریدها مشخص نیست",
      }] : []),
      ...(!investorDataComplete ? [{
        code: "investor_terms_incomplete",
        message: "مبلغ/تاریخ واریز یا شرایط یکی از سرمایه‌گذاران دریافت‌شده ناقص است",
      }] : []),
      ...(!investorPaymentsAllocated ? [{
        code: "investor_payments_unallocated",
        message: "بعضی پرداخت‌های سرمایه‌گذار به تعهد ماهانه مشخصی تخصیص پیدا نکرده‌اند",
      }] : []),
      ...(paymentLedger.totalUnassigned > 0 ? [{
        code: "receipts_unassigned",
        message: "بعضی دریافت‌ها حساب مقصد ندارند",
      }] : []),
      ...(paymentLedger.anomalies.length > 0 ? [{
        code: "receipts_need_repair",
        message: "بعضی دریافت‌ها یا چک‌های وصول‌شده تاریخ معتبر یا شناسه یکتا ندارند و باید اصلاح شوند",
      }] : []),
      ...(report.customerLedger.anomalies.length > 0 ? [{
        code: "customer_ledger_ids_need_repair",
        message: "بعضی فاکتورها یا پرداخت‌ها شناسه تکراری دارند و باید پیش از بستن ماه اصلاح شوند",
      }] : []),
      ...(!reserveValid ? [{
        code: "working_capital_missing",
        message: "ذخیره سرمایه در گردش ثبت یا تکمیل نشده است",
      }] : []),
    ],
    partner = report.partnerBalances,
    snapshot = {
      periodKey,
      from: bounds.from,
      to: bounds.to,
      revenueToman: toToman(report.revenue),
      cogsToman: toToman(report.cogs),
      expensesToman: toToman(report.expenses),
      operatingProfitToman: toToman(report.operatingProfit),
      investorObligationToman: toToman(partner.investorObligation),
      ownersPoolToman: toToman(partner.ownersPool),
      kavehBalanceToman: toToman(partner.kavehBalance),
      tohidBalanceToman: toToman(partner.tohidBalance),
      accountBalanceToman: toToman(accountLedger.totals.knownBalance),
      supplierPayableToman: toToman(supplierLedger.totals.confirmedPayable),
      supplierOverdueToman: toToman(supplierLedger.totals.overdue),
      investorOutstandingToman: toToman(investorPortfolio.totals.outstanding),
      investorUnallocatedPaymentsToman: toToman(investorPortfolio.totals.unallocatedPayments),
      receivablesToman: toToman(report.receivables),
      workingCapitalReserveToman,
      workingCapitalReserve: reserveValid ? structuredClone(reserve) : null,
    },
    warnings = [
      ...(snapshot.supplierPayableToman > 0 ? [{
        code: "supplier_payable_open",
        message: "دوره بدهی باز تأمین‌کننده دارد؛ این مبلغ در snapshot ثبت می‌شود",
      }] : []),
      ...(snapshot.investorOutstandingToman > 0 ? [{
        code: "investor_outstanding",
        message: "تعهد پرداخت‌نشده سرمایه‌گذار در snapshot ثبت می‌شود",
      }] : []),
      ...(snapshot.receivablesToman > 0 ? [{
        code: "customer_receivables_open",
        message: "مطالبات مشتریان مانع بستن نیست و به‌عنوان هشدار ثبت می‌شود",
      }] : []),
    ];

  return {
    periodKey,
    bounds,
    ready: blockers.length === 0,
    blockers,
    warnings,
    snapshot,
    report,
    accountLedger,
    supplierLedger,
    investorPortfolio,
    paymentLedger,
    incompletePurchases,
  };
}
