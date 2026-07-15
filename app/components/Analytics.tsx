"use client";

import { useMemo, useState } from "react";
import { buildCustomerLedger } from "../lib/accounting.mjs";
import { formatTomanNumber } from "../lib/currency.mjs";
import { calculateFinancials, getSaleItems } from "../lib/finance.mjs";
import "./analytics.css";

type Row = Record<string, any>;
type RangeKey = "all" | "7" | "30" | "90";
type ProductSort = "revenue" | "kg" | "margin";
type CustomerSort = "sales" | "received" | "debt";

type ProductMetric = {
  name: string;
  invoiceIds: Set<string>;
  kg: number;
  revenue: number;
  cogs: number;
  cogsComplete: boolean;
};

type CustomerMetric = {
  name: string;
  invoiceCount: number;
  sales: number;
  received: number | null;
  debt: number;
  averagePurchase: number;
};

type ActionNotice = {
  tone: "danger" | "warning" | "info" | "success";
  title: string;
  detail: string;
};

const MILLION = 1_000_000;
const ALL = "همه";
const number = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const isIsoDate = (value: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
const tehranToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const shiftDate = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const inPeriod = (date: unknown, from?: string, to?: string) => {
  if (!isIsoDate(date)) return true;
  const value = String(date);
  return (!from || value >= from) && (!to || value <= to);
};
const faDate = (date: unknown) =>
  isIsoDate(date)
    ? new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
        year: "numeric",
        month: "short",
        day: "numeric",
      }).format(new Date(`${date}T12:00:00Z`))
    : "بدون تاریخ";
const kgLabel = (value: number) =>
  `${new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 }).format(value)} کیلو`;
const percentLabel = (value: number) =>
  `${new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 }).format(value)}٪`;
const money = (valueInMillions: number) =>
  `${formatTomanNumber(number(valueInMillions) * MILLION)} تومان`;
const itemRevenue = (item: Row) =>
  Math.max(number(item.netProductTotal ?? item.productTotal), 0);
const hasCogsSnapshot = (item: Row) =>
  item.cogsTotal != null &&
  Number.isFinite(Number(item.cogsTotal)) &&
  item.cogsComplete !== false;

function scopedSale(sale: Row, selectedProduct: string) {
  const allItems = getSaleItems(sale);
  const items =
    selectedProduct === ALL
      ? allItems
      : allItems.filter((item: Row) => item.product === selectedProduct);
  if (!items.length) return null;
  if (selectedProduct === ALL) return sale;

  const total = items.reduce((sum: number, item: Row) => sum + itemRevenue(item), 0);
  const cogsTotal = items.reduce(
    (sum: number, item: Row) => sum + Math.max(number(item.cogsTotal), 0),
    0,
  );
  return {
    ...sale,
    items,
    product: selectedProduct,
    kg: items.reduce((sum: number, item: Row) => sum + number(item.kg), 0),
    productTotal: total,
    listTotal: total,
    discountAmount: 0,
    total,
    shippingCost: 0,
    shippingPayer: "با فروشنده",
    cogsTotal,
    cogsComplete: items.every(hasCogsSnapshot),
    cogsMissingBeans: [...new Set(items.flatMap((item: Row) => item.cogsMissingBeans || []))],
  };
}

function enumerateDates(from: string, to: string) {
  const dates: string[] = [];
  for (let date = from; date <= to && dates.length < 31; date = shiftDate(date, 1)) {
    dates.push(date);
  }
  return dates;
}

export function estimateCogsPerKg(data: Row, product: string) {
  const relevantItems = (data.sales || [])
    .flatMap((sale: Row) => getSaleItems(sale))
    .filter((item: Row) => item.product === product && hasCogsSnapshot(item) && number(item.kg) > 0);
  const kg = relevantItems.reduce((sum: number, item: Row) => sum + number(item.kg), 0);
  const cogs = relevantItems.reduce(
    (sum: number, item: Row) => sum + number(item.cogsTotal),
    0,
  );
  return kg > 0 ? cogs / kg : 0;
}

export default function Analytics({ data }: { data: Row }) {
  const [range, setRange] = useState<RangeKey>("30");
  const [product, setProduct] = useState(ALL);
  const [customer, setCustomer] = useState(ALL);
  const [productSort, setProductSort] = useState<ProductSort>("revenue");
  const [customerSort, setCustomerSort] = useState<CustomerSort>("sales");

  const today = tehranToday();
  const from = range === "all" ? undefined : shiftDate(today, -(Number(range) - 1));
  const to = today;

  const productOptions = useMemo(
    () =>
      [...new Set([
        ...(data.products || []).map((row: Row) => row.name),
        ...(data.sales || []).flatMap((sale: Row) =>
          getSaleItems(sale).map((item: Row) => item.product),
        ),
      ].filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), "fa")),
    [data.products, data.sales],
  );
  const customerOptions = useMemo(
    () =>
      [...new Set([
        ...(data.customers || []).map((row: Row) => row.name),
        ...(data.sales || []).map((row: Row) => row.customer),
      ].filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), "fa")),
    [data.customers, data.sales],
  );

  const model = useMemo(() => {
    const allScopedSales = (data.sales || [])
      .filter((sale: Row) => customer === ALL || sale.customer === customer)
      .map((sale: Row, index: number) => {
        const scoped = scopedSale(sale, product);
        return scoped
          ? { ...scoped, _analyticsKey: String(scoped.id ?? `legacy-sale-${index}`) }
          : null;
      })
      .filter(Boolean) as Row[];
    const scopedData = {
      ...data,
      sales: allScopedSales,
      receipts:
        customer === ALL
          ? data.receipts || []
          : (data.receipts || []).filter((row: Row) => row.customer === customer),
      checks:
        customer === ALL
          ? data.checks || []
          : (data.checks || []).filter((row: Row) => row.customer === customer),
    };
    const report = calculateFinancials(scopedData, { from, to });
    const visibleSales = allScopedSales.filter((sale: Row) => inPeriod(sale.date, from, to));
    const visibleItems = visibleSales.flatMap((sale: Row) =>
      getSaleItems(sale).map((item: Row) => ({ ...item, _sale: sale })),
    );
    const invoiceCount = visibleSales.length;
    const volumeKg = visibleItems.reduce((sum: number, item: Row) => sum + number(item.kg), 0);
    const cogsComplete =
      !visibleItems.length ||
      (visibleItems.every(hasCogsSnapshot) && report.cogsComplete !== false);
    const cogs = visibleItems.reduce(
      (sum: number, item: Row) => sum + Math.max(number(item.cogsTotal), 0),
      0,
    );
    const missingCogsProducts = [...new Set(
      visibleItems.filter((item: Row) => !hasCogsSnapshot(item)).map((item: Row) => item.product),
    )].filter(Boolean);

    const productsByName = new Map<string, ProductMetric>();
    for (const item of visibleItems) {
      const name = item.product || "بدون نام محصول";
      if (!productsByName.has(name)) {
        productsByName.set(name, {
          name,
          invoiceIds: new Set<string>(),
          kg: 0,
          revenue: 0,
          cogs: 0,
          cogsComplete: true,
        });
      }
      const metric = productsByName.get(name)!;
      metric.invoiceIds.add(String(item._sale?._analyticsKey));
      metric.kg += number(item.kg);
      metric.revenue += itemRevenue(item);
      metric.cogs += Math.max(number(item.cogsTotal), 0);
      metric.cogsComplete = metric.cogsComplete && hasCogsSnapshot(item);
    }

    const ledger = buildCustomerLedger(data, { asOf: to });
    const clearedInPeriod = (ledger.clearedEvents || []).filter(
      (event: Row) =>
        inPeriod(event.date, from, to) &&
        (customer === ALL || event.customer === customer),
    );
    const receivedByCustomer = new Map<string, number>();
    for (const event of clearedInPeriod) {
      const name = event.customer || "بدون مشتری";
      receivedByCustomer.set(name, (receivedByCustomer.get(name) || 0) + number(event.amount));
    }
    const debtByCustomer = new Map<string, number>();
    for (const ledgerCustomer of ledger.customers || []) {
      debtByCustomer.set(
        ledgerCustomer.customer,
        (debtByCustomer.get(ledgerCustomer.customer) || 0) + number(ledgerCustomer.debt),
      );
    }
    const customerSales = new Map<string, { sales: number; invoices: Set<string> }>();
    for (const sale of visibleSales) {
      const name = sale.customer || "بدون مشتری";
      if (!customerSales.has(name)) customerSales.set(name, { sales: 0, invoices: new Set() });
      const metric = customerSales.get(name)!;
      metric.sales += Math.max(number(sale.total), 0);
      metric.invoices.add(String(sale._analyticsKey));
    }
    const customerNames = new Set(customerSales.keys());
    if (product === ALL) {
      for (const ledgerCustomer of ledger.customers || []) {
        if (
          number(ledgerCustomer.debt) > 0 &&
          (customer === ALL || ledgerCustomer.customer === customer)
        ) {
          customerNames.add(ledgerCustomer.customer);
        }
      }
    } else if (customer !== ALL) {
      customerNames.add(customer);
    }
    const customerRows: CustomerMetric[] = [...customerNames].map((name) => {
      const salesMetric = customerSales.get(name);
      const sales = salesMetric?.sales || 0;
      const invoiceTotal = salesMetric?.invoices.size || 0;
      return {
        name,
        invoiceCount: invoiceTotal,
        sales,
        received: product === ALL ? receivedByCustomer.get(name) || 0 : null,
        debt: Math.max(debtByCustomer.get(name) || 0, 0),
        averagePurchase: invoiceTotal ? sales / invoiceTotal : 0,
      };
    });

    const relevantLedgerCustomers = (ledger.customers || []).filter((row: Row) => {
      if (customer !== ALL && row.customer !== customer) return false;
      if (product !== ALL && !customerNames.has(row.customer)) return false;
      return true;
    });
    const overdueDebt = relevantLedgerCustomers.reduce(
      (sum: number, row: Row) => sum + number(row.overdueDebt),
      0,
    );
    const topDebtor = [...relevantLedgerCustomers].sort(
      (a: Row, b: Row) => number(b.overdueDebt) - number(a.overdueDebt),
    )[0];
    const missingDueCount = relevantLedgerCustomers.reduce(
      (sum: number, row: Row) =>
        sum +
        (row.invoices || []).filter(
          (invoice: Row) => number(invoice.open) > 0 && !isIsoDate(invoice.dueDate),
        ).length,
      0,
    );

    const revenue = number(report.revenue);
    const clearedCash = product === ALL ? number(report.clearedCash) : null;
    const collectionRate =
      clearedCash != null && revenue > 0 ? (clearedCash / revenue) * 100 : null;
    const grossProfit = cogsComplete ? revenue - cogs : null;
    const discountTotal =
      product === ALL
        ? visibleSales.reduce((sum: number, sale: Row) => sum + number(sale.discountAmount), 0)
        : 0;
    const listTotal =
      product === ALL
        ? visibleSales.reduce(
            (sum: number, sale: Row) => sum + number(sale.listTotal ?? sale.total),
            0,
          )
        : revenue;
    const discountRate = listTotal > 0 ? (discountTotal / listTotal) * 100 : 0;

    const dailyMap = new Map<string, { date: string; sales: number; kg: number }>();
    for (const sale of visibleSales) {
      if (!isIsoDate(sale.date)) continue;
      if (!dailyMap.has(sale.date)) dailyMap.set(sale.date, { date: sale.date, sales: 0, kg: 0 });
      const day = dailyMap.get(sale.date)!;
      day.sales += Math.max(number(sale.total), 0);
      day.kg += getSaleItems(sale).reduce(
        (sum: number, item: Row) => sum + number(item.kg),
        0,
      );
    }
    const activeDays = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date));
    const trendEnd = range === "all" && activeDays.length ? activeDays.at(-1)!.date : to;
    const requestedTrendStart = shiftDate(trendEnd, -9);
    const trendStart = from && requestedTrendStart < from ? from : requestedTrendStart;
    const trend = enumerateDates(trendStart, trendEnd).map(
      (date) => dailyMap.get(date) || { date, sales: 0, kg: 0 },
    );
    const activeTrendDays = trend.filter((row) => row.sales > 0);
    const latestActiveDay = activeTrendDays.at(-1);
    const previousActiveDay = activeTrendDays.at(-2);
    const trendDelta =
      latestActiveDay && previousActiveDay && previousActiveDay.sales > 0
        ? ((latestActiveDay.sales - previousActiveDay.sales) / previousActiveDay.sales) * 100
        : null;

    const alerts: ActionNotice[] = [];
    if (!invoiceCount) {
      alerts.push({
        tone: "info",
        title: "فروشی در این فیلتر پیدا نشد",
        detail: "بازه یا فیلتر محصول و مشتری را تغییر دهید؛ مانده بدهی همچنان از کل سوابق محاسبه شده است.",
      });
    }
    if (!cogsComplete) {
      alerts.push({
        tone: "danger",
        title: "تحلیل سود متوقف شد",
        detail: `بهای تمام‌شده ثبت‌شده برای ${missingCogsProducts.join("، ") || "بعضی اقلام"} کامل نیست؛ فروش معتبر است اما سود نمایش داده نمی‌شود.`,
      });
    }
    if (overdueDebt > 0) {
      alerts.push({
        tone: "danger",
        title: `${money(overdueDebt)} بدهی سررسیدگذشته`,
        detail: topDebtor?.overdueDebt
          ? `بیشترین مانده سررسیدگذشته مربوط به ${topDebtor.customer} با مبلغ ${money(topDebtor.overdueDebt)} است.`
          : "فهرست مشتریان بدهکار را برای پیگیری وصول بررسی کنید.",
      });
    }
    if (collectionRate != null && collectionRate < 70 && revenue > 0) {
      alerts.push({
        tone: "warning",
        title: `نرخ وصول بازه ${percentLabel(collectionRate)} است`,
        detail: "وصول ثبت‌شده در همین بازه از ۷۰٪ فروش کمتر است؛ فاکتورهای باز را پیگیری کنید.",
      });
    }
    if (collectionRate != null && collectionRate > 110) {
      alerts.push({
        tone: "info",
        title: "وصول از فروش بازه بیشتر است",
        detail: "بخشی از دریافت‌های این بازه احتمالاً بابت بدهی فاکتورهای قدیمی بوده است.",
      });
    }
    if (missingDueCount > 0) {
      alerts.push({
        tone: "warning",
        title: `${new Intl.NumberFormat("fa-IR").format(missingDueCount)} فاکتور باز بدون سررسید`,
        detail: "برای اینکه هشدار بدهی دیرکرد دقیق باشد، تاریخ سررسید این فاکتورها را تکمیل کنید.",
      });
    }
    const leadingCustomer = [...customerRows].sort((a, b) => b.sales - a.sales)[0];
    if (
      customer === ALL &&
      customerRows.filter((row) => row.sales > 0).length > 1 &&
      leadingCustomer?.sales / Math.max(revenue, 1) > 0.5
    ) {
      alerts.push({
        tone: "warning",
        title: "تمرکز فروش روی یک مشتری بالاست",
        detail: `${leadingCustomer.name} حدود ${percentLabel((leadingCustomer.sales / revenue) * 100)} فروش این بازه را ساخته است.`,
      });
    }
    if (discountRate >= 8) {
      alerts.push({
        tone: "info",
        title: `میانگین اثر تخفیف ${percentLabel(discountRate)} است`,
        detail: "حاشیه سود محصولات پرتخفیف را پیش از تکرار قیمت بررسی کنید.",
      });
    }
    if (!alerts.length) {
      alerts.push({
        tone: "success",
        title: "هشدار فوری در این فیلتر دیده نشد",
        detail: "فروش، وصول و کیفیت بهای تمام‌شده در محدوده‌های کنترلی این صفحه هستند.",
      });
    }

    return {
      revenue,
      cogs,
      cogsComplete,
      grossProfit,
      invoiceCount,
      volumeKg,
      averageInvoice: invoiceCount ? revenue / invoiceCount : 0,
      clearedCash,
      collectionRate,
      productRows: [...productsByName.values()],
      customerRows,
      trend,
      trendDelta,
      activeTrendDays: activeTrendDays.length,
      alerts,
    };
  }, [customer, data, from, product, range, to]);

  const productRows = [...model.productRows].sort((a, b) => {
    if (productSort === "kg") return b.kg - a.kg;
    if (productSort === "margin") {
      const aMargin = a.cogsComplete && a.revenue ? (a.revenue - a.cogs) / a.revenue : -Infinity;
      const bMargin = b.cogsComplete && b.revenue ? (b.revenue - b.cogs) / b.revenue : -Infinity;
      return bMargin - aMargin;
    }
    return b.revenue - a.revenue;
  });
  const customerRows = [...model.customerRows].sort((a, b) => {
    if (customerSort === "debt") return b.debt - a.debt;
    if (customerSort === "received") return number(b.received) - number(a.received);
    return b.sales - a.sales;
  });
  const maxTrendSales = Math.max(...model.trend.map((row) => row.sales), 1);
  const rangeLabel =
    range === "all" ? "همه سوابق" : `${new Intl.NumberFormat("fa-IR").format(Number(range))} روز اخیر`;

  return (
    <section className="sales-analytics" dir="rtl">
      <div className="sa-topbar">
        <div>
          <span className="sa-eyebrow">مرکز تصمیم‌گیری فروش</span>
          <h2>تحلیل فروش و وصول</h2>
          <p>
            سود فقط از بهای تمام‌شده ذخیره‌شده روی فاکتور محاسبه می‌شود؛ بدهی، مانده کل مشتری تا امروز است.
          </p>
        </div>
        <div className="sa-filters" aria-label="فیلترهای تحلیل فروش">
          <label>
            <span>بازه</span>
            <select value={range} onChange={(event) => setRange(event.target.value as RangeKey)}>
              <option value="7">۷ روز اخیر</option>
              <option value="30">۳۰ روز اخیر</option>
              <option value="90">۹۰ روز اخیر</option>
              <option value="all">همه سوابق</option>
            </select>
          </label>
          <label>
            <span>محصول</span>
            <select value={product} onChange={(event) => setProduct(event.target.value)}>
              <option value={ALL}>همه محصولات</option>
              {productOptions.map((name) => (
                <option key={String(name)} value={String(name)}>{String(name)}</option>
              ))}
            </select>
          </label>
          <label>
            <span>مشتری</span>
            <select value={customer} onChange={(event) => setCustomer(event.target.value)}>
              <option value={ALL}>همه مشتریان</option>
              {customerOptions.map((name) => (
                <option key={String(name)} value={String(name)}>{String(name)}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="sa-scope-line">
        <span>{rangeLabel}</span>
        <span>{product === ALL ? "همه محصولات" : product}</span>
        <span>{customer === ALL ? "همه مشتریان" : customer}</span>
        <small>به‌روزرسانی از داده‌های ثبت‌شده تا {faDate(to)}</small>
      </div>

      <div className="sa-kpis">
        <Kpi
          label="فروش خالص فاکتورها"
          value={money(model.revenue)}
          detail={`${new Intl.NumberFormat("fa-IR").format(model.invoiceCount)} فاکتور`}
          tone="brown"
        />
        <Kpi
          label="سود ناخالص"
          value={model.cogsComplete ? money(model.grossProfit || 0) : "N/A"}
          detail={model.cogsComplete ? "فروش منهای بهای تمام‌شده" : "COGS ناقص؛ عدد حدس زده نمی‌شود"}
          tone={model.cogsComplete && number(model.grossProfit) < 0 ? "danger" : "green"}
        />
        <Kpi
          label="نرخ وصول بازه"
          value={model.collectionRate == null ? "N/A" : percentLabel(model.collectionRate)}
          detail={
            product === ALL
              ? model.clearedCash != null
                ? `${money(model.clearedCash)} وصول ثبت‌شده`
                : "فروش این بازه صفر است"
              : "وصول به محصول قابل انتساب نیست"
          }
          tone={model.collectionRate != null && model.collectionRate < 70 ? "danger" : "gold"}
        />
        <Kpi
          label="میانگین هر فاکتور"
          value={money(model.averageInvoice)}
          detail="فروش خالص تقسیم بر تعداد فاکتور"
        />
        <Kpi
          label="حجم فروش"
          value={kgLabel(model.volumeKg)}
          detail={model.productRows.length ? `${new Intl.NumberFormat("fa-IR").format(model.productRows.length)} محصول` : "بدون فروش"}
        />
      </div>

      <section className="sa-action-panel" aria-labelledby="sales-action-title">
        <div className="sa-section-head">
          <div>
            <span className="sa-eyebrow">نیازمند توجه</span>
            <h3 id="sales-action-title">هشدارهای عملیاتی</h3>
          </div>
          <small>بر اساس فیلتر فعلی</small>
        </div>
        <div className="sa-alerts">
          {model.alerts.map((notice, index) => (
            <article className={`sa-alert is-${notice.tone}`} key={`${notice.title}-${index}`}>
              <span className="sa-alert-mark" aria-hidden="true">
                {notice.tone === "success" ? "✓" : notice.tone === "info" ? "i" : "!"}
              </span>
              <div>
                <strong>{notice.title}</strong>
                <p>{notice.detail}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <div className="sa-grid">
        <section className="sa-panel sa-trend-panel" aria-labelledby="sales-trend-title">
          <div className="sa-section-head">
            <div>
              <span className="sa-eyebrow">حرکت فروش</span>
              <h3 id="sales-trend-title">روند روزانه جمع‌وجور</h3>
              <p>حداکثر ۱۰ روز تقویمی منتهی به {range === "all" ? "آخرین فروش" : "امروز"}</p>
            </div>
            {model.trendDelta != null && (
              <span className={`sa-delta ${model.trendDelta < 0 ? "is-down" : "is-up"}`}>
                {model.trendDelta > 0 ? "+" : ""}{percentLabel(model.trendDelta)} نسبت به روز فروش قبل
              </span>
            )}
          </div>
          {model.activeTrendDays >= 2 ? (
            <div className="sa-trend-list">
              {model.trend.map((day) => (
                <div className="sa-trend-row" key={day.date}>
                  <time dateTime={day.date}>{faDate(day.date)}</time>
                  <div
                    className="sa-trend-track"
                    role="img"
                    aria-label={`${faDate(day.date)}، فروش ${money(day.sales)}`}
                  >
                    <span style={{ width: `${day.sales ? Math.max((day.sales / maxTrendSales) * 100, 3) : 0}%` }} />
                  </div>
                  <strong>{money(day.sales)}</strong>
                  <small>{kgLabel(day.kg)}</small>
                </div>
              ))}
            </div>
          ) : (
            <div className="sa-empty-compact">
              برای نمایش روند قابل‌اتکا، فروش باید در حداقل دو روز متفاوت ثبت شده باشد.
            </div>
          )}
        </section>

        <section className="sa-panel sa-cost-panel" aria-labelledby="sales-cost-title">
          <div className="sa-section-head">
            <div>
              <span className="sa-eyebrow">کنترل حاشیه</span>
              <h3 id="sales-cost-title">کیفیت سود این بازه</h3>
            </div>
          </div>
          <div className="sa-cost-stack">
            <MetricRow label="فروش خالص" value={money(model.revenue)} />
            <MetricRow
              label="بهای تمام‌شده"
              value={model.cogsComplete ? money(model.cogs) : "N/A"}
              tone={model.cogsComplete ? "" : "danger"}
            />
            <MetricRow
              label="سود ناخالص"
              value={model.cogsComplete ? money(model.grossProfit || 0) : "N/A"}
              tone={model.cogsComplete && number(model.grossProfit) < 0 ? "danger" : "success"}
              strong
            />
            <MetricRow
              label="حاشیه سود ناخالص"
              value={
                model.cogsComplete && model.revenue > 0
                  ? percentLabel((number(model.grossProfit) / model.revenue) * 100)
                  : "N/A"
              }
            />
          </div>
          <p className="sa-method-note">
            هزینه‌های عمومی کارگاه در این صفحه به محصول تخصیص داده نمی‌شوند؛ بنابراین سود اینجا «ناخالص» است.
          </p>
        </section>
      </div>

      <section className="sa-panel sa-table-panel" aria-labelledby="product-performance-title">
        <div className="sa-section-head">
          <div>
            <span className="sa-eyebrow">ترکیب فروش</span>
            <h3 id="product-performance-title">عملکرد محصولات</h3>
            <p>فروش محصول بدون مبلغ ارسال؛ سود هر ردیف فقط با COGS کامل نمایش داده می‌شود.</p>
          </div>
          <label className="sa-sort">
            <span>مرتب‌سازی</span>
            <select value={productSort} onChange={(event) => setProductSort(event.target.value as ProductSort)}>
              <option value="revenue">بیشترین فروش</option>
              <option value="kg">بیشترین وزن</option>
              <option value="margin">بیشترین حاشیه سود</option>
            </select>
          </label>
        </div>
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th scope="col">محصول</th>
                <th scope="col">فروش</th>
                <th scope="col">وزن</th>
                <th scope="col">بهای تمام‌شده</th>
                <th scope="col">سود ناخالص</th>
                <th scope="col">حاشیه</th>
              </tr>
            </thead>
            <tbody>
              {productRows.length ? productRows.map((row) => {
                const profit = row.revenue - row.cogs;
                const margin = row.revenue > 0 ? (profit / row.revenue) * 100 : null;
                return (
                  <tr key={row.name}>
                    <td data-label="محصول"><strong>{row.name}</strong><small>{new Intl.NumberFormat("fa-IR").format(row.invoiceIds.size)} فاکتور</small></td>
                    <td data-label="فروش">{money(row.revenue)}</td>
                    <td data-label="وزن">{kgLabel(row.kg)}</td>
                    <td data-label="بهای تمام‌شده">{row.cogsComplete ? money(row.cogs) : <span className="sa-na">N/A</span>}</td>
                    <td data-label="سود ناخالص" className={row.cogsComplete && profit < 0 ? "is-negative" : ""}>{row.cogsComplete ? money(profit) : <span className="sa-na">N/A</span>}</td>
                    <td data-label="حاشیه">{row.cogsComplete && margin != null ? percentLabel(margin) : <span className="sa-na">N/A</span>}</td>
                  </tr>
                );
              }) : (
                <tr><td colSpan={6} className="sa-empty-cell">در این فیلتر محصول فروخته‌شده‌ای وجود ندارد.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sa-panel sa-table-panel" aria-labelledby="customer-performance-title">
        <div className="sa-section-head">
          <div>
            <span className="sa-eyebrow">فروش و مطالبات</span>
            <h3 id="customer-performance-title">عملکرد مشتریان</h3>
            <p>
              فروش و وصول مربوط به بازه انتخابی است؛ بدهی، مانده کل تا امروز را نشان می‌دهد.
              {product !== ALL && " وصول به یک محصول مشخص قابل تفکیک نیست."}
            </p>
          </div>
          <label className="sa-sort">
            <span>مرتب‌سازی</span>
            <select value={customerSort} onChange={(event) => setCustomerSort(event.target.value as CustomerSort)}>
              <option value="sales">بیشترین فروش</option>
              <option value="received">بیشترین وصول</option>
              <option value="debt">بیشترین بدهی</option>
            </select>
          </label>
        </div>
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th scope="col">مشتری</th>
                <th scope="col">فروش بازه</th>
                <th scope="col">وصول بازه</th>
                <th scope="col">بدهی کل</th>
                <th scope="col">میانگین خرید</th>
              </tr>
            </thead>
            <tbody>
              {customerRows.length ? customerRows.map((row) => (
                <tr key={row.name}>
                  <td data-label="مشتری"><strong>{row.name}</strong><small>{new Intl.NumberFormat("fa-IR").format(row.invoiceCount)} فاکتور در بازه</small></td>
                  <td data-label="فروش بازه">{money(row.sales)}</td>
                  <td data-label="وصول بازه">{row.received == null ? <span className="sa-na">N/A</span> : money(row.received)}</td>
                  <td data-label="بدهی کل" className={row.debt > 0 ? "is-negative" : "is-settled"}>{money(row.debt)}</td>
                  <td data-label="میانگین خرید">{row.invoiceCount ? money(row.averagePurchase) : "—"}</td>
                </tr>
              )) : (
                <tr><td colSpan={5} className="sa-empty-cell">مشتری مرتبطی در این فیلتر پیدا نشد.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}

function Kpi({
  label,
  value,
  detail,
  tone = "neutral",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "neutral" | "brown" | "gold" | "green" | "danger";
}) {
  return (
    <article className={`sa-kpi is-${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function MetricRow({
  label,
  value,
  tone = "",
  strong = false,
}: {
  label: string;
  value: string;
  tone?: "" | "danger" | "success";
  strong?: boolean;
}) {
  return (
    <div className={`${tone ? `is-${tone}` : ""} ${strong ? "is-strong" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
