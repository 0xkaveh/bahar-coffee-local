"use client";

import { useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  EXPENSE_CATEGORIES,
  currentJalaaliMonthBounds,
  getExpenseEffect,
  normalizeExpenseCategory,
} from "../lib/accounting.mjs";
import { formatTomanNumber } from "../lib/currency.mjs";
import { calculateFinancials } from "../lib/finance.mjs";
import {
  buildManualAccountLedger,
  buildSupplierPayables,
  calculateInvestorPortfolio,
  calculateLiquidityPosition,
} from "../lib/management-reporting.mjs";
import "./management-reports.css";

type Row = Record<string, any>;
type PeriodKey = "month" | "30" | "90" | "all";

export type ManagementReportAction = {
  type: "add" | "open" | "edit";
  target:
    | "account-balance"
    | "customer"
    | "expense"
    | "green-bean-purchase"
    | "supplier-payable"
    | "investor"
    | "working-capital";
  row?: Row;
  filter?: string;
};

export type ManagementReportsProps = {
  data: Row;
  onAction?: (action: ManagementReportAction) => void;
};

const periodOptions: Array<{ key: PeriodKey; label: string }> = [
  { key: "month", label: "ماه جاری" },
  { key: "30", label: "۳۰ روز" },
  { key: "90", label: "۹۰ روز" },
  { key: "all", label: "همه" },
];

const categoryLabels: Record<string, string> = {
  [EXPENSE_CATEGORIES.WORKSHOP]: "خریدهای عمومی کارگاه",
  [EXPENSE_CATEGORIES.REPAIRS]: "تعمیرات و نگهداری",
  [EXPENSE_CATEGORIES.HOME_PURCHASE]: "خریدهای منزل",
  [EXPENSE_CATEGORIES.SHIPPING]: "ارسال و حمل",
  [EXPENSE_CATEGORIES.OTHER_BUSINESS]: "سایر هزینه‌های کاری",
};

const n = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const own = (value: Row, key: string) => Object.prototype.hasOwnProperty.call(value, key);

const tehranToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const shiftDay = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

const faDate = (date?: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return date || "—";
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Tehran",
  }).format(new Date(`${date}T12:00:00Z`));
};

const inRange = (date: unknown, from?: string, to?: string) => {
  const value = String(date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return true;
  return (!from || value >= from) && (!to || value <= to);
};

const boundsFor = (period: PeriodKey, asOf: string) => {
  if (period === "all") return {};
  if (period === "month") {
    const bounds = currentJalaaliMonthBounds(asOf);
    return { from: bounds.from, to: asOf };
  }
  return { from: shiftDay(asOf, -(Number(period) - 1)), to: asOf };
};

const toman = (million: number | null) =>
  million == null ? "N/A" : `${formatTomanNumber(million * 1_000_000)} تومان`;

const readMillion = (
  row: Row,
  tomanKeys: string[],
  millionKeys: string[],
): number | null => {
  for (const key of tomanKeys) {
    if (row[key] != null && Number.isFinite(Number(row[key]))) return Number(row[key]) / 1_000_000;
  }
  for (const key of millionKeys) {
    if (row[key] != null && Number.isFinite(Number(row[key]))) return Number(row[key]);
  }
  return null;
};

const workshopLabel = (row: Row) => {
  const explicit = String(
    row.workshopCategory || row.subCategory || row.tag || row.expenseType || "",
  ).trim();
  if (explicit) return explicit;
  const text = `${row.title || ""} ${row.note || ""}`;
  if (/پاکت|بسته|لیبل|کارتن|چاپ/.test(text)) return "بسته‌بندی";
  if (/تعمیر|سرویس|قطعه/.test(text)) return "تعمیرات و قطعات";
  if (/برق|گاز|آب|اینترنت/.test(text)) return "قبوض و انرژی";
  if (/ارسال|پیک|کرایه|حمل/.test(text)) return "ارسال و حمل";
  return categoryLabels[normalizeExpenseCategory(row.category)] || "سایر خریدهای کارگاه";
};

function MetricCard({
  label,
  value,
  hint,
  tone = "neutral",
  formula,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "neutral" | "good" | "warn" | "bad";
  formula?: string;
}) {
  return (
    <article className={`mr-metric mr-${tone}`}>
      <div className="mr-metric-label">
        <span>{label}</span>
        {formula && <abbr title={formula}>فرمول</abbr>}
      </div>
      <strong>{value}</strong>
      <small>{hint}</small>
    </article>
  );
}

function Section({
  title,
  subtitle,
  action,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`mr-panel ${className}`}>
      <div className="mr-section-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="mr-empty">{children}</div>;
}

export default function ManagementReports({ data, onAction }: ManagementReportsProps) {
  const [period, setPeriod] = useState<PeriodKey>("month");
  const asOf = tehranToday();
  const bounds = useMemo(() => boundsFor(period, asOf), [period, asOf]);
  const model = useMemo(
    () => ({
      ...data,
      purchases: Array.isArray(data.purchases) ? data.purchases : [],
      sales: Array.isArray(data.sales) ? data.sales : [],
      receipts: Array.isArray(data.receipts) ? data.receipts : [],
      checks: Array.isArray(data.checks) ? data.checks : [],
      expenses: Array.isArray(data.expenses) ? data.expenses : [],
      customers: Array.isArray(data.customers) ? data.customers : [],
      settings: data.settings || {},
    }),
    [data],
  );
  const report = useMemo(() => calculateFinancials(model, bounds), [model, bounds]);
  const metrics = useMemo(
    () => (data.managementReportMetrics || data.reportMetrics || {}) as Row,
    [data.managementReportMetrics, data.reportMetrics],
  );

  const accountLedger = useMemo(
    () => buildManualAccountLedger(model, { asOf }),
    [asOf, model],
  );
  const accountState = useMemo(() => {
    const rows = accountLedger.accounts
      .filter((account: Row) => account.enabled !== false)
      .map((account: Row) => ({
        ...account,
        bank: account.title,
        record: account.openingKnown ? account.raw : null,
      }));
    const complete = typeof metrics.cashBalanceComplete === "boolean"
      ? metrics.cashBalanceComplete
      : accountLedger.complete;
    const override = readMillion(metrics, ["cashBalanceToman"], ["cashBalance"]);
    return {
      rows,
      complete,
      total: override ?? (complete ? accountLedger.totals.knownBalance : null),
      knownTotal: accountLedger.totals.knownBalance,
      latestDate: accountLedger.rows.map((row: Row) => row.date || "").sort().at(-1) || "",
    };
  }, [accountLedger, metrics]);

  const supplierLedger = useMemo(
    () => buildSupplierPayables(model, { asOf }),
    [asOf, model],
  );
  const supplierState = useMemo(() => {
    const rows = supplierLedger.bills
      .filter((row: Row) => row.open > 0)
      .map((row: Row) => ({ ...row, remaining: row.open }))
      .sort((a: Row, b: Row) => n(b.remaining) - n(a.remaining));
    const override = readMillion(metrics, ["supplierPayablesToman"], ["supplierPayables"]);
    const complete = typeof metrics.supplierPayablesComplete === "boolean"
      ? metrics.supplierPayablesComplete
      : supplierLedger.complete;
    return {
      complete,
      rows,
      total: override ?? (complete ? supplierLedger.totals.confirmedPayable : null),
      confirmedTotal: supplierLedger.totals.confirmedPayable,
      unverifiedTotal: supplierLedger.totals.unverifiedPotentialPayable,
      overdue: complete ? supplierLedger.totals.overdue : null,
    };
  }, [metrics, supplierLedger]);

  const workingCapital = useMemo(() => {
    const override = readMillion(metrics, ["workingCapitalReserveToman"], ["workingCapitalReserve"]);
    if (override != null)
      return { complete: metrics.workingCapitalComplete !== false, amount: override };
    const candidates = ["workingCapitalReserve", "workingCapitalTarget", "safeCashReserve"];
    const key = candidates.find((candidate) => own(model.settings, candidate));
    const value = key ? model.settings[key] : null;
    const amount = value && typeof value === "object"
      ? (readMillion(value, ["fixedAmountToman", "targetAmountToman", "amountToman"], ["fixedAmount", "targetAmount", "amount"]) || 0) +
        (readMillion(value, ["greenBeanBudgetToman"], ["greenBeanBudget"]) || 0) +
        (readMillion(value, ["workshopBudgetToman"], ["workshopBudget"]) || 0) +
        (readMillion(value, ["safetyBufferToman"], ["safetyBuffer"]) || 0)
      : key ? n(value) : null;
    return {
      complete: Boolean(key),
      amount,
    };
  }, [metrics, model.settings]);

  const investorPortfolio = useMemo(
    () => calculateInvestorPortfolio(model, { from: bounds.from, to: bounds.to || asOf }),
    [asOf, bounds.from, bounds.to, model],
  );
  const investorState = useMemo(() => {
    const override = readMillion(metrics, ["investorObligationToman"], ["investorObligation"]);
    if (override != null)
      return {
        complete: metrics.investorComplete !== false,
        amount: override,
        outstanding: override,
        funded: true,
      };
    return {
      complete: investorPortfolio.complete,
      amount: investorPortfolio.complete ? investorPortfolio.totals.amountDue : null,
      outstanding: investorPortfolio.complete ? investorPortfolio.totals.outstanding : null,
      funded: investorPortfolio.totals.fundedInvestors > 0,
      pending: investorPortfolio.totals.pendingInvestors,
    };
  }, [investorPortfolio, metrics]);

  const workshop = useMemo(() => {
    const rows = model.expenses
      .filter((row: Row) => inRange(row.date, bounds.from, bounds.to))
      .map((row: Row) => ({ ...row, effect: getExpenseEffect(row) }))
      .filter((row: Row) => row.effect.businessExpense > 0)
      .map((row: Row) => ({
        ...row,
        reportCategory: workshopLabel(row),
        reportAmount: n(row.effect.businessExpense),
      }));
    const grouped = new Map<string, { label: string; value: number; count: number }>();
    for (const row of rows) {
      const current = grouped.get(row.reportCategory) || {
        label: row.reportCategory,
        value: 0,
        count: 0,
      };
      current.value += row.reportAmount;
      current.count += 1;
      grouped.set(row.reportCategory, current);
    }
    const total = rows.reduce((sum: number, row: Row) => sum + row.reportAmount, 0);
    return {
      rows,
      total,
      average: rows.length ? total / rows.length : 0,
      largest: rows.reduce((largest: Row | null, row: Row) =>
        !largest || row.reportAmount > largest.reportAmount ? row : largest, null),
      groups: [...grouped.values()].sort((a, b) => b.value - a.value),
    };
  }, [bounds.from, bounds.to, model.expenses]);

  const profitComplete = report.cogsComplete && investorState.complete;
  const profitAfterInvestor = profitComplete
    ? report.operatingProfit - n(investorState.amount)
    : null;
  const liquidity = useMemo(
    () => (calculateLiquidityPosition as any)(model, {
      asOf,
      distributableProfit: profitAfterInvestor == null ? undefined : profitAfterInvestor,
    }),
    [asOf, model, profitAfterInvestor],
  );
  const safeOverride = readMillion(metrics, ["safeWithdrawableToman"], ["safeWithdrawable"]);
  const safeComplete = typeof metrics.safeWithdrawableComplete === "boolean"
    ? metrics.safeWithdrawableComplete
    : report.cogsComplete && liquidity.complete && workingCapital.complete;
  const safeWithdrawable = safeOverride ?? (
    safeComplete ? liquidity.safeDistributableCash : null
  );
  const receiptRate = report.revenue > 0 ? (report.clearedCash / report.revenue) * 100 : null;
  const customerRows = [...(report.customerLedger?.customers || [])]
    .filter((row: Row) => row.debt > 0)
    .sort((a: Row, b: Row) => n(b.overdueDebt) - n(a.overdueDebt) || n(b.debt) - n(a.debt))
    .slice(0, 6);
  const warnings = [
    !report.cogsComplete && {
      title: "سود قابل اعتماد نیست",
      text: `بهای واقعی دان مصرف‌شده کامل نیست${report.cogsMissingBeans?.length ? `: ${report.cogsMissingBeans.join("، ")}` : ""}.`,
      action: "تکمیل خرید دان",
      target: "green-bean-purchase" as const,
    },
    !accountState.complete && {
      title: "مانده نقدی ناقص است",
      text: "مانده امروز همه حساب‌ها را دستی وارد کنید؛ برنامه به بانک دسترسی مستقیم ندارد.",
      action: "ثبت مانده حساب",
      target: "account-balance" as const,
    },
    !supplierState.complete && {
      title: "وضعیت تسویه بعضی خریدها مشخص نیست",
      text: `${formatTomanNumber(n(supplierState.unverifiedTotal) * 1_000_000)} تومان خرید قدیمی هنوز به‌عنوان نقدی یا بدهی تأیید نشده است.`,
      action: "بررسی خریدها",
      target: "supplier-payable" as const,
    },
    !workingCapital.complete && {
      title: "ذخیره سرمایه در گردش تعیین نشده",
      text: "حداقل پول لازم برای خرید بعدی و هزینه‌های نزدیک را مشخص کنید.",
      action: "تعیین ذخیره",
      target: "working-capital" as const,
    },
    !investorState.complete && {
      title: "وضعیت دریافت سرمایه ثبت نشده",
      text: "تا واریز واقعی سرمایه ثبت نشده، هیچ سود ماهانه‌ای نباید خودکار کسر شود.",
      action: "بررسی سرمایه‌گذار",
      target: "investor" as const,
    },
  ].filter(Boolean) as Array<{
    title: string;
    text: string;
    action: string;
    target: ManagementReportAction["target"];
  }>;

  const periodLabel = periodOptions.find((item) => item.key === period)?.label || "ماه جاری";
  const periodDescription = bounds.from
    ? `${faDate(bounds.from)} تا ${faDate(bounds.to)}`
    : "تمام سوابق ثبت‌شده";
  const cashTone = accountState.complete ? (n(accountState.total) >= 0 ? "good" : "bad") : "warn";
  return (
    <div className="management-reports" dir="rtl">
      <div className="mr-topbar">
        <div>
          <span className="mr-eyebrow">مرکز تصمیم‌گیری مالی</span>
          <h2>گزارش مدیریتی</h2>
          <p>{periodDescription} · مبالغ به تومان</p>
        </div>
        <div className="mr-period" aria-label="انتخاب بازه گزارش">
          {periodOptions.map((option) => (
            <button
              type="button"
              key={option.key}
              className={period === option.key ? "is-active" : ""}
              onClick={() => setPeriod(option.key)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {warnings.length > 0 && (
        <div className="mr-guardrails" aria-label="هشدارهای صحت گزارش">
          {warnings.map((warning) => (
            <div className="mr-guardrail" role="alert" key={warning.title}>
              <span aria-hidden="true">!</span>
              <div>
                <strong>{warning.title}</strong>
                <p>{warning.text}</p>
              </div>
              <button type="button" onClick={() => onAction?.({ type: "open", target: warning.target })}>
                {warning.action}
              </button>
            </div>
          ))}
        </div>
      )}

      <section className={`mr-safe-hero ${safeComplete ? (n(safeWithdrawable) > 0 ? "is-positive" : "is-negative") : "is-unknown"}`}>
        <div className="mr-safe-copy">
          <span>وجه امن قابل برداشت</span>
          <strong>{toman(safeComplete ? safeWithdrawable : null)}</strong>
          <p>
            {safeComplete
              ? n(safeWithdrawable) > 0
                ? "بعد از کنارگذاشتن بدهی‌ها و ذخیره لازم، این سقف برداشت فعلی است."
                : "فعلاً برداشت امن نداریم؛ نقد آزاد کافی نیست یا سود قابل تقسیم این دوره صفر است."
              : "تا تکمیل داده‌های هشدارخورده، برنامه عمداً عددی پیشنهاد نمی‌دهد."}
          </p>
        </div>
        <div className="mr-safe-equation" aria-label="فرمول وجه امن قابل برداشت">
          <div><span>نقد واقعی</span><b>{toman(accountState.complete ? accountState.total : null)}</b></div>
          <i>−</i>
          <div><span>پرداختنی نزدیک</span><b>{toman(supplierState.complete ? liquidity.reserve.dueSupplierPayables : null)}</b></div>
          <i>−</i>
          <div><span>تعهد باز سرمایه‌گذار</span><b>{toman(investorState.complete ? liquidity.reserve.investorOutstanding : null)}</b></div>
          <i>−</i>
          <div><span>ذخیره کار</span><b>{toman(workingCapital.complete ? workingCapital.amount : null)}</b></div>
        </div>
      </section>

      <div className="mr-metrics">
        <MetricCard
          label="سود خالص معتبر"
          value={toman(report.cogsComplete ? report.operatingProfit : null)}
          hint="فروش منهای بهای دان و هزینه‌های کاری"
          tone={report.cogsComplete ? (report.operatingProfit >= 0 ? "good" : "bad") : "warn"}
          formula="فروش − COGS با افت رُست − هزینه‌های کسب‌وکار"
        />
        <MetricCard
          label="سود پس از سرمایه‌گذار"
          value={toman(profitAfterInvestor)}
          hint={investorState.funded === false ? "سرمایه هنوز دریافت نشده؛ تعهد صفر است" : "مبنای تقسیم بین شرکا"}
          tone={profitComplete ? (n(profitAfterInvestor) >= 0 ? "good" : "bad") : "warn"}
          formula="سود خالص معتبر − تعهد این دوره سرمایه‌گذار"
        />
        <MetricCard
          label="نقد واقعی حساب‌ها"
          value={toman(accountState.complete ? accountState.total : null)}
          hint={accountState.latestDate ? `آخرین ثبت دستی: ${faDate(accountState.latestDate)}` : "نیازمند ثبت دستی مانده حساب‌ها"}
          tone={cashTone}
        />
        <MetricCard
          label="سرمایه در گردش محفوظ"
          value={toman(workingCapital.complete ? workingCapital.amount : null)}
          hint="برای خرید بعدی و هزینه‌های نزدیک"
          tone={workingCapital.complete ? "neutral" : "warn"}
        />
        <MetricCard
          label="طلب از مشتریان"
          value={toman(report.receivables)}
          hint={`${toman(report.overdueReceivables)} سررسیدگذشته`}
          tone={report.overdueReceivables > 0 ? "warn" : "neutral"}
        />
        <MetricCard
          label="بدهی به تأمین‌کنندگان"
          value={toman(supplierState.complete ? supplierState.total : null)}
          hint={supplierState.complete ? `${toman(supplierState.overdue)} سررسیدگذشته` : `${toman(supplierState.unverifiedTotal)} نیازمند تعیین وضعیت`}
          tone={supplierState.complete ? (n(supplierState.overdue) > 0 ? "bad" : "neutral") : "warn"}
        />
        <MetricCard
          label="تعهد سرمایه‌گذار"
          value={toman(investorState.complete ? investorState.amount : null)}
          hint={investorState.funded === false ? "سرمایه هنوز واریز نشده" : `بازه ${periodLabel}`}
          tone={investorState.complete ? (n(investorState.amount) > 0 ? "warn" : "neutral") : "warn"}
        />
      </div>

      <div className="mr-two-col">
        <Section
          title="مسیر سود این دوره"
          subtitle="هر عدد فقط یک‌بار کم می‌شود؛ خرید دانِ موجودی دوباره در هزینه‌ها نمی‌آید."
          className="mr-profit-bridge"
        >
          <ol>
            <li><span>فروش خالص فاکتورها</span><b>{toman(report.revenue)}</b></li>
            <li><span>بهای دان مصرف‌شده + اثر افت رُست</span><b className="mr-negative">− {toman(report.cogsComplete ? report.cogs : null)}</b></li>
            <li><span>هزینه‌های مشترک کارگاه</span><b className="mr-negative">− {toman(report.expenses)}</b></li>
            <li><span>سود خالص معتبر</span><b>{toman(report.cogsComplete ? report.operatingProfit : null)}</b></li>
            <li><span>تعهد این دوره سرمایه‌گذار</span><b className="mr-negative">− {toman(investorState.complete ? investorState.amount : null)}</b></li>
            <li className="mr-total"><span>سود قابل تقسیم</span><b>{toman(profitAfterInvestor)}</b></li>
          </ol>
        </Section>

        <Section
          title="کیفیت وصول فروش"
          subtitle="فروش ثبت‌شده با پول واقعاً وصول‌شده در همین بازه مقایسه می‌شود."
          className="mr-collection"
        >
          <div className="mr-collection-value">
            <div><span>فروش</span><b>{toman(report.revenue)}</b></div>
            <div><span>وصول</span><b>{toman(report.clearedCash)}</b></div>
          </div>
          <div className="mr-progress" aria-label={`نرخ وصول ${receiptRate == null ? "نامشخص" : `${Math.round(receiptRate)} درصد`}`}>
            <i style={{ "--mr-pct": `${Math.min(Math.max(receiptRate || 0, 0), 100)}%` } as CSSProperties} />
          </div>
          <div className="mr-progress-caption">
            <strong>{receiptRate == null ? "N/A" : `${formatTomanNumber(receiptRate)}٪`}</strong>
            <span>{report.revenue === 0 ? "فروشی در این بازه ثبت نشده" : receiptRate && receiptRate > 100 ? "شامل وصول مطالبات قبلی" : "از فروش این بازه وصول شده"}</span>
          </div>
          <div className="mr-collection-notes">
            <span>چک در انتظار وصول <b>{toman(report.pendingChecks)}</b></span>
            <span>طلب بدون پوشش چک <b>{toman(report.uncoveredReceivables)}</b></span>
          </div>
        </Section>
      </div>

      <Section
        title="خریدها و هزینه‌های کارگاه"
        subtitle="تمام هزینه‌های کاری اینجا با زیر‌دسته و سهم از کل دیده می‌شوند؛ دان سبز جداگانه در موجودی و COGS می‌ماند."
        action={
          <button type="button" className="mr-link-button" onClick={() => onAction?.({ type: "add", target: "expense" })}>
            ثبت خرید کارگاه
          </button>
        }
      >
        <div className="mr-workshop-summary">
          <div><span>کل دوره</span><b>{toman(workshop.total)}</b></div>
          <div><span>تعداد ثبت</span><b>{formatTomanNumber(workshop.rows.length)}</b></div>
          <div><span>میانگین هر خرید</span><b>{toman(workshop.average)}</b></div>
          <div><span>بزرگ‌ترین خرید</span><b>{workshop.largest ? toman(workshop.largest.reportAmount) : "—"}</b></div>
        </div>
        {workshop.groups.length ? (
          <div className="mr-workshop-details">
            <div className="mr-category-bars">
              {workshop.groups.map((group) => {
                const share = workshop.total > 0 ? (group.value / workshop.total) * 100 : 0;
                return (
                  <button
                    type="button"
                    className="mr-category-row"
                    key={group.label}
                    onClick={() => onAction?.({ type: "open", target: "expense", filter: group.label })}
                  >
                    <div className="mr-category-copy">
                      <span>{group.label}<small>{formatTomanNumber(group.count)} ثبت</small></span>
                      <b>{toman(group.value)}<small>{formatTomanNumber(share)}٪ از کل</small></b>
                    </div>
                    <i><em style={{ "--mr-pct": `${share}%` } as CSSProperties} /></i>
                  </button>
                );
              })}
            </div>
            <div className="mr-workshop-recent">
              <h4>آخرین خریدهای ثبت‌شده</h4>
              <div className="mr-table-wrap">
                <table className="mr-table">
                  <thead><tr><th>تاریخ</th><th>دسته</th><th>شرح / یادداشت</th><th>مبلغ</th><th /></tr></thead>
                  <tbody>
                    {[...workshop.rows]
                      .sort((a: Row, b: Row) => String(b.date || "").localeCompare(String(a.date || "")))
                      .slice(0, 5)
                      .map((row: Row) => (
                        <tr key={row.id || `${row.date}-${row.title}`}>
                          <td data-label="تاریخ">{faDate(row.date)}</td>
                          <td data-label="دسته">{row.reportCategory}</td>
                          <td data-label="شرح / یادداشت"><strong>{row.title || "—"}</strong>{row.note ? <small className="mr-cell-note">{row.note}</small> : null}</td>
                          <td data-label="مبلغ">{toman(row.reportAmount)}</td>
                          <td><button type="button" onClick={() => onAction?.({ type: "edit", target: "expense", row })}>ویرایش</button></td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          <Empty>در این بازه خرید یا هزینه کاری ثبت نشده است.</Empty>
        )}
      </Section>

      <div className="mr-two-col mr-action-tables">
        <Section
          title="مطالبات نیازمند پیگیری"
          subtitle="ابتدا مشتریان دارای بدهی سررسیدگذشته نمایش داده می‌شوند."
          action={<button type="button" className="mr-link-button" onClick={() => onAction?.({ type: "open", target: "customer" })}>همه مشتریان</button>}
        >
          {customerRows.length ? (
            <div className="mr-table-wrap">
              <table className="mr-table">
                <thead><tr><th>مشتری</th><th>کل بدهی</th><th>سررسیدگذشته</th><th>قدیمی‌ترین</th><th /></tr></thead>
                <tbody>
                  {customerRows.map((row: Row) => (
                    <tr key={row.key || row.customer}>
                      <td data-label="مشتری"><strong>{row.customer}</strong></td>
                      <td data-label="کل بدهی">{toman(row.debt)}</td>
                      <td data-label="سررسیدگذشته" className={row.overdueDebt > 0 ? "mr-danger-text" : ""}>{toman(row.overdueDebt)}</td>
                      <td data-label="قدیمی‌ترین">{faDate(row.oldestOpenDate)}</td>
                      <td><button type="button" onClick={() => onAction?.({ type: "open", target: "customer", row })}>پیگیری</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty>مطالبه بازی برای پیگیری وجود ندارد.</Empty>}
        </Section>

        <Section
          title="پرداختنی‌های تأمین‌کنندگان"
          subtitle="بدهی، پرداخت انجام‌شده و سررسید هر خرید را کنار هم ببینید."
          action={<button type="button" className="mr-link-button" onClick={() => onAction?.({ type: "add", target: "supplier-payable" })}>ثبت بدهی</button>}
        >
          {!supplierState.complete && supplierState.rows.length > 0 && (
            <div className="mr-inline-note">ردیف‌های «نیازمند بررسی» در بدهی قطعی جمع نشده‌اند و باید نقدی یا اعتباری بودنشان مشخص شود.</div>
          )}
          {supplierState.rows.length ? (
            <div className="mr-table-wrap">
              <table className="mr-table">
                <thead><tr><th>تأمین‌کننده</th><th>مانده</th><th>سررسید</th><th>وضعیت</th><th /></tr></thead>
                <tbody>
                  {supplierState.rows.slice(0, 6).map((row: Row) => {
                    const overdue = row.tracked && row.dueDate && row.dueDate < asOf;
                    const unverified = !row.tracked;
                    return (
                      <tr key={row.id || `${row.supplier}-${row.dueDate}`}>
                        <td data-label="تأمین‌کننده"><strong>{row.supplierName || row.supplier || "بدون نام"}</strong></td>
                        <td data-label="مانده">{toman(row.remaining)}</td>
                        <td data-label="سررسید">{faDate(row.dueDate)}</td>
                        <td data-label="وضعیت"><span className={`mr-status ${overdue ? "is-overdue" : ""} ${unverified ? "is-unverified" : ""}`}>{unverified ? "نیازمند بررسی" : overdue ? "گذشته" : row.dueDate ? "باز" : "بدون سررسید"}</span></td>
                        <td><button type="button" onClick={() => onAction?.({ type: "edit", target: "supplier-payable", row })}>ویرایش</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <Empty>بدهی بازی برای تأمین‌کنندگان وجود ندارد.</Empty>}
        </Section>
      </div>

      <Section
        title="مانده دستی حساب‌ها"
        subtitle="این اعداد از مانده‌ای می‌آیند که شما ثبت می‌کنید، نه از اتصال بانکی."
        action={<button type="button" className="mr-link-button" onClick={() => onAction?.({ type: "add", target: "account-balance" })}>به‌روزرسانی مانده</button>}
      >
        {accountState.rows.length ? (
          <div className="mr-account-grid">
            {accountState.rows.map((account: Row) => (
              <article key={account.id} className={account.balance == null ? "is-missing" : ""}>
                <span>{account.bank || "حساب"}</span>
                <h4>{account.accountHolder || "حساب کاری"}</h4>
                <strong>{toman(account.balance)}</strong>
                <small>{account.record ? `آخرین مانده تأییدشده: ${faDate(account.openingDate)}` : "مانده تأییدشده این حساب ثبت نشده"}</small>
                <button type="button" onClick={() => onAction?.({ type: account.record ? "edit" : "add", target: "account-balance", row: account })}>
                  {account.record ? "اصلاح مانده" : "ثبت مانده"}
                </button>
              </article>
            ))}
          </div>
        ) : <Empty>ابتدا حساب‌های کاری را تعریف و مانده امروز آن‌ها را ثبت کنید.</Empty>}
      </Section>
    </div>
  );
}
