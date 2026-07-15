import { toGregorian, toJalaali } from "jalaali-js";
import {
  calculateInvestorPortfolio,
  jalaaliPeriodKey,
} from "./management-reporting.mjs";

const n = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const amountMillion = (row, millionKey = "amount", tomanKey = "amountToman") =>
  row?.[tomanKey] != null ? n(row[tomanKey]) / 1e6 : n(row?.[millionKey]);

const saleTotalMillion = (sale) =>
  sale?.totalToman != null ? n(sale.totalToman) / 1e6 : n(sale?.total);

const purchaseTotalMillion = (purchase) =>
  purchase?.totalToman != null
    ? n(purchase.totalToman) / 1e6
    : n(purchase?.total);

export const normalizeCustomerName = (value) =>
  String(value || "")
    .normalize("NFKC")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\u200c/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const normalizeText = normalizeCustomerName;

const validDate = (value) => {
  const text = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
};
const inRange = (date, from, to) =>
  (!from || String(date || "") >= from) && (!to || String(date || "") <= to);

/**
 * Resolves legacy name-only rows and newer id-backed rows to one customer.
 * A name is promoted to an id only when every known occurrence of that name
 * points to the same id, so duplicate/ambiguous names never merge accounts.
 */
export function createCustomerIdentityResolver(data = {}) {
  const idsByName = new Map(),
    namesById = new Map();
  const remember = (idValue, nameValue, authoritativeName = false) => {
    const id = String(idValue ?? "").trim(),
      normalizedName = normalizeText(nameValue);
    if (!id || !normalizedName) return;
    if (!idsByName.has(normalizedName)) idsByName.set(normalizedName, new Set());
    idsByName.get(normalizedName).add(id);
    if (authoritativeName || !namesById.has(id))
      namesById.set(id, String(nameValue || "").trim());
  };

  for (const customer of data?.customers || [])
    remember(customer?.id, customer?.name, true);
  for (const collection of ["sales", "receipts", "checks"])
    for (const row of data?.[collection] || [])
      remember(row?.customerId, row?.customer);

  const resolve = (row) => {
    const explicitId = String(row?.customerId ?? "").trim(),
      normalizedName = normalizeText(row?.customer),
      candidateIds = idsByName.get(normalizedName),
      inferredId = candidateIds?.size === 1 ? [...candidateIds][0] : "",
      id = explicitId || inferredId || null,
      fallbackName = String(row?.customer || "").trim() || "بدون مشتری",
      name = id && namesById.has(id) ? namesById.get(id) : fallbackName;
    return {
      id,
      name,
      key: id ? `id:${id}` : `name:${normalizedName || "بدون مشتری"}`,
    };
  };

  return {
    resolve,
    keyFor: (row) => resolve(row).key,
  };
}

const compareEvents = (a, b) =>
  String(a.date || "").localeCompare(String(b.date || "")) ||
  String(a.id ?? "").localeCompare(String(b.id ?? ""), "en", {
    numeric: true,
  }) ||
  a.index - b.index;

const isCheckMethod = (method) => {
  const value = normalizeText(method);
  return value === "check" || value.includes("چک");
};

const isClearedCheck = (status) =>
  ["cleared", "cashed", "وصولشده", "وصول شده"].includes(
    normalizeText(status),
  );

const isPendingCheck = (status) =>
  ["pending", "received", "deposited", "نزد ما", "در انتظار وصول"].includes(
    normalizeText(status),
  );

const dateDiffDays = (later, earlier) => {
  if (!validDate(later) || !validDate(earlier)) return null;
  const difference =
    new Date(`${later}T00:00:00Z`).getTime() -
    new Date(`${earlier}T00:00:00Z`).getTime();
  return Math.floor(difference / 86_400_000);
};

const agingBucket = (invoice, asOf) => {
  if (!validDate(invoice.dueDate)) return "noDueDate";
  const days = dateDiffDays(asOf, invoice.dueDate);
  if (days == null || days <= 0) return "current";
  if (days <= 30) return "overdue1To30";
  if (days <= 60) return "overdue31To60";
  if (days <= 90) return "overdue61To90";
  return "overdueOver90";
};

/**
 * Builds a lifetime/as-of customer ledger. Cleared funds are allocated FIFO
 * only within the same customer; excess funds remain customer credit and can
 * never hide another customer's debt. Pending checks cover open invoices for
 * visibility but do not count as payment until cleared.
 *
 * All returned monetary values retain the legacy app unit: million tomans.
 */
export function buildCustomerLedger(data, { asOf } = {}) {
  const cutoff = validDate(asOf) ? asOf : null,
    eligibleSaleEntries = (data?.sales || [])
      .map((sale, sourceIndex) => ({ sale, sourceIndex }))
      .filter(({ sale }) => !cutoff || !validDate(sale.date) || sale.date <= cutoff),
    eligibleSales = eligibleSaleEntries.map(({ sale }) => sale),
    eligibleReceipts = (data?.receipts || []).filter((receipt) => {
      const date = receipt.date || "";
      return !isCheckMethod(receipt.method) && validDate(date) && (!cutoff || date <= cutoff);
    }),
    eligibleChecks = (data?.checks || []).filter((check) => {
      const clearedDate = check.clearedDate || check.date || check.receivedDate || check.due || "",
        receivedDate = check.receivedDate || check.date || check.due || "",
        eventDate = isClearedCheck(check.status)
          ? clearedDate
          : isPendingCheck(check.status)
            ? receivedDate
            : "";
      return validDate(eventDate) && (!cutoff || eventDate <= cutoff);
    }),
    customerIdentity = createCustomerIdentityResolver({
      ...data,
      sales: eligibleSales,
      receipts: eligibleReceipts,
      checks: eligibleChecks,
    });
  const anomalies = [],
    saleIds = new Set();
  for (const { sale } of eligibleSaleEntries) {
    if (sale?.id == null) continue;
    const id = String(sale.id),
      key = `sale:${id}`;
    if (saleIds.has(key)) anomalies.push({ id, source: "sale", reason: "duplicate-id", date: sale.date || "" });
    else saleIds.add(key);
  }
  const invoices = eligibleSaleEntries
    .map(({ sale, sourceIndex }, index) => {
      const identity = customerIdentity.resolve(sale);
      return {
        id: sale.id ?? `legacy-sale-${index}`,
        saleId: sale.id ?? `legacy-sale-${index}`,
        customerKey: identity.key,
        customerId: identity.id,
        customer: identity.name,
        date: sale.date || "",
        dueDate: sale.dueDate || sale.paymentDueDate || "",
        total: Math.max(saleTotalMillion(sale), 0),
        paid: 0,
        allocations: [],
        paidAt: null,
        pendingCoverage: 0,
        sourceIndex,
        index,
      };
    })
    .sort(compareEvents);

  const clearedEvents = [];
  const pendingEvents = [];
  const seen = new Set();
  const addEvent = (target, event, kind) => {
    const key = `${kind}:${String(event.id)}`;
    if (seen.has(key)) {
      anomalies.push({
        id: String(event.id),
        source: event.source || kind,
        reason: "duplicate-id",
        date: event.date || "",
      });
      return;
    }
    seen.add(key);
    target.push(event);
  };

  for (const [index, receipt] of eligibleReceipts.entries()) {
    const date = receipt.date || "";
    const identity = customerIdentity.resolve(receipt);
    addEvent(
      clearedEvents,
      {
        id: receipt.id ?? `legacy-receipt-${index}`,
        customerKey: identity.key,
        customerId: identity.id,
        customer: identity.name,
        amount: Math.max(amountMillion(receipt), 0),
        date,
        index,
        source: "receipt",
        saleId: receipt.saleId ?? receipt.invoiceId ?? null,
        method: receipt.method || "",
        paymentAccountId: receipt.paymentAccountId ?? null,
        trackingRef: receipt.trackingRef || receipt.reference || "",
        note: receipt.note || "",
      },
      "receipt",
    );
  }

  for (const [index, check] of eligibleChecks.entries()) {
    const clearedDate =
      check.clearedDate || check.date || check.receivedDate || check.due || "";
    const receivedDate = check.receivedDate || check.date || check.due || "";
    const identity = customerIdentity.resolve(check);
    if (isClearedCheck(check.status)) {
      addEvent(
        clearedEvents,
        {
          id: check.id ?? `legacy-check-${index}`,
          customerKey: identity.key,
          customerId: identity.id,
          customer: identity.name,
          amount: Math.max(amountMillion(check), 0),
          date: clearedDate,
          index,
          source: "check",
          saleId: check.saleId ?? check.invoiceId ?? null,
          method: "چک وصول‌شده",
          paymentAccountId: check.paymentAccountId ?? null,
          trackingRef: check.trackingRef || check.checkNumber || "",
          note: check.note || "",
        },
        "check",
      );
    } else if (isPendingCheck(check.status)) {
      addEvent(
        pendingEvents,
        {
          id: check.id ?? `legacy-check-${index}`,
          customerKey: identity.key,
          customerId: identity.id,
          customer: identity.name,
          amount: Math.max(amountMillion(check), 0),
          date: receivedDate,
          dueDate: check.due || "",
          index,
          source: "check",
          saleId: check.saleId ?? check.invoiceId ?? null,
        },
        "pending-check",
      );
    }
  }

  clearedEvents.sort(compareEvents);
  pendingEvents.sort(compareEvents);

  const creditByCustomer = new Map();
  for (const event of clearedEvents) {
    let remaining = event.amount;
    const allocate = (invoice) => {
      if (remaining <= 0 || invoice.customerKey !== event.customerKey) return;
      const open = Math.max(invoice.total - invoice.paid, 0),
        allocated = Math.min(open, remaining);
      invoice.paid += allocated;
      if (allocated > 0) {
        invoice.allocations.push({
          eventId: event.id,
          date: event.date,
          source: event.source,
          method: event.method,
          paymentAccountId: event.paymentAccountId,
          trackingRef: event.trackingRef,
          note: event.note,
          amount: allocated,
        });
        if (invoice.paid >= invoice.total - 1e-9) invoice.paidAt = event.date || null;
      }
      remaining -= allocated;
    };
    if (event.saleId != null) {
      const target = invoices.find((invoice) =>
        String(invoice.saleId) === String(event.saleId) && invoice.customerKey === event.customerKey,
      );
      if (target) allocate(target);
    }
    for (const invoice of invoices) {
      if (remaining <= 0) break;
      allocate(invoice);
    }
    if (remaining > 0)
      creditByCustomer.set(
        event.customerKey,
        (creditByCustomer.get(event.customerKey) || 0) + remaining,
      );
  }

  const pendingUnusedByCustomer = new Map();
  for (const event of pendingEvents) {
    let remaining = event.amount;
    const cover = (invoice) => {
      if (remaining <= 0 || invoice.customerKey !== event.customerKey) return;
      const uncovered = Math.max(
          invoice.total - invoice.paid - invoice.pendingCoverage,
          0,
        ),
        allocated = Math.min(uncovered, remaining);
      invoice.pendingCoverage += allocated;
      remaining -= allocated;
    };
    if (event.saleId != null) {
      const target = invoices.find((invoice) =>
        String(invoice.saleId) === String(event.saleId) && invoice.customerKey === event.customerKey,
      );
      if (target) cover(target);
    }
    for (const invoice of invoices) {
      if (remaining <= 0) break;
      cover(invoice);
    }
    if (remaining > 0)
      pendingUnusedByCustomer.set(
        event.customerKey,
        (pendingUnusedByCustomer.get(event.customerKey) || 0) + remaining,
      );
  }

  const effectiveAsOf = cutoff || new Date().toISOString().slice(0, 10);
  const agingTemplate = () => ({
    current: 0,
    overdue1To30: 0,
    overdue31To60: 0,
    overdue61To90: 0,
    overdueOver90: 0,
    noDueDate: 0,
  });
  const byCustomerMap = new Map();
  const ensureCustomer = (row) => {
    if (!byCustomerMap.has(row.customerKey))
      byCustomerMap.set(row.customerKey, {
        key: row.customerKey,
        customerId: row.customerId ?? null,
        customer: row.customer || "بدون مشتری",
        invoices: [],
        debt: 0,
        credit: creditByCustomer.get(row.customerKey) || 0,
        pendingChecks: 0,
        pendingCoverage: 0,
        uncoveredDebt: 0,
        overdueDebt: 0,
        oldestOpenDate: null,
        aging: agingTemplate(),
      });
    return byCustomerMap.get(row.customerKey);
  };

  for (const invoice of invoices) {
    const open = Math.max(invoice.total - invoice.paid, 0);
    const uncovered = Math.max(open - invoice.pendingCoverage, 0);
    const daysPastDue = validDate(invoice.dueDate)
      ? Math.max(dateDiffDays(effectiveAsOf, invoice.dueDate) || 0, 0)
      : null;
    const bucket = agingBucket(invoice, effectiveAsOf);
    const status = open <= 1e-9 ? "paid" : invoice.paid > 0 ? "partial" : "unpaid";
    const result = {
      ...invoice,
      open,
      uncovered,
      status,
      daysPastDue,
      agingBucket: bucket,
    };
    const customer = ensureCustomer(invoice);
    customer.invoices.push(result);
    customer.debt += open;
    customer.pendingCoverage += invoice.pendingCoverage;
    customer.uncoveredDebt += uncovered;
    customer.aging[bucket] += open;
    if (daysPastDue > 0) customer.overdueDebt += open;
    if (open > 1e-9 && (!customer.oldestOpenDate || invoice.date < customer.oldestOpenDate))
      customer.oldestOpenDate = invoice.date || null;
  }

  for (const event of [...clearedEvents, ...pendingEvents]) ensureCustomer(event);
  for (const customer of byCustomerMap.values()) {
    customer.credit = creditByCustomer.get(customer.key) || 0;
    customer.pendingChecks = pendingEvents
      .filter((event) => event.customerKey === customer.key)
      .reduce((sum, event) => sum + event.amount, 0);
    customer.pendingUnallocated = pendingUnusedByCustomer.get(customer.key) || 0;
  }

  const customers = [...byCustomerMap.values()].sort(
    (a, b) => b.debt - a.debt || String(a.customer).localeCompare(String(b.customer), "fa"),
  );
  const finalInvoices = customers.flatMap((customer) => customer.invoices);
  const totals = customers.reduce(
    (result, customer) => {
      result.receivables += customer.debt;
      result.credit += customer.credit;
      result.pendingChecks += customer.pendingChecks;
      result.pendingCoverage += customer.pendingCoverage;
      result.uncoveredReceivables += customer.uncoveredDebt;
      result.overdueReceivables += customer.overdueDebt;
      for (const key of Object.keys(result.aging))
        result.aging[key] += customer.aging[key];
      return result;
    },
    {
      receivables: 0,
      credit: 0,
      pendingChecks: 0,
      pendingCoverage: 0,
      uncoveredReceivables: 0,
      overdueReceivables: 0,
      aging: agingTemplate(),
    },
  );

  return {
    asOf: effectiveAsOf,
    invoices: finalInvoices,
    customers,
    byCustomer: Object.fromEntries(customers.map((customer) => [customer.key, customer])),
    clearedEvents,
    pendingEvents,
    anomalies,
    totals,
  };
}

export const EXPENSE_CATEGORIES = Object.freeze({
  WITHDRAWAL_KAVEH: "withdrawal_kaveh",
  WITHDRAWAL_TOHID: "withdrawal_tohid",
  WORKSHOP: "workshop",
  REPAIRS: "repairs",
  HOME_PURCHASE: "home_purchase",
  GREEN_BEAN_PURCHASE: "green_bean_purchase",
  SHIPPING: "shipping",
  OTHER_BUSINESS: "other_business",
});

const categoryAliases = new Map([
  ["برداشت کاوه", EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH],
  ["برداشت توحید", EXPENSE_CATEGORIES.WITHDRAWAL_TOHID],
  ["هزینه های کارگاه", EXPENSE_CATEGORIES.WORKSHOP],
  ["هزینه‌های کارگاه", EXPENSE_CATEGORIES.WORKSHOP],
  ["کارگاه", EXPENSE_CATEGORIES.WORKSHOP],
  ["تعمیرات", EXPENSE_CATEGORIES.REPAIRS],
  ["خریدهای منزل", EXPENSE_CATEGORIES.HOME_PURCHASE],
  ["خرید منزل", EXPENSE_CATEGORIES.HOME_PURCHASE],
  ["خرید دان سبز قهوه", EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE],
  ["خرید دانه سبز قهوه", EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE],
  ["ارسال", EXPENSE_CATEGORIES.SHIPPING],
]);

export function normalizeExpenseCategory(category) {
  const raw = String(category || "").trim();
  if (Object.values(EXPENSE_CATEGORIES).includes(raw)) return raw;
  return categoryAliases.get(raw) || EXPENSE_CATEGORIES.OTHER_BUSINESS;
}

export function getExpenseEffect(expense, { linkedPurchaseIds = new Set() } = {}) {
  const category = normalizeExpenseCategory(expense?.category),
    amount = Math.max(amountMillion(expense), 0),
    ownerRaw = normalizeText(
      expense?.ownerId || expense?.owner || expense?.beneficiary,
    ),
    owner =
      category === EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH || ownerRaw === "kaveh" || ownerRaw === "کاوه"
        ? "kaveh"
        : category === EXPENSE_CATEGORIES.WITHDRAWAL_TOHID || ownerRaw === "tohid" || ownerRaw === "توحید"
          ? "tohid"
          : null,
    duplicateInventoryEntry =
      category === EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE &&
      expense?.purchaseId != null &&
      linkedPurchaseIds.has(String(expense.purchaseId));

  if (
    category === EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH ||
    category === EXPENSE_CATEGORIES.WITHDRAWAL_TOHID
  )
    return {
      category,
      amount,
      businessExpense: 0,
      owner,
      ownerDeduction: owner ? amount : 0,
      unassignedPersonal: owner ? 0 : amount,
      inventoryPurchase: 0,
      duplicateInventoryEntry: false,
    };

  if (category === EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE)
    return {
      category,
      amount,
      businessExpense: 0,
      owner: null,
      ownerDeduction: 0,
      unassignedPersonal: 0,
      inventoryPurchase: duplicateInventoryEntry ? 0 : amount,
      duplicateInventoryEntry,
    };

  return {
    category,
    amount,
    businessExpense: amount,
    owner: null,
    ownerDeduction: 0,
    unassignedPersonal: 0,
    inventoryPurchase: 0,
    duplicateInventoryEntry: false,
  };
}

const jalaaliMonthNames = [
  "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
  "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
];

/** Returns the complete previous Solar-Hijri month and the first day of the current month. */
export function previousJalaaliMonthBounds(asOf) {
  const date = validDate(asOf) ? asOf : new Date().toISOString().slice(0, 10),
    [year, month, day] = date.split("-").map(Number),
    currentJalaali = toJalaali(year, month, day),
    previousYear = currentJalaali.jm === 1 ? currentJalaali.jy - 1 : currentJalaali.jy,
    previousMonth = currentJalaali.jm === 1 ? 12 : currentJalaali.jm - 1,
    previousStartGregorian = toGregorian(previousYear, previousMonth, 1),
    currentStartGregorian = toGregorian(currentJalaali.jy, currentJalaali.jm, 1),
    currentStart = `${currentStartGregorian.gy}-${String(currentStartGregorian.gm).padStart(2, "0")}-${String(currentStartGregorian.gd).padStart(2, "0")}`,
    previousEndDate = new Date(`${currentStart}T00:00:00Z`);
  previousEndDate.setUTCDate(previousEndDate.getUTCDate() - 1);
  return {
    asOf: date,
    from: `${previousStartGregorian.gy}-${String(previousStartGregorian.gm).padStart(2, "0")}-${String(previousStartGregorian.gd).padStart(2, "0")}`,
    to: previousEndDate.toISOString().slice(0, 10),
    dueDate: currentStart,
    periodKey: `${previousYear}-${String(previousMonth).padStart(2, "0")}`,
    periodLabel: `${jalaaliMonthNames[previousMonth - 1]} ${previousYear}`,
  };
}

export const INVESTOR_PAYMENT_TYPE = "investor_monthly_fixed";

/** Returns the current Solar-Hijri month and its Gregorian boundaries. */
export function currentJalaaliMonthBounds(asOf) {
  const date = validDate(asOf) ? asOf : new Date().toISOString().slice(0, 10),
    [year, month, day] = date.split("-").map(Number),
    current = toJalaali(year, month, day),
    nextYear = current.jm === 12 ? current.jy + 1 : current.jy,
    nextMonth = current.jm === 12 ? 1 : current.jm + 1,
    startGregorian = toGregorian(current.jy, current.jm, 1),
    nextGregorian = toGregorian(nextYear, nextMonth, 1),
    from = `${startGregorian.gy}-${String(startGregorian.gm).padStart(2, "0")}-${String(startGregorian.gd).padStart(2, "0")}`,
    nextStart = `${nextGregorian.gy}-${String(nextGregorian.gm).padStart(2, "0")}-${String(nextGregorian.gd).padStart(2, "0")}`,
    endDate = new Date(`${nextStart}T00:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() - 1);
  return {
    asOf: date,
    from,
    to: endDate.toISOString().slice(0, 10),
    dueDate: from,
    periodKey: `${current.jy}-${String(current.jm).padStart(2, "0")}`,
    periodLabel: `${jalaaliMonthNames[current.jm - 1]} ${current.jy}`,
  };
}

const investorPortfolioData = (data) => {
  const investorPayments = Array.isArray(data?.investorPayments)
      ? data.investorPayments
      : null,
    hasCanonicalPayments = investorPayments?.length > 0;
  if (hasCanonicalPayments || !Array.isArray(data?.partnerSettlements))
    return data || {};

  // A schema-v3 state always has an `investorPayments` array. When it is still
  // empty, keep old `partnerSettlements` readable instead of hiding them merely
  // because the new optional collection exists.
  const compatible = { ...(data || {}) };
  delete compatible.investorPayments;
  return compatible;
};

const investorPeriodLabel = (periodKey) => {
  const [year, month] = String(periodKey || "").split("-").map(Number);
  return year && month >= 1 && month <= 12
    ? `${jalaaliMonthNames[month - 1]} ${year}`
    : String(periodKey || "");
};

/**
 * Lists funded investor obligations whose due dates fall inside a report
 * period. The legacy return shape is retained, while fixed/percentage terms
 * and any number of investors are delegated to the canonical portfolio engine.
 */
export function calculateInvestorObligation(data, { from, to } = {}) {
  const effectiveTo = validDate(to) ? to : new Date().toISOString().slice(0, 10),
    portfolio = calculateInvestorPortfolio(investorPortfolioData(data), {
      from,
      to: effectiveTo,
    }),
    obligations = portfolio.investors
      .flatMap((investor) =>
        investor.periodObligations.map((obligation) => ({
          ...obligation,
          investorId: investor.id,
          investorName: investor.name,
          periodLabel: investorPeriodLabel(obligation.periodKey),
        })),
      )
      .sort((left, right) =>
        String(left.dueDate || "").localeCompare(String(right.dueDate || "")) ||
        String(left.investorId || "").localeCompare(String(right.investorId || ""), "en", {
          numeric: true,
        }),
      ),
    currentPeriodKey = jalaaliPeriodKey(effectiveTo),
    monthlyAmount = portfolio.investors.reduce(
      (sum, investor) =>
        sum + investor.obligations
          .filter((obligation) => obligation.periodKey === currentPeriodKey)
          .reduce((periodSum, obligation) => periodSum + obligation.amount, 0),
      0,
    ),
    startDate = portfolio.investors
      .flatMap((investor) => investor.obligations.map((obligation) => obligation.dueDate))
      .filter(validDate)
      .sort()[0] || null,
    months = new Set(obligations.map((obligation) => obligation.periodKey)).size;

  return {
    monthlyAmount,
    startDate,
    amount: portfolio.totals.periodAmountDue,
    amountPaid: portfolio.totals.periodAmountPaid,
    remaining: portfolio.totals.periodOutstanding,
    months,
    obligations,
    investors: portfolio.investors,
    portfolio,
  };
}

/** Computes this Solar-Hijri month's funded investor obligations and payments. */
export function calculateInvestorSettlement(data, { asOf } = {}) {
  const bounds = currentJalaaliMonthBounds(asOf),
    obligation = calculateInvestorObligation(data, {
      from: bounds.from,
      to: bounds.asOf,
    }),
    portfolio = obligation.portfolio,
    periodObligations = obligation.obligations.filter(
      (row) => row.periodKey === bounds.periodKey,
    ),
    allocatedPaymentIds = new Set(
      periodObligations.flatMap((row) =>
        row.allocations.map((allocation) => String(allocation.paymentId)),
      ),
    ),
    normalizedPayments = portfolio.payments.filter(
      (row) =>
        row.periodKey === bounds.periodKey || allocatedPaymentIds.has(String(row.id)),
    ),
    payments = normalizedPayments.map((row) => row.raw || row),
    amountDue = portfolio.totals.periodAmountDue,
    amountPaid = portfolio.totals.periodAmountPaid,
    remaining = portfolio.totals.periodOutstanding,
    overpaid = normalizedPayments.reduce(
      (sum, row) => sum + Math.max(row.unallocated, 0),
      0,
    ),
    investorName = portfolio.investors.length === 1
      ? portfolio.investors[0].name
      : portfolio.investors.length > 1
        ? `${portfolio.investors.length} سرمایه‌گذار`
        : "سرمایه‌گذار";
  return {
    ...bounds,
    monthlyAmount: obligation.monthlyAmount,
    principal: portfolio.totals.receivedAmount,
    committedPrincipal: portfolio.totals.committedAmount,
    investorName,
    amountDue,
    amountPaid,
    remaining,
    overpaid,
    payments,
    obligations: periodObligations,
    investors: portfolio.investors,
    portfolio,
    status: amountDue <= 1e-9 ? "not_due" : remaining <= 1e-9 ? "paid" : amountPaid > 0 ? "partial" : "pending",
  };
}

/** @deprecated Kept for data/API compatibility; uses the portfolio model. */
export const calculatePartnerSettlement = calculateInvestorSettlement;

const periodBounds = (asOf) => {
  const date = validDate(asOf) ? asOf : new Date().toISOString().slice(0, 10),
    [year, month, day] = date.split("-").map(Number),
    current = new Date(`${date}T00:00:00Z`),
    weekStart = new Date(current);
  weekStart.setUTCDate(current.getUTCDate() - ((current.getUTCDay() + 1) % 7));
  const jalaali = toJalaali(year, month, day),
    monthStartGregorian = toGregorian(jalaali.jy, jalaali.jm, 1),
    monthStart = `${monthStartGregorian.gy}-${String(monthStartGregorian.gm).padStart(2, "0")}-${String(monthStartGregorian.gd).padStart(2, "0")}`;
  return {
    date,
    day: { from: date, to: date },
    week: { from: weekStart.toISOString().slice(0, 10), to: date },
    month: { from: monthStart, to: date },
  };
};

const emptyExpenseSummary = () => ({
  totalCashOutflow: 0,
  businessExpenses: 0,
  kavehDeductions: 0,
  tohidDeductions: 0,
  unassignedPersonal: 0,
  inventoryPurchases: 0,
  duplicateInventoryEntriesExcluded: 0,
  byCategory: {},
});

/** Returns day/week/Solar-Hijri-month expense and cash-outflow summaries. */
export function summarizeExpenses(dataOrExpenses, { asOf } = {}) {
  const data = Array.isArray(dataOrExpenses)
      ? { expenses: dataOrExpenses, purchases: [] }
      : dataOrExpenses || {},
    expenses = data.expenses || [],
    purchases = data.purchases || [],
    linkedPurchaseIds = new Set(
      purchases.filter((purchase) => purchase.id != null).map((purchase) => String(purchase.id)),
    ),
    bounds = periodBounds(asOf);

  const summarize = ({ from, to }) => {
    const result = emptyExpenseSummary();
    for (const expense of expenses.filter((row) => inRange(row.date, from, to))) {
      const effect = getExpenseEffect(expense, { linkedPurchaseIds });
      result.businessExpenses += effect.businessExpense;
      result.kavehDeductions += effect.owner === "kaveh" ? effect.ownerDeduction : 0;
      result.tohidDeductions += effect.owner === "tohid" ? effect.ownerDeduction : 0;
      result.unassignedPersonal += effect.unassignedPersonal;
      result.inventoryPurchases += effect.inventoryPurchase;
      if (effect.duplicateInventoryEntry)
        result.duplicateInventoryEntriesExcluded += effect.amount;
      else result.totalCashOutflow += effect.amount;
      result.byCategory[effect.category] =
        (result.byCategory[effect.category] || 0) +
        (effect.duplicateInventoryEntry ? 0 : effect.amount);
    }
    for (const purchase of purchases.filter((row) => inRange(row.date, from, to))) {
      const amount = Math.max(purchaseTotalMillion(purchase), 0);
      result.inventoryPurchases += amount;
      result.totalCashOutflow += amount;
      result.byCategory[EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE] =
        (result.byCategory[EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE] || 0) + amount;
    }
    return result;
  };

  return {
    asOf: bounds.date,
    bounds,
    day: summarize(bounds.day),
    week: summarize(bounds.week),
    month: summarize(bounds.month),
  };
}

/**
 * Computes monthly/period partner balances. Owner withdrawals and personal
 * home purchases reduce only that owner's balance, never business profit.
 */
export function calculatePartnerBalances(
  data,
  { from, to, revenue: revenueOverride, cogs: cogsOverride, cogsComplete: cogsCompleteOverride } = {},
) {
  const sales = (data?.sales || []).filter((sale) => inRange(sale.date, from, to)),
    revenue = Number.isFinite(Number(revenueOverride))
      ? Number(revenueOverride)
      : sales.reduce((sum, sale) => sum + Math.max(saleTotalMillion(sale), 0), 0),
    cogs = Number.isFinite(Number(cogsOverride))
      ? Number(cogsOverride)
      : sales.reduce(
          (sum, sale) =>
            sum +
            (sale.cogsToman != null
              ? Math.max(n(sale.cogsToman) / 1e6, 0)
              : Math.max(n(sale.cogsTotal), 0)),
          0,
        ),
    cogsComplete = typeof cogsCompleteOverride === "boolean"
      ? cogsCompleteOverride
      : sales.every((sale) => sale.cogsComplete !== false),
    cogsMissingBeans = [...new Set(sales.flatMap((sale) => sale.cogsMissingBeans || []))],
    linkedPurchaseIds = new Set(
      (data?.purchases || [])
        .filter((purchase) => purchase.id != null)
        .map((purchase) => String(purchase.id)),
    );

  let businessExpenses = 0,
    kavehDeductions = 0,
    tohidDeductions = 0,
    unassignedPersonal = 0,
    inventoryPurchasesExcluded = 0;
  for (const expense of (data?.expenses || []).filter((row) =>
    inRange(row.date, from, to),
  )) {
    const effect = getExpenseEffect(expense, { linkedPurchaseIds });
    businessExpenses += effect.businessExpense;
    if (effect.owner === "kaveh") kavehDeductions += effect.ownerDeduction;
    if (effect.owner === "tohid") tohidDeductions += effect.ownerDeduction;
    unassignedPersonal += effect.unassignedPersonal;
    inventoryPurchasesExcluded += effect.inventoryPurchase;
  }

  const businessProfit = revenue - cogs - businessExpenses,
    investor = calculateInvestorObligation(data, { from, to }),
    investorObligation = investor.amount,
    ownersPool = businessProfit - investorObligation,
    kavehRate = Math.min(Math.max(n(data?.settings?.split), 0), 100) / 100,
    kavehEarned = ownersPool * kavehRate,
    tohidEarned = ownersPool - kavehEarned,
    kavehBalance = kavehEarned - kavehDeductions,
    tohidBalance = tohidEarned - tohidDeductions;

  return {
    revenue,
    cogs,
    cogsComplete,
    cogsMissingBeans,
    businessExpenses,
    businessProfit,
    investorMonthlyPayment: investor.monthlyAmount,
    investorObligation,
    investorMonths: investor.months,
    investorObligations: investor.obligations,
    ownersPool,
    kavehRate,
    kavehEarned,
    tohidEarned,
    kavehDeductions,
    tohidDeductions,
    kavehBalance,
    tohidBalance,
    unassignedPersonal,
    inventoryPurchasesExcluded,
  };
}
