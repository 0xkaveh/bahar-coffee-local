import {
  buildCustomerLedger,
  calculatePartnerBalances,
  getExpenseEffect,
} from "./accounting.mjs";

const n = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const normalizedBeanName = (value) =>
  String(value || "")
    .replace(/\u200c/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const beanNamesMatch = (left, right) => {
  const a = normalizedBeanName(left), b = normalizedBeanName(right);
  return Boolean(a && b && (a === b || (a.length >= 3 && b.includes(a)) || (b.length >= 3 && a.includes(b))));
};

const inRange = (date, from, to) =>
  (!from || String(date || "") >= from) && (!to || String(date || "") <= to);

const isCheckMethod = (method) => {
  const value = String(method || "").trim().toLowerCase();
  return value === "check" || value.includes("چک");
};

const isClearedCheck = (status) => {
  const value = String(status || "").replace(/\u200c/g, "").trim().toLowerCase();
  return ["cleared", "cashed", "وصولشده", "وصول شده"].includes(value);
};

const isPendingCheck = (status) => {
  const value = String(status || "").replace(/\u200c/g, "").trim().toLowerCase();
  return ["pending", "received", "deposited", "نزد ما", "در انتظار وصول"].includes(value);
};

const purchaseTotalMillion = (purchase) => {
  if (Number.isFinite(Number(purchase.total))) return n(purchase.total);
  return n(purchase.totalToman) / 1e6;
};

const purchaseUnitToman = (purchase) => {
  const kg = n(purchase?.kg);
  if (n(purchase?.unitPriceToman) > 0) return n(purchase.unitPriceToman);
  if (!(kg > 0)) return 0;
  if (n(purchase?.totalToman) > 0) return n(purchase.totalToman) / kg;
  return purchaseTotalMillion(purchase) * 1e6 / kg;
};

/** Selects the freshest usable actual purchase or verified green-bean quote. */
export function getLatestGreenBeanPrice(data, bean, { asOf } = {}) {
  const cutoff = /^\d{4}-\d{2}-\d{2}$/.test(String(asOf || "")) ? String(asOf) : null,
    candidates = [];
  for (const purchase of data?.purchases || []) {
    if (!beanNamesMatch(purchase.bean, bean)) continue;
    const priceToman = purchaseUnitToman(purchase), date = String(purchase.date || "").slice(0, 10);
    if (!(priceToman > 0) || (cutoff && date && date > cutoff)) continue;
    candidates.push({
      bean,
      priceToman,
      date,
      source: "purchase",
      sourceLabel: "آخرین خرید واقعی",
      sourceId: purchase.id ?? null,
    });
  }
  for (const quote of data?.supplierQuotes || []) {
    if (!beanNamesMatch(quote.bean || quote.item || quote.product, bean)) continue;
    if (quote.stage && quote.stage !== "green") continue;
    if (quote.stale === true || quote.outlier || quote.unitUnconfirmed || quote.confidence === "review") continue;
    const priceToman = n(quote.priceTomanPerKg ?? quote.priceToman ?? quote.price),
      date = String(quote.observedAt || quote.fetchedAt || quote.observedDay || quote.date || "").slice(0, 10);
    if (!(priceToman > 0) || (cutoff && date && date > cutoff)) continue;
    candidates.push({
      bean,
      priceToman,
      date,
      source: "supplier",
      sourceLabel: "قیمت معتبر تأمین‌کننده",
      sourceId: quote.sourceId ?? quote.id ?? null,
    });
  }
  return candidates.sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || "")) ||
    (a.source === "purchase" ? -1 : 1),
  )[0] || null;
}

/** Builds a weighted per-kilo recommendation using the user's +loss% then +profit% rule. */
export function suggestProductPrice(
  data,
  formula,
  { roastLossPercent = 12, profitPercent = 25, asOf } = {},
) {
  const parts = Array.isArray(formula) ? formula.filter((part) => n(part?.pct) > 0) : [],
    percentTotal = parts.reduce((sum, part) => sum + n(part.pct), 0),
    lines = parts.map((part) => {
      const price = getLatestGreenBeanPrice(data, part.bean, { asOf });
      return {
        bean: part.bean,
        pct: n(part.pct),
        price,
        weightedToman: price ? price.priceToman * n(part.pct) / 100 : 0,
      };
    }),
    missingBeans = lines.filter((line) => !line.price).map((line) => line.bean),
    complete = parts.length > 0 && Math.abs(percentTotal - 100) < 1e-9 && missingBeans.length === 0,
    weightedGreenToman = lines.reduce((sum, line) => sum + line.weightedToman, 0),
    lossRate = Math.max(n(roastLossPercent), 0) / 100,
    profitRate = Math.max(n(profitPercent), 0) / 100,
    roastAdjustedToman = weightedGreenToman * (1 + lossRate),
    rawSuggestedToman = roastAdjustedToman * (1 + profitRate),
    suggestedToman = complete ? Math.round(rawSuggestedToman / 1000) * 1000 : 0;
  return {
    complete,
    percentTotal,
    lines,
    missingBeans,
    roastLossPercent: Math.max(n(roastLossPercent), 0),
    profitPercent: Math.max(n(profitPercent), 0),
    weightedGreenToman,
    roastAdjustedToman,
    rawSuggestedToman,
    suggestedToman,
  };
}

const sameProduct = (record, product) => {
  if (record?.productId != null && product?.id != null)
    return String(record.productId) === String(product.id);
  return String(record?.product || record?.productName || "") === String(product?.name || "");
};
const sameHistoryProduct = (left, right) => {
  if (left?.productId != null && right?.productId != null)
    return String(left.productId) === String(right.productId);
  return String(left?.product || left?.productName || "") ===
    String(right?.product || right?.productName || "");
};

const dateDaysBefore = (isoDate, days) => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
};

/** Returns null when no real, positive comparison baseline exists. */
export function priceDeltaPercent(currentPrice, referencePrice) {
  const current = Number(currentPrice);
  const reference = Number(referencePrice);
  if (!Number.isFinite(current) || !Number.isFinite(reference) || reference <= 0)
    return null;
  return ((current - reference) / reference) * 100;
}

/**
 * Replaces a product's price record for the same calendar day. Older days are
 * preserved so the UI can compare against genuine history instead of inventing
 * a migration baseline.
 */
export function upsertDailyProductPrice(history, record) {
  const rows = Array.isArray(history) ? history : [];
  let replaced = false;
  const next = [];
  for (const row of rows) {
    if (
      sameHistoryProduct(row, record) &&
      String(row.effectiveDate || row.date || "") ===
        String(record.effectiveDate || record.date || "")
    ) {
      if (!replaced) {
        next.push({ ...row, ...record, id: row.id ?? record.id });
        replaced = true;
      }
      continue;
    }
    next.push(row);
  }
  if (!replaced) next.push(record);
  return next;
}

/** Compares the current price with carry-forward baselines for D-1 and D-7. */
export function getProductPriceComparison(history, product, currentPrice, asOfDate) {
  const validAsOfDate = /^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || ""))
      ? String(asOfDate)
      : "",
    byDate = new Map();
  for (const row of Array.isArray(history) ? history : []) {
    const price = Number(row?.priceTomanPerKg ?? row?.priceToman ?? row?.price);
    const date = String(row?.effectiveDate || row?.date || "");
    if (
      !sameProduct(row, product) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      (validAsOfDate && date > validAsOfDate) ||
      !(price > 0)
    )
      continue;
    byDate.set(date, { ...row, date, priceToman: price });
  }
  const rows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const latest = rows.at(-1) || null,
    comparisonDate = validAsOfDate || latest?.date || "",
    dayLimit = comparisonDate ? dateDaysBefore(comparisonDate, 1) : "",
    previous = dayLimit
      ? [...rows].reverse().find((row) => row.date <= dayLimit) || null
      : null,
    weekLimit = comparisonDate ? dateDaysBefore(comparisonDate, 7) : "";
  const weekAgo = weekLimit
    ? [...rows].reverse().find((row) => row.date <= weekLimit) || null
    : null;
  return {
    latest,
    previous,
    weekAgo,
    previousDeltaPercent: priceDeltaPercent(currentPrice, previous?.priceToman),
    weekDeltaPercent: priceDeltaPercent(currentPrice, weekAgo?.priceToman),
  };
}

export function getEffectiveProductPrice(
  history,
  product,
  fallbackPrice,
  asOfDate,
) {
  const byDate = new Map();
  for (const row of Array.isArray(history) ? history : []) {
    const date = String(row?.effectiveDate || row?.date || ""),
      price = Number(row?.priceTomanPerKg ?? row?.priceToman ?? row?.price);
    if (
      !sameProduct(row, product) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date > String(asOfDate || "") ||
      !(price > 0)
    )
      continue;
    byDate.set(date, { ...row, date, priceToman: price });
  }
  const record = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  ).at(-1) || null;
  return {
    price: record?.priceToman ?? Math.max(n(fallbackPrice), 0),
    record,
  };
}

/**
 * Reconstructs finished-product stock from production (mixes) and sales. Mixes
 * are applied before sales on the same date, matching the workshop workflow.
 */
export function reconstructProductStock(data, productOrName) {
  const product =
      typeof productOrName === "object"
        ? productOrName
        : (data?.products || []).find((row) => row.name === productOrName),
    productName = product?.name || String(productOrName || "");
  const events = [
    ...(data?.mixes || [])
      .filter((row) => row.product === productName)
      .map((row, index) => ({
        date: String(row.date || ""),
        id: row.id ?? index,
        order: 0,
        delta: Math.max(n(row.kg), 0),
      })),
    ...(data?.sales || []).flatMap((row, index) =>
      getSaleItems(row)
        .filter((item) => item.product === productName)
        .map((item, itemIndex) => ({
          date: String(row.date || ""),
          id: `${row.id ?? index}-${itemIndex}`,
          order: 1,
          delta: -Math.max(n(item.kg), 0),
        })),
    ),
  ].sort((a, b) => {
    const byDate = a.date.localeCompare(b.date);
    if (byDate) return byDate;
    if (a.order !== b.order) return a.order - b.order;
    return String(a.id).localeCompare(String(b.id), "en", { numeric: true });
  });

  let rawCurrentKg = 0;
  let historicalPeakKg = 0;
  let stockAfterLatestProductionKg = 0;
  for (const event of events) {
    rawCurrentKg += event.delta;
    historicalPeakKg = Math.max(historicalPeakKg, rawCurrentKg);
    if (event.order === 0) stockAfterLatestProductionKg = rawCurrentKg;
  }
  const currentKg = Math.max(rawCurrentKg, 0);
  const configuredTargetKg = Number(product?.stockTargetKg ?? product?.targetStockKg),
    referenceKg = configuredTargetKg > 0
      ? configuredTargetKg
      : Math.max(stockAfterLatestProductionKg, 0),
    referenceKind = configuredTargetKg > 0 ? "target" : "latest-production";
  const remainingPercent = referenceKg > 0
    ? Math.min(Math.max((currentKg / referenceKg) * 100, 0), 100)
    : 0;
  const status = currentKg <= 0 ? "out" : remainingPercent <= 10 ? "low" : "ok";
  return {
    currentKg,
    rawCurrentKg,
    referenceKg,
    referenceKind,
    historicalPeakKg,
    stockAfterLatestProductionKg,
    remainingPercent,
    status,
    needsRestock: status !== "ok",
  };
}

/** Returns normalized invoice lines while keeping legacy single-product invoices readable. */
export function getSaleItems(sale) {
  if (Array.isArray(sale?.items) && sale.items.length)
    return sale.items.map((item, index) => {
      const productTotal = Math.max(
        n(item.productTotal) || (n(item.kg) * n(item.pricePerKg)) / 1e6,
        0,
      );
      return {
        ...item,
        id: item.id ?? `${sale.id ?? "sale"}-item-${index}`,
        product: item.product || item.productName || "",
        roastLevel: item.roastLevel || sale.roastLevel || "",
        kg: Math.max(n(item.kg), 0),
        pricePerKg: Math.max(n(item.pricePerKg), 0),
        productTotal,
        netProductTotal: item.netProductTotal == null
          ? productTotal
          : Math.max(n(item.netProductTotal), 0),
        cogsTotal: item.cogsTotal == null ? null : Math.max(n(item.cogsTotal), 0),
        cogsPerKg: item.cogsPerKg == null ? null : Math.max(n(item.cogsPerKg), 0),
        cogsComplete: item.cogsComplete,
        cogsVersion: item.cogsVersion,
        cogsMissingBeans: Array.isArray(item.cogsMissingBeans) ? item.cogsMissingBeans : [],
        formulaSnapshot: Array.isArray(item.formulaSnapshot) ? item.formulaSnapshot : undefined,
        roastYield: item.roastYield,
        roastCostFactor: item.roastCostFactor,
      };
    });
  if (!sale?.product && !(n(sale?.kg) > 0)) return [];
  return [{
    id: `${sale?.id ?? "legacy"}-item-0`,
    product: sale?.product || "",
    roastLevel: sale?.roastLevel || "",
    kg: Math.max(n(sale?.kg), 0),
    pricePerKg: Math.max(n(sale?.pricePerKg), 0),
    productTotal: Math.max(n(sale?.productTotal), 0),
    netProductTotal: Math.max(
      sale?.netProductTotal == null ? n(sale?.productTotal) : n(sale.netProductTotal),
      0,
    ),
    cogsTotal: sale?.cogsTotal == null ? null : Math.max(n(sale.cogsTotal), 0),
    cogsPerKg: sale?.cogsPerKg == null ? null : Math.max(n(sale.cogsPerKg), 0),
    cogsComplete: sale?.cogsComplete,
    cogsVersion: sale?.cogsVersion,
    cogsMissingBeans: Array.isArray(sale?.cogsMissingBeans) ? sale.cogsMissingBeans : [],
    formulaSnapshot: Array.isArray(sale?.formulaSnapshot) ? sale.formulaSnapshot : undefined,
    roastYield: sale?.roastYield,
    roastCostFactor: sale?.roastCostFactor,
  }];
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b),
    middle = Math.floor(sorted.length / 2);
  if (!sorted.length) return 0;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function sanitizeSupplierQuotes(quotes) {
  return (Array.isArray(quotes) ? quotes : []).filter(
    (quote) =>
      quote?.sourceId !== "velvo-telegram" ||
      (quote?.stage === "green" &&
        !/\/295(?:\D|$)/.test(String(quote?.link || ""))),
  );
}

/**
 * Keeps 180 days of supplier observations, replaces duplicate source/bean/day
 * rows, and marks quotes more than 25% away from the current per-bean median.
 * These observations are deliberately separate from purchases and COGS.
 */
export function mergeSupplierQuotes(
  existing,
  incoming,
  { nowIso = new Date().toISOString(), retentionDays = 180, staleDays = 7 } = {},
) {
  const now = new Date(nowIso),
    cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - retentionDays);
  const cutoffDay = cutoff.toISOString().slice(0, 10),
    byKey = new Map();

  for (const original of sanitizeSupplierQuotes([
    ...(existing || []),
    ...(incoming || []),
  ])) {
    const sourceId = String(original?.sourceId || ""),
      bean = String(original?.bean || original?.item || ""),
      priceTomanPerKg = Number(
        original?.priceTomanPerKg ?? original?.priceToman ?? original?.price,
      ),
      observedAt = original?.observedAt || null,
      fetchedAt =
        original?.fetchedAt ||
        observedAt ||
        (original?.date ? `${original.date}T00:00:00.000Z` : nowIso),
      observedDay = String(
        original?.observedDay || observedAt || fetchedAt,
      ).slice(0, 10);
    if (!sourceId || !bean || !(priceTomanPerKg > 0) || observedDay < cutoffDay)
      continue;
    const key = `${sourceId}|${bean}|${observedDay}`,
      previous = byKey.get(key);
    byKey.set(key, {
      ...previous,
      ...original,
      id: previous?.id ?? original.id ?? key,
      sourceId,
      bean,
      priceTomanPerKg,
      observedAt,
      observedDay,
      fetchedAt,
    });
  }

  const rows = [...byKey.values()],
    latestBySourceBean = new Map();
  for (const row of rows) {
    const comparisonKey = `${row.stage || "unknown"}|${row.bean}|${row.grade || ""}`,
      key = `${row.sourceId}|${comparisonKey}`,
      previous = latestBySourceBean.get(key),
      timestamp = String(row.observedAt || row.fetchedAt || row.observedDay);
    if (
      !previous ||
      timestamp > String(previous.observedAt || previous.fetchedAt || previous.observedDay)
    )
      latestBySourceBean.set(key, row);
  }
  const staleValue = (row) => {
      const observedTime = row.observedAt ? new Date(row.observedAt).getTime() : NaN;
      return Number.isFinite(observedTime)
        ? now.getTime() - observedTime > staleDays * 86_400_000
        : null;
    },
    pricesByBean = new Map();
  for (const row of latestBySourceBean.values()) {
    if (staleValue(row) !== false || Boolean(row.unitUnconfirmed)) continue;
    const comparisonKey = `${row.stage || "unknown"}|${row.bean}|${row.grade || ""}`,
      prices = pricesByBean.get(comparisonKey) || [];
    prices.push(row.priceTomanPerKg);
    pricesByBean.set(comparisonKey, prices);
  }
  const medians = new Map(
    [...pricesByBean].map(([bean, prices]) => [bean, median(prices)]),
  );

  return rows
    .map((row) => {
      const medianKey = `${row.stage || "unknown"}|${row.bean}|${row.grade || ""}`,
        medianTomanPerKg = medians.get(medianKey) || null,
        deviationPercent = medianTomanPerKg
          ? (Math.abs(row.priceTomanPerKg - medianTomanPerKg) /
              medianTomanPerKg) *
            100
          : null,
        outlier = medianTomanPerKg != null && deviationPercent > 25,
        stale = staleValue(row),
        needsInquiry = outlier || Boolean(row.unitUnconfirmed) || stale === true;
      return {
        ...row,
        stale,
        medianKey,
        medianTomanPerKg,
        deviationPercent,
        outlier,
        needsInquiry,
        status: needsInquiry ? "needs_inquiry" : "ok",
      };
    })
    .sort((a, b) =>
      String(b.observedAt || b.fetchedAt).localeCompare(
        String(a.observedAt || a.fetchedAt),
      ),
    );
}

export function estimateCogsPerKgDetailed(
  data,
  productName,
  { asOf, formula: formulaOverride } = {},
) {
  const product = (data.products || []).find((item) => item.name === productName),
    formula = Array.isArray(formulaOverride) && formulaOverride.length
      ? formulaOverride
      : product?.formula,
    components = Array.isArray(formula)
      ? formula.filter((component) => n(component?.pct) > 0)
      : [],
    percentTotal = components.reduce((sum, component) => sum + n(component.pct), 0),
    lines = components.map((component) => {
      const purchases = (data.purchases || []).filter(
          (purchase) =>
            beanNamesMatch(purchase.bean, component.bean) &&
            (!asOf || !purchase.date || String(purchase.date) <= String(asOf)),
        ),
        greenKg = purchases.reduce((total, purchase) => total + Math.max(n(purchase.kg), 0), 0),
        greenCost = purchases.reduce(
          (total, purchase) => total + Math.max(purchaseTotalMillion(purchase), 0),
          0,
        ),
        greenUnitCost = greenKg > 0 ? greenCost / greenKg : 0,
        roastedUnitCost = greenKg > 0 ? greenUnitCost * 1.12 : 0;
      return {
        bean: component.bean,
        pct: n(component.pct),
        greenKg,
        greenCost,
        greenUnitCost,
        roastedUnitCost,
        weightedCost: roastedUnitCost * n(component.pct) / 100,
        complete: greenKg > 0 && greenCost > 0,
      };
    }),
    missingBeans = lines.filter((line) => !line.complete).map((line) => line.bean),
    complete = components.length > 0 && Math.abs(percentTotal - 100) < 1e-9 && missingBeans.length === 0;
  return {
    product: productName,
    complete,
    percentTotal,
    missingBeans,
    lines,
    roastLossPercent: 12,
    roastYield: 0.88,
    roastCostFactor: 1.12,
    costPerKg: complete ? lines.reduce((sum, line) => sum + line.weightedCost, 0) : 0,
  };
}

export function estimateFallbackCogsPerKg(data, productName, options = {}) {
  return estimateCogsPerKgDetailed(data, productName, options).costPerKg;
}

/** Freezes legacy invoices once so later catalog or purchase changes stay prospective. */
export function snapshotLegacySales(data) {
  return (data.sales || []).map((sale) => {
    const rawItems = getSaleItems(sale),
        items = rawItems.map((item) => {
          const product = (data.products || []).find((row) => row.name === item.product),
            legacyProductTotal = rawItems.length === 1
              ? Math.max(n(sale.total) - (sale.shippingPayer === "با مشتری" ? Math.max(n(sale.shippingCost), 0) : 0), 0)
              : 0,
            pricePerKg = item.pricePerKg > 0
              ? item.pricePerKg
              : legacyProductTotal > 0 && item.kg > 0
                ? legacyProductTotal * 1e6 / item.kg
                : Math.max(n(product?.price), 0),
          productTotal = item.productTotal > 0
            ? item.productTotal
            : legacyProductTotal > 0
              ? legacyProductTotal
              : item.kg * pricePerKg / 1e6,
          cogsEstimate = estimateCogsPerKgDetailed(data, item.product, {
            asOf: sale.date,
            formula: item.formulaSnapshot || product?.formula,
          }),
          hasTrustedSnapshot = Number(item.cogsVersion) >= 2 && item.cogsComplete !== false,
          cogsTotal = hasTrustedSnapshot
            ? Math.max(n(item.cogsTotal), 0)
            : cogsEstimate.complete
              ? item.kg * cogsEstimate.costPerKg
              : item.cogsTotal != null
                ? Math.max(n(item.cogsTotal), 0)
                : 0;
        return {
          ...item,
          pricePerKg,
          productTotal,
          cogsTotal,
          cogsPerKg: item.kg > 0 ? cogsTotal / item.kg : 0,
          cogsComplete: hasTrustedSnapshot || cogsEstimate.complete,
          cogsVersion: hasTrustedSnapshot ? Number(item.cogsVersion) : cogsEstimate.complete ? 2 : 1,
          cogsMissingBeans: cogsEstimate.missingBeans,
          formulaSnapshot: item.formulaSnapshot || (product?.formula || []).map((part) => ({ ...part })),
          roastYield: 0.88,
          roastCostFactor: 1.12,
        };
      }),
      kg = items.reduce((sum, item) => sum + item.kg, 0),
      shippingInTotal =
        sale.shippingPayer === "با مشتری" ? Math.max(n(sale.shippingCost), 0) : 0,
      productTotal = items.reduce((sum, item) => sum + item.productTotal, 0),
      cogsTotal = items.reduce((sum, item) => sum + n(item.cogsTotal), 0),
      listTotal = productTotal + shippingInTotal,
      hasExplicitFinalTotal = sale.listTotal != null || sale.discountAmount != null,
      total = hasExplicitFinalTotal
        ? Math.min(Math.max(n(sale.total), 0), listTotal)
        : listTotal,
      discountAmount = Math.max(listTotal - total, 0),
      netProductBudget = Math.max(total - shippingInTotal, 0),
      netRatio = productTotal > 0 ? Math.min(netProductBudget / productTotal, 1) : 0,
      pricedItems = items.map((item) => ({
        ...item,
        netProductTotal: item.productTotal * netRatio,
      }));
    return {
      ...sale,
      items: pricedItems,
      kg,
      product: pricedItems.length === 1 ? pricedItems[0].product : `${pricedItems.length} قلم محصول`,
      roastLevel: pricedItems.length === 1 ? pricedItems[0].roastLevel : "ترکیبی",
      pricePerKg: pricedItems.length === 1 ? pricedItems[0].pricePerKg : 0,
      productTotal,
      cogsTotal,
      cogsComplete: items.every((item) => item.cogsComplete !== false),
      cogsMissingBeans: [...new Set(items.flatMap((item) => item.cogsMissingBeans || []))],
      listTotal,
      discountAmount,
      total,
    };
  });
}

const saleCogs = (data, sale) =>
  Number.isFinite(Number(sale.cogsTotal))
    ? Number(sale.cogsTotal)
    : getSaleItems(sale).reduce(
        (sum, item) =>
          sum + (item.cogsTotal != null
            ? n(item.cogsTotal)
            : n(item.kg) * estimateFallbackCogsPerKg(data, item.product)),
        0,
      );

/**
 * Financial values use the app's current unit: million tomans.
 * Cleared receipts are allocated FIFO to invoices of the same customer.
 */
export function calculateFinancials(data, { from, to } = {}) {
  const sales = (data.sales || [])
    .filter((sale) => inRange(sale.date, from, to))
    .map((sale, index) => ({
      ...sale,
      _index: index,
      _revenue: n(sale.total),
      _cogs: saleCogs(data, sale),
      _allocated: 0,
    }))
    .sort((a, b) => {
      const byDate = String(a.date || "").localeCompare(String(b.date || ""));
      if (byDate) return byDate;
      const byId = String(a.id ?? "").localeCompare(String(b.id ?? ""), "en", {
        numeric: true,
      });
      return byId || a._index - b._index;
    });

  const clearedEvents = [];
  for (const receipt of data.receipts || []) {
    if (!isCheckMethod(receipt.method) && inRange(receipt.date, from, to)) {
      clearedEvents.push({
        customer: receipt.customer,
        amount: Math.max(n(receipt.amount), 0),
        date: receipt.date,
        id: receipt.id,
        saleId: receipt.saleId ?? receipt.invoiceId ?? null,
      });
    }
  }
  for (const check of data.checks || []) {
    const date = check.clearedDate || check.date || check.receivedDate || check.due;
    if (isClearedCheck(check.status) && inRange(date, from, to)) {
      clearedEvents.push({
        customer: check.customer,
        amount: Math.max(n(check.amount), 0),
        date,
        id: check.id,
        saleId: check.saleId ?? check.invoiceId ?? null,
      });
    }
  }
  clearedEvents.sort((a, b) =>
    String(a.date || "").localeCompare(String(b.date || "")) ||
    String(a.id ?? "").localeCompare(String(b.id ?? ""), "en", { numeric: true }),
  );

  for (const event of clearedEvents) {
    let remaining = event.amount;
    const allocate = (sale) => {
      if (remaining <= 0 || sale.customer !== event.customer) return;
      const open = Math.max(sale._revenue - sale._allocated, 0),
        allocated = Math.min(open, remaining);
      sale._allocated += allocated;
      remaining -= allocated;
    };
    if (event.saleId != null) {
      const target = sales.find((sale) =>
        String(sale.id) === String(event.saleId) && sale.customer === event.customer,
      );
      if (target) allocate(target);
    }
    for (const sale of sales) {
      if (remaining <= 0) break;
      allocate(sale);
    }
  }

  const revenue = sales.reduce((sum, sale) => sum + sale._revenue, 0);
  const cogs = sales.reduce((sum, sale) => sum + sale._cogs, 0);
  const linkedPurchaseIds = new Set(
      (data.purchases || [])
        .filter((purchase) => purchase.id != null)
        .map((purchase) => String(purchase.id)),
    ),
    expenses = (data.expenses || [])
      .filter((expense) => inRange(expense.date, from, to))
      .reduce(
        (sum, expense) =>
          sum + getExpenseEffect(expense, { linkedPurchaseIds }).businessExpense,
        0,
      );
  const clearedCash = clearedEvents.reduce((sum, event) => sum + event.amount, 0);
  const pendingChecks = (data.checks || [])
    .filter((check) => {
      const date = check.receivedDate || check.date || check.due;
      return isPendingCheck(check.status) && inRange(date, from, to);
    })
    .reduce((sum, check) => sum + Math.max(n(check.amount), 0), 0);
  const customerLedger = buildCustomerLedger(data, { asOf: to }),
    settledSaleIds = new Set(
      customerLedger.invoices
        .filter((invoice) => invoice.total > 0 && invoice.open <= 1e-9)
        .map((invoice) => String(invoice.saleId)),
    ),
    settledSales = sales.filter(
      (sale) => sale._revenue > 0 && settledSaleIds.has(String(sale.id)),
    );
  const settledRevenue = settledSales.reduce((sum, sale) => sum + sale._revenue, 0);
  const settledCogs = settledSales.reduce((sum, sale) => sum + sale._cogs, 0);
  const partnerBalances = calculatePartnerBalances(data, {
    from,
    to,
    revenue,
    cogs,
    cogsComplete: sales.every((sale) => sale.cogsComplete !== false),
  }),
    distributableBeforeInvestor = Math.max(settledRevenue - settledCogs - expenses, 0),
    investorObligation = partnerBalances.investorObligation,
    distributable = Math.max(distributableBeforeInvestor - investorObligation, 0),
    ownerRate = Math.min(Math.max(n(data.settings?.split), 0), 100) / 100,
    ownerShare = distributable * ownerRate,
    brotherShare = distributable - ownerShare;

  return {
    revenue,
    cogs,
    cogsComplete: partnerBalances.cogsComplete,
    cogsMissingBeans: partnerBalances.cogsMissingBeans,
    grossProfit: revenue - cogs,
    expenses,
    operatingProfit: revenue - cogs - expenses,
    clearedCash,
    receivables: customerLedger.totals.receivables,
    customerCredit: customerLedger.totals.credit,
    pendingCheckCoverage: customerLedger.totals.pendingCoverage,
    uncoveredReceivables: customerLedger.totals.uncoveredReceivables,
    overdueReceivables: customerLedger.totals.overdueReceivables,
    customerLedger,
    pendingChecks,
    settledRevenue,
    settledCogs,
    distributableBeforeInvestor,
    investorObligation,
    distributable,
    ownerShare,
    brotherShare,
    partnerBalances,
    settledSaleIds: settledSales.map((sale) => sale.id),
  };
}
