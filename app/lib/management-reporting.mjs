import { toGregorian, toJalaali } from "jalaali-js";

/**
 * Pure management-accounting helpers.
 *
 * Monetary values returned by this module use the application's historical
 * internal unit: million tomans. New `*Toman` fields always take precedence,
 * which keeps old rows readable while allowing lossless new writes.
 */

const EPSILON = 1e-9;

const n = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const hasOwn = (row, key) =>
  row != null && Object.prototype.hasOwnProperty.call(row, key) && row[key] != null;

const money = (row, millionKeys, tomanKeys = []) => {
  for (const key of tomanKeys) if (hasOwn(row, key)) return n(row[key]) / 1e6;
  for (const key of millionKeys) if (hasOwn(row, key)) return n(row[key]);
  return 0;
};

const hasMoney = (row, millionKeys, tomanKeys = []) =>
  [...tomanKeys, ...millionKeys].some((key) => hasOwn(row, key));

const amountMillion = (row) =>
  money(
    row,
    ["amount", "total", "value"],
    ["amountToman", "totalToman", "valueToman"],
  );

const normalizeText = (value) =>
  String(value || "")
    .replace(/\u200c/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const validDate = (value) => {
  const date = String(value || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
};
const dateOnly = (value) => String(value || "").slice(0, 10);
const effectiveDate = (value) =>
  validDate(dateOnly(value)) ? dateOnly(value) : new Date().toISOString().slice(0, 10);
const onOrBefore = (date, cutoff) => !validDate(date) || !cutoff || date <= cutoff;
const inRange = (date, from, to) =>
  (!from || !validDate(date) || date >= from) &&
  (!to || !validDate(date) || date <= to);

const stableCompare = (a, b) =>
  String(a.date || "").localeCompare(String(b.date || "")) ||
  String(a.id ?? "").localeCompare(String(b.id ?? ""), "en", { numeric: true }) ||
  n(a.index) - n(b.index);

const supplierKey = (row) =>
  row?.supplierId != null && String(row.supplierId).trim()
    ? `id:${String(row.supplierId)}`
    : `name:${normalizeText(row?.supplier || row?.supplierName) || "unknown"}`;

const investorKey = (row, index = 0) =>
  String(row?.id || row?.investorId || `investor-${index + 1}`);

const creditAliases = new Set([
  "credit", "in", "inflow", "deposit", "receipt", "transfer_in",
  "واریز", "دریافت", "ورودی",
]);
const debitAliases = new Set([
  "debit", "out", "outflow", "withdrawal", "payment", "transfer_out",
  "برداشت", "پرداخت", "خروجی",
]);

const transactionDirection = (row) => {
  const value = normalizeText(row?.direction || row?.type || row?.kind);
  if (creditAliases.has(value)) return "credit";
  if (debitAliases.has(value)) return "debit";
  return amountMillion(row) < 0 ? "debit" : "credit";
};

const accountSource = (data) => {
  if (Array.isArray(data?.manualAccounts)) return data.manualAccounts;
  if (Array.isArray(data?.accounts)) return data.accounts;
  return Array.isArray(data?.settings?.paymentAccounts)
    ? data.settings.paymentAccounts
    : [];
};

/**
 * Calculates manually maintained account balances from an opening balance and
 * credit/debit entries. An account without an explicit opening balance remains
 * unknown instead of silently becoming zero.
 */
export function buildManualAccountLedger(data = {}, { asOf } = {}) {
  const cutoff = effectiveDate(asOf);
  const accounts = accountSource(data).map((account, index) => {
    const openingKeys = ["openingBalance", "initialBalance", "balance"],
      openingTomanKeys = ["openingBalanceToman", "initialBalanceToman", "balanceToman"],
      openingDate = validDate(account?.openingDate)
        ? account.openingDate
        : validDate(account?.balanceDate)
          ? account.balanceDate
          : "",
      openingKnown = hasMoney(account, openingKeys, openingTomanKeys) &&
        (!openingDate || openingDate <= cutoff),
      openingBalance = money(account, openingKeys, openingTomanKeys),
      id = String(account?.id || `manual-account-${index + 1}`);
    return {
      id,
      title: String(account?.title || account?.bank || account?.name || `حساب ${index + 1}`).trim(),
      accountHolder: String(account?.accountHolder || "").trim(),
      enabled: account?.enabled !== false,
      openingDate,
      openingKnown,
      openingBalance,
      inflow: 0,
      outflow: 0,
      netMovement: 0,
      balance: openingKnown ? openingBalance : null,
      transactionCount: 0,
      raw: account,
    };
  });
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const sourceRows = Array.isArray(data?.accountTransactions)
    ? data.accountTransactions
    : Array.isArray(data?.manualAccountTransactions)
      ? data.manualAccountTransactions
      : [];
  const rows = [];
  const unknownAccountRows = [];
  const invalidDateRows = [];

  for (const [index, transaction] of sourceRows.entries()) {
    const date = String(transaction?.date || ""),
      accountId = String(transaction?.accountId || transaction?.paymentAccountId || ""),
      account = byId.get(accountId),
      direction = transactionDirection(transaction),
      amount = Math.abs(amountMillion(transaction)),
      row = {
        id: String(transaction?.id ?? `account-transaction-${index + 1}`),
        index,
        accountId,
        date,
        direction,
        amount,
        signedAmount: direction === "debit" ? -amount : amount,
        category: String(transaction?.category || "").trim(),
        counterparty: String(transaction?.counterparty || "").trim(),
        note: String(transaction?.note || transaction?.description || "").trim(),
        reference: String(transaction?.reference || transaction?.trackingRef || "").trim(),
        raw: transaction,
      };
    // An undated movement cannot safely be assigned to a reporting cutoff.
    // Keep it visible as a reconciliation blocker, but never let it change a
    // balance or silently become part of a closed period.
    if (!validDate(date)) {
      invalidDateRows.push(row);
      continue;
    }
    if (date > cutoff) continue;
    if (account?.openingDate && date < account.openingDate) continue;
    rows.push(row);
    if (!account) {
      unknownAccountRows.push(row);
      continue;
    }
    if (direction === "credit") account.inflow += amount;
    else account.outflow += amount;
    account.transactionCount += 1;
  }

  for (const account of accounts) {
    account.netMovement = account.inflow - account.outflow;
    account.balance = account.openingKnown
      ? account.openingBalance + account.netMovement
      : null;
  }
  rows.sort(stableCompare);
  const activeAccounts = accounts.filter((account) => account.enabled),
    complete = activeAccounts.length > 0 &&
      activeAccounts.every((account) => account.openingKnown) &&
      unknownAccountRows.length === 0 &&
      invalidDateRows.length === 0;

  return {
    asOf: cutoff,
    accounts,
    rows,
    unknownAccountRows,
    invalidDateRows,
    complete,
    totals: {
      openingBalance: activeAccounts
        .filter((account) => account.openingKnown)
        .reduce((sum, account) => sum + account.openingBalance, 0),
      inflow: activeAccounts.reduce((sum, account) => sum + account.inflow, 0),
      outflow: activeAccounts.reduce((sum, account) => sum + account.outflow, 0),
      knownBalance: activeAccounts
        .filter((account) => account.openingKnown)
        .reduce((sum, account) => sum + account.balance, 0),
      knownAccounts: activeAccounts.filter((account) => account.openingKnown).length,
      activeAccounts: activeAccounts.length,
      unknownAccountTransactions: unknownAccountRows.length,
      invalidDateTransactions: invalidDateRows.length,
    },
  };
}

const paidStatus = (status) => {
  const value = normalizeText(status);
  return ["paid", "settled", "تسویه", "تسویه شده", "پرداخت شده"].includes(value);
};

const voidStatus = (status) => {
  const value = normalizeText(status);
  return ["void", "cancelled", "canceled", "deleted", "لغو", "باطل"].includes(value);
};

const hasPayableTracking = (purchase) =>
  purchase?.payableTracked === true ||
  ["paymentStatus", "dueDate", "paidAmount", "paidAmountToman", "amountPaid", "amountPaidToman"]
    .some((key) => hasOwn(purchase, key));

/**
 * Builds supplier subledgers and allocates payments FIFO within one supplier.
 * Old purchases without explicit settlement metadata are surfaced as
 * unverified potential liabilities and never presented as confirmed debt.
 */
export function buildSupplierPayables(data = {}, { asOf } = {}) {
  const cutoff = effectiveDate(asOf),
    explicitBills = (data.supplierBills || []).map((row) => ({ ...row, __explicit: true })),
    legacyPurchases = (data.purchases || [])
      .map((row) => ({ ...row, __explicit: false })),
    sourceBills = [...explicitBills, ...legacyPurchases];
  const bills = sourceBills
    .filter((bill) => !voidStatus(bill.status || bill.paymentStatus))
    .filter((bill) => onOrBefore(String(bill.date || bill.purchaseDate || ""), cutoff))
    .map((bill, index) => {
      const total = Math.max(
          money(bill, ["total", "amount"], ["totalToman", "amountToman"]),
          0,
        ),
        tracked = bill.__explicit || hasPayableTracking(bill),
        embeddedPaidKeys = ["paidAmount", "amountPaid"],
        embeddedPaidTomanKeys = ["paidAmountToman", "amountPaidToman"],
        hasEmbeddedPaid = hasMoney(bill, embeddedPaidKeys, embeddedPaidTomanKeys),
        embeddedPaid = paidStatus(bill.paymentStatus || bill.status) && !hasEmbeddedPaid
          ? total
          : Math.max(money(bill, embeddedPaidKeys, embeddedPaidTomanKeys), 0);
      return {
        id: String(bill.id ?? bill.purchaseId ?? `supplier-bill-${index + 1}`),
        index,
        supplierKey: supplierKey(bill),
        supplierId: bill.supplierId ?? null,
        supplier: String(bill.supplier || bill.supplierName || "تأمین‌کننده نامشخص").trim(),
        date: String(bill.date || bill.purchaseDate || ""),
        dueDate: String(bill.dueDate || bill.paymentDueDate || ""),
        invoiceNumber: String(bill.invoiceNumber || bill.reference || "").trim(),
        note: String(bill.note || bill.description || "").trim(),
        total,
        paid: Math.min(embeddedPaid, total),
        allocations: [],
        tracked,
        source: bill.__explicit ? "supplier_bill" : "legacy_purchase",
        raw: bill,
      };
    })
    .sort(stableCompare);

  const paymentSource = Array.isArray(data.supplierPayments)
    ? data.supplierPayments
    : Array.isArray(data.payablePayments)
      ? data.payablePayments
      : [];
  const payments = paymentSource
    .filter((payment) => !voidStatus(payment.status))
    .filter((payment) => onOrBefore(String(payment.date || payment.paymentDate || ""), cutoff))
    .map((payment, index) => ({
      id: String(payment.id ?? `supplier-payment-${index + 1}`),
      index,
      supplierKey: supplierKey(payment),
      supplierId: payment.supplierId ?? null,
      supplier: String(payment.supplier || payment.supplierName || "تأمین‌کننده نامشخص").trim(),
      billId: payment.billId ?? payment.supplierBillId ?? payment.purchaseId ?? null,
      date: String(payment.date || payment.paymentDate || ""),
      amount: Math.max(amountMillion(payment), 0),
      method: String(payment.method || "").trim(),
      accountId: payment.accountId ?? payment.paymentAccountId ?? null,
      reference: String(payment.reference || payment.trackingRef || "").trim(),
      note: String(payment.note || "").trim(),
      allocated: 0,
      unallocated: 0,
      raw: payment,
    }))
    .sort(stableCompare);

  const supplierCredit = new Map();
  for (const payment of payments) {
    let remaining = payment.amount;
    const allocate = (bill) => {
      if (!bill || !bill.tracked || bill.supplierKey !== payment.supplierKey || remaining <= EPSILON)
        return;
      const open = Math.max(bill.total - bill.paid, 0),
        applied = Math.min(open, remaining);
      if (applied <= EPSILON) return;
      bill.paid += applied;
      bill.allocations.push({
        paymentId: payment.id,
        date: payment.date,
        amount: applied,
        method: payment.method,
        accountId: payment.accountId,
        reference: payment.reference,
        note: payment.note,
      });
      payment.allocated += applied;
      remaining -= applied;
    };
    if (payment.billId != null) {
      const linked = bills.find((bill) =>
        bill.id === String(payment.billId) && bill.supplierKey === payment.supplierKey,
      );
      allocate(linked);
    }
    for (const bill of bills) allocate(bill);
    payment.unallocated = Math.max(remaining, 0);
    if (remaining > EPSILON)
      supplierCredit.set(
        payment.supplierKey,
        (supplierCredit.get(payment.supplierKey) || 0) + remaining,
      );
  }

  for (const bill of bills) {
    bill.open = Math.max(bill.total - bill.paid, 0);
    bill.confirmedOpen = bill.tracked ? bill.open : 0;
    bill.unverifiedOpen = bill.tracked ? 0 : bill.open;
    bill.overdue = bill.tracked && bill.open > EPSILON &&
      validDate(bill.dueDate) && bill.dueDate < cutoff;
    bill.status = !bill.tracked
      ? "unverified"
      : bill.open <= EPSILON
        ? "paid"
        : bill.paid > EPSILON
          ? "partial"
          : "unpaid";
  }

  const bySupplierMap = new Map();
  const ensureSupplier = (row) => {
    if (!bySupplierMap.has(row.supplierKey))
      bySupplierMap.set(row.supplierKey, {
        key: row.supplierKey,
        supplierId: row.supplierId ?? null,
        supplier: row.supplier || "تأمین‌کننده نامشخص",
        bills: [],
        payments: [],
        confirmedPayable: 0,
        unverifiedPotentialPayable: 0,
        overdue: 0,
        credit: supplierCredit.get(row.supplierKey) || 0,
      });
    return bySupplierMap.get(row.supplierKey);
  };
  for (const bill of bills) {
    const supplier = ensureSupplier(bill);
    supplier.bills.push(bill);
    supplier.confirmedPayable += bill.confirmedOpen;
    supplier.unverifiedPotentialPayable += bill.unverifiedOpen;
    if (bill.overdue) supplier.overdue += bill.open;
  }
  for (const payment of payments) ensureSupplier(payment).payments.push(payment);
  const suppliers = [...bySupplierMap.values()].sort(
    (a, b) => b.confirmedPayable - a.confirmedPayable ||
      String(a.supplier).localeCompare(String(b.supplier), "fa"),
  );
  const totals = suppliers.reduce(
    (result, supplier) => {
      result.confirmedPayable += supplier.confirmedPayable;
      result.unverifiedPotentialPayable += supplier.unverifiedPotentialPayable;
      result.overdue += supplier.overdue;
      result.supplierCredit += supplier.credit;
      return result;
    },
    {
      confirmedPayable: 0,
      unverifiedPotentialPayable: 0,
      worstCasePayable: 0,
      overdue: 0,
      supplierCredit: 0,
      unallocatedPayments: payments.reduce((sum, payment) => sum + payment.unallocated, 0),
      unverifiedBills: bills.filter((bill) => !bill.tracked).length,
    },
  );
  totals.worstCasePayable = totals.confirmedPayable + totals.unverifiedPotentialPayable;

  return {
    asOf: cutoff,
    bills,
    payments,
    suppliers,
    bySupplier: Object.fromEntries(suppliers.map((supplier) => [supplier.key, supplier])),
    totals,
    complete: totals.unverifiedBills === 0,
  };
}

export const INVESTOR_STATUS = Object.freeze({
  PENDING: "pending",
  RECEIVED: "received",
  CLOSED: "closed",
});

export const INVESTOR_RETURN_TYPE = Object.freeze({
  FIXED: "fixed",
  PERCENT: "percent",
});

const normalizeInvestorStatus = (value) => {
  const status = normalizeText(value);
  if (["received", "funded", "active", "وصول شده", "دریافت شده", "فعال"].includes(status))
    return INVESTOR_STATUS.RECEIVED;
  if (["closed", "settled", "پایان یافته", "تسویه شده"].includes(status))
    return INVESTOR_STATUS.CLOSED;
  return INVESTOR_STATUS.PENDING;
};

const normalizeReturnType = (value, fallbackFixed = 0) => {
  const type = normalizeText(value);
  if (["percent", "percentage", "rate", "درصد", "درصدی"].includes(type))
    return INVESTOR_RETURN_TYPE.PERCENT;
  if (["fixed", "amount", "مبلغ", "ثابت"].includes(type) || fallbackFixed > 0)
    return INVESTOR_RETURN_TYPE.FIXED;
  return INVESTOR_RETURN_TYPE.PERCENT;
};

/** Standalone calculator used by the investor-case form. */
export function calculateInvestorMonthlyReturn(investor = {}) {
  const status = normalizeInvestorStatus(investor.status),
    receivedAmount = Math.max(
      money(
        investor,
        ["receivedAmount", "fundedAmount", "principal"],
        ["receivedAmountToman", "fundedAmountToman", "principalToman"],
      ),
      0,
    ),
    fixedAmount = Math.max(
      money(
        investor,
        ["monthlyFixedAmount", "monthlyPayment"],
        ["monthlyFixedAmountToman", "monthlyPaymentToman"],
      ),
      0,
    ),
    ratePercent = Math.max(n(investor.monthlyRatePercent ?? investor.ratePercent ?? investor.rate), 0),
    returnType = normalizeReturnType(investor.returnType || investor.paymentModel, fixedAmount),
    receivedDate = String(investor.receivedDate || investor.fundedDate || ""),
    funded = (status === INVESTOR_STATUS.RECEIVED || status === INVESTOR_STATUS.CLOSED) &&
      receivedAmount > 0 && validDate(receivedDate),
    active = status === INVESTOR_STATUS.RECEIVED && funded,
    contractMonthlyReturn = !funded
      ? 0
      : returnType === INVESTOR_RETURN_TYPE.FIXED
        ? fixedAmount
        : receivedAmount * ratePercent / 100,
    monthlyObligation = active ? contractMonthlyReturn : 0;
  return {
    status,
    receivedDate,
    funded,
    active,
    receivedAmount,
    returnType,
    fixedAmount,
    ratePercent,
    contractMonthlyReturn,
    monthlyObligation,
  };
}

const legacyInvestor = (data) => {
  const settings = data?.settings || {},
    hasLegacy = [
      "investorName", "investorPrincipal", "investorMonthlyPayment",
      "investorStartDate", "investorStatus", "investorReceivedAmount",
    ].some((key) => hasOwn(settings, key));
  if (!hasLegacy) return [];
  return [{
    id: "legacy-investor",
    name: settings.investorName || "سرمایه‌گذار",
    status: settings.investorStatus || "pending",
    principal: settings.investorPrincipal,
    principalToman: settings.investorPrincipalToman,
    receivedAmount: settings.investorReceivedAmount,
    receivedAmountToman: settings.investorReceivedAmountToman,
    receivedDate: settings.investorReceivedDate ||
      (normalizeInvestorStatus(settings.investorStatus) === INVESTOR_STATUS.RECEIVED
        ? settings.investorStartDate
        : ""),
    returnType: settings.investorReturnType || "fixed",
    monthlyFixedAmount: settings.investorMonthlyPayment,
    monthlyFixedAmountToman: settings.investorMonthlyPaymentToman,
    monthlyRatePercent: settings.investorMonthlyRatePercent,
    legacy: true,
  }];
};

const pad2 = (value) => String(value).padStart(2, "0");
const gregorianDate = ({ gy, gm, gd }) => `${gy}-${pad2(gm)}-${pad2(gd)}`;

/** Converts a Gregorian date to the application's Solar-Hijri period key. */
export function jalaaliPeriodKey(date) {
  if (!validDate(date)) return null;
  const [year, month, day] = date.split("-").map(Number),
    result = toJalaali(year, month, day);
  return `${result.jy}-${pad2(result.jm)}`;
}

/** Returns Gregorian boundaries for a `YYYY-MM` Solar-Hijri period key. */
export function jalaaliPeriodBounds(periodKey) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(periodKey || ""));
  if (!match) return null;
  const year = Number(match[1]),
    month = Number(match[2]),
    nextYear = month === 12 ? year + 1 : year,
    nextMonth = month === 12 ? 1 : month + 1,
    start = gregorianDate(toGregorian(year, month, 1)),
    nextStart = gregorianDate(toGregorian(nextYear, nextMonth, 1)),
    endDate = new Date(`${nextStart}T00:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() - 1);
  return {
    periodKey: `${year}-${pad2(month)}`,
    from: start,
    to: endDate.toISOString().slice(0, 10),
  };
}

const nextJalaaliPeriod = (key) => {
  const [year, month] = key.split("-").map(Number);
  return month === 12 ? `${year + 1}-01` : `${year}-${pad2(month + 1)}`;
};

const normalizedInvestors = (data) => {
  const source = Array.isArray(data?.investors) ? data.investors : legacyInvestor(data),
    globalFunding = Array.isArray(data?.investorFunding)
      ? data.investorFunding
      : Array.isArray(data?.investorDeposits)
        ? data.investorDeposits
        : [];
  return source.map((investor, index) => {
    const id = investorKey(investor, index),
      status = normalizeInvestorStatus(investor.status),
      committedAmount = Math.max(
        money(
          investor,
          ["committedAmount", "expectedAmount", "principal", "amount"],
          ["committedAmountToman", "expectedAmountToman", "principalToman", "amountToman"],
        ),
        0,
      ),
      fixedAmount = Math.max(
        money(
          investor,
          ["monthlyFixedAmount", "monthlyPayment"],
          ["monthlyFixedAmountToman", "monthlyPaymentToman"],
        ),
        0,
      ),
      ratePercent = Math.max(n(investor.monthlyRatePercent ?? investor.ratePercent ?? investor.rate), 0),
      returnType = normalizeReturnType(investor.returnType || investor.paymentModel, fixedAmount);
    let funding = [
      ...(Array.isArray(investor.funding) ? investor.funding : []),
      ...globalFunding.filter((row) => String(row.investorId || "") === id),
    ]
      .filter((row) => !voidStatus(row.status))
      .filter((row) => normalizeInvestorStatus(row.status || "received") === INVESTOR_STATUS.RECEIVED)
      .map((row, fundingIndex) => ({
        id: String(row.id || `${id}-funding-${fundingIndex + 1}`),
        investorId: id,
        date: String(row.date || row.receivedDate || ""),
        amount: Math.max(amountMillion(row), 0),
        note: String(row.note || "").trim(),
        raw: row,
      }))
      .filter((row) => validDate(row.date) && row.amount > 0);
    if (!funding.length && status !== INVESTOR_STATUS.PENDING) {
      const receivedDate = String(investor.receivedDate || investor.fundedDate || ""),
        explicitReceivedAmount = Math.max(
          money(
            investor,
            ["receivedAmount", "fundedAmount"],
            ["receivedAmountToman", "fundedAmountToman"],
          ),
          0,
        ),
        // A promise/commitment is never evidence of actual funding. Even when
        // a row says `received`, require an explicit received amount so imports
        // and old backups cannot create a phantom investor obligation.
        receivedAmount = explicitReceivedAmount;
      if (validDate(receivedDate) && receivedAmount > 0)
        funding = [{
          id: `${id}-initial-funding`, investorId: id, date: receivedDate,
          amount: receivedAmount, note: "", raw: investor,
        }];
    }
    funding.sort(stableCompare);
    return {
      id,
      name: String(investor.name || investor.investorName || `سرمایه‌گذار ${index + 1}`).trim(),
      status,
      committedAmount,
      returnType,
      fixedAmount,
      ratePercent,
      obligationStartDate: validDate(investor.obligationStartDate)
        ? investor.obligationStartDate
        : "",
      closedDate: validDate(investor.closedDate || investor.endedDate)
        ? String(investor.closedDate || investor.endedDate)
        : "",
      funding,
      raw: investor,
    };
  });
};

const investorPaymentRows = (data, investorIds) => {
  const dedicatedCollection = Array.isArray(data?.investorPayments),
    source = dedicatedCollection
      ? data.investorPayments
      : Array.isArray(data?.partnerSettlements)
        ? data.partnerSettlements
        : [],
    acceptedLegacyTypes = new Set([
      "investor_monthly_fixed", "investor_return", "investor_payment",
    ]);
  return source
    .filter((row) => !voidStatus(row.status))
    .filter((row) => dedicatedCollection || acceptedLegacyTypes.has(String(row.paymentType || "")))
    .filter((row) => {
      if (row.investorId != null) return investorIds.has(String(row.investorId));
      return investorIds.size === 1;
    })
    .map((row, index) => ({
      id: String(row.id || `investor-payment-${index + 1}`),
      investorId: row.investorId != null
        ? String(row.investorId)
        : [...investorIds][0],
      periodKey: String(row.periodKey || ""),
      date: String(row.date || row.paymentDate || ""),
      amount: Math.max(amountMillion(row), 0),
      method: String(row.method || "").trim(),
      accountId: row.accountId ?? row.paymentAccountId ?? null,
      note: String(row.note || "").trim(),
      index,
      allocated: 0,
      unallocated: 0,
      raw: row,
    }))
    .sort(stableCompare);
};

/**
 * Calculates obligations for any number of investors. A pending commitment,
 * even with a promised principal, creates no obligation until a dated funding
 * event is actually marked received.
 */
export function calculateInvestorPortfolio(data = {}, { from, to, asOf } = {}) {
  const cutoff = validDate(to) ? to : effectiveDate(asOf),
    investors = normalizedInvestors(data),
    investorIds = new Set(investors.map((investor) => investor.id)),
    payments = investorPaymentRows(data, investorIds)
      .filter((payment) => onOrBefore(payment.date, cutoff));

  for (const investor of investors) {
    const funding = investor.funding.filter((row) => onOrBefore(row.date, cutoff)),
      firstFunding = funding[0] || null,
      obligations = [];
    if (firstFunding) {
      const contractualStart = investor.obligationStartDate &&
          investor.obligationStartDate > firstFunding.date
          ? investor.obligationStartDate
          : firstFunding.date,
        firstPeriod = jalaaliPeriodKey(contractualStart),
        contractualCutoff = investor.closedDate && investor.closedDate < cutoff
          ? investor.closedDate
          : cutoff,
        lastPeriod = jalaaliPeriodKey(contractualCutoff);
      let periodKey = firstPeriod;
      while (periodKey && lastPeriod && periodKey <= lastPeriod) {
        const bounds = jalaaliPeriodBounds(periodKey),
          dueDate = periodKey === firstPeriod ? contractualStart : bounds.from,
          fundedPrincipal = funding
            .filter((row) => row.date <= dueDate)
            .reduce((sum, row) => sum + row.amount, 0),
          amount = investor.returnType === INVESTOR_RETURN_TYPE.FIXED
            ? fundedPrincipal > 0 ? investor.fixedAmount : 0
            : fundedPrincipal * investor.ratePercent / 100;
        if (amount > EPSILON)
          obligations.push({
            id: `${investor.id}:${periodKey}`,
            investorId: investor.id,
            periodKey,
            dueDate,
            fundedPrincipal,
            returnType: investor.returnType,
            ratePercent: investor.ratePercent,
            amount,
            paid: 0,
            remaining: amount,
            allocations: [],
            status: "unpaid",
          });
        periodKey = nextJalaaliPeriod(periodKey);
      }
    }

    const investorPayments = payments.filter((row) => row.investorId === investor.id);
    for (const payment of investorPayments) {
      let remaining = payment.amount;
      const allocate = (obligation) => {
        if (!obligation || remaining <= EPSILON) return;
        const open = Math.max(obligation.amount - obligation.paid, 0),
          applied = Math.min(open, remaining);
        if (applied <= EPSILON) return;
        obligation.paid += applied;
        obligation.allocations.push({
          paymentId: payment.id,
          date: payment.date,
          amount: applied,
          method: payment.method,
          accountId: payment.accountId,
          note: payment.note,
        });
        payment.allocated += applied;
        remaining -= applied;
      };
      if (payment.periodKey)
        allocate(obligations.find((row) => row.periodKey === payment.periodKey));
      for (const obligation of obligations) allocate(obligation);
      payment.unallocated = Math.max(remaining, 0);
    }
    for (const obligation of obligations) {
      obligation.remaining = Math.max(obligation.amount - obligation.paid, 0);
      obligation.status = obligation.remaining <= EPSILON
        ? "paid"
        : obligation.paid > EPSILON
          ? "partial"
          : "unpaid";
    }
    investor.receivedAmount = funding.reduce((sum, row) => sum + row.amount, 0);
    investor.active = investor.receivedAmount > 0;
    investor.obligations = obligations;
    investor.periodObligations = obligations.filter((row) =>
      inRange(row.dueDate, from, cutoff),
    );
    investor.payments = investorPayments;
    investor.amountDue = obligations.reduce((sum, row) => sum + row.amount, 0);
    investor.amountPaid = obligations.reduce((sum, row) => sum + row.paid, 0);
    investor.outstanding = obligations.reduce((sum, row) => sum + row.remaining, 0);
    investor.periodAmountDue = investor.periodObligations.reduce((sum, row) => sum + row.amount, 0);
    investor.periodAmountPaid = investor.periodObligations.reduce((sum, row) => sum + row.paid, 0);
    investor.periodOutstanding = investor.periodObligations.reduce((sum, row) => sum + row.remaining, 0);
    investor.unallocatedPayments = investorPayments.reduce((sum, row) => sum + row.unallocated, 0);
  }

  return {
    asOf: cutoff,
    from: validDate(from) ? from : null,
    investors,
    payments,
    totals: {
      committedAmount: investors.reduce((sum, row) => sum + row.committedAmount, 0),
      receivedAmount: investors.reduce((sum, row) => sum + row.receivedAmount, 0),
      amountDue: investors.reduce((sum, row) => sum + row.amountDue, 0),
      amountPaid: investors.reduce((sum, row) => sum + row.amountPaid, 0),
      outstanding: investors.reduce((sum, row) => sum + row.outstanding, 0),
      periodAmountDue: investors.reduce((sum, row) => sum + row.periodAmountDue, 0),
      periodAmountPaid: investors.reduce((sum, row) => sum + row.periodAmountPaid, 0),
      periodOutstanding: investors.reduce((sum, row) => sum + row.periodOutstanding, 0),
      unallocatedPayments: investors.reduce((sum, row) => sum + row.unallocatedPayments, 0),
      pendingInvestors: investors.filter((row) => !row.active).length,
      fundedInvestors: investors.filter((row) => row.active).length,
    },
    complete: investors.every((row) =>
      !row.active ||
      (row.returnType === INVESTOR_RETURN_TYPE.FIXED
        ? row.fixedAmount > 0
        : row.ratePercent > 0),
    ),
  };
}

const reservePolicy = (data) => {
  const source = data?.settings?.workingCapitalReserve;
  if (typeof source === "number")
    return { fixed: Math.max(source, 0), greenBean: 0, workshop: 0, buffer: 0 };
  const policy = source && typeof source === "object" ? source : data?.workingCapitalReserve || {};
  return {
    fixed: Math.max(
      money(policy, ["fixedAmount", "targetAmount", "amount"], ["fixedAmountToman", "targetAmountToman", "amountToman"]),
      0,
    ),
    greenBean: Math.max(
      money(policy, ["greenBeanBudget"], ["greenBeanBudgetToman"]),
      0,
    ),
    workshop: Math.max(
      money(policy, ["workshopBudget"], ["workshopBudgetToman"]),
      0,
    ),
    buffer: Math.max(
      money(policy, ["safetyBuffer"], ["safetyBufferToman"]),
      0,
    ),
  };
};

const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

/**
 * Reconciles known cash with near-term liabilities and a manually configured
 * working-capital reserve. Safe owner cash additionally requires a known
 * distributable-profit cap; cash alone is never treated as profit.
 */
export function calculateLiquidityPosition(
  data = {},
  { asOf, horizonDays = 30, distributableProfit } = {},
) {
  const cutoff = effectiveDate(asOf),
    horizonDate = addDays(cutoff, Math.max(Math.trunc(n(horizonDays)), 0)),
    accountLedger = buildManualAccountLedger(data, { asOf: cutoff }),
    supplierLedger = buildSupplierPayables(data, { asOf: cutoff }),
    investorPortfolio = calculateInvestorPortfolio(data, { to: cutoff }),
    policy = reservePolicy(data),
    workingCapitalReserve = policy.fixed + policy.greenBean + policy.workshop + policy.buffer,
    dueSupplierPayables = supplierLedger.bills
      .filter((bill) => bill.tracked && bill.open > EPSILON)
      .filter((bill) => !validDate(bill.dueDate) || bill.dueDate <= horizonDate)
      .reduce((sum, bill) => sum + bill.open, 0),
    investorOutstanding = investorPortfolio.totals.outstanding,
    otherLiabilities = Math.max(
      money(
        data?.settings || {},
        ["otherCurrentLiabilities"],
        ["otherCurrentLiabilitiesToman"],
      ),
      0,
    ),
    requiredCash = workingCapitalReserve + dueSupplierPayables + investorOutstanding + otherLiabilities,
    knownCash = accountLedger.totals.knownBalance,
    liquidityHeadroom = knownCash - requiredCash,
    liquidityAvailable = Math.max(liquidityHeadroom, 0),
    profitKnown = Number.isFinite(Number(distributableProfit)),
    profitCap = profitKnown ? Math.max(Number(distributableProfit), 0) : null,
    complete = accountLedger.complete && supplierLedger.complete && investorPortfolio.complete,
    safeDistributableCash = complete && profitKnown
      ? Math.min(liquidityAvailable, profitCap)
      : null;

  return {
    asOf: cutoff,
    horizonDate,
    complete,
    accountLedger,
    supplierLedger,
    investorPortfolio,
    reserve: {
      ...policy,
      workingCapitalReserve,
      dueSupplierPayables,
      investorOutstanding,
      otherLiabilities,
      requiredCash,
    },
    knownCash,
    liquidityHeadroom,
    liquidityAvailable,
    cashShortfall: Math.max(-liquidityHeadroom, 0),
    distributableProfit: profitCap,
    safeDistributableCash,
    withdrawalBlocked: !complete || !profitKnown || safeDistributableCash <= EPSILON,
    blockers: [
      ...(accountLedger.complete ? [] : ["account_balances_incomplete"]),
      ...(supplierLedger.complete ? [] : ["supplier_payables_unverified"]),
      ...(investorPortfolio.complete ? [] : ["investor_terms_incomplete"]),
      ...(profitKnown ? [] : ["distributable_profit_missing"]),
      ...(liquidityHeadroom >= 0 ? [] : ["cash_reserve_shortfall"]),
    ],
  };
}

export const PERIOD_EVENT_STATUS = Object.freeze({
  CLOSED: "closed",
  REOPENED: "reopened",
});

const normalizePeriodStatus = (row) => {
  const status = normalizeText(row?.status || row?.action);
  if (["reopened", "open", "باز", "بازگشایی"].includes(status) || row?.closed === false)
    return PERIOD_EVENT_STATUS.REOPENED;
  return PERIOD_EVENT_STATUS.CLOSED;
};

const closureEvents = (data) =>
  (Array.isArray(data?.periodClosures)
    ? data.periodClosures
    : Array.isArray(data?.periodLocks)
      ? data.periodLocks
      : [])
    .filter((row) => !voidStatus(row.status))
    .map((row, index) => ({
      ...row,
      index,
      periodKey: String(row.periodKey || jalaaliPeriodKey(row.date) || ""),
      status: normalizePeriodStatus(row),
      eventAt: String(row.eventAt || row.closedAt || row.reopenedAt || row.createdAt || ""),
    }));

/** Reads the append-only close/reopen event history for a date or period key. */
export function getPeriodLock(data = {}, dateOrPeriodKey) {
  const value = String(dateOrPeriodKey || ""),
    periodKey = /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
      ? value
      : jalaaliPeriodKey(value),
    history = closureEvents(data)
      .filter((row) => row.periodKey === periodKey)
      .sort((a, b) =>
        String(a.eventAt).localeCompare(String(b.eventAt)) || a.index - b.index,
      ),
    latest = history.at(-1) || null;
  return {
    periodKey,
    bounds: jalaaliPeriodBounds(periodKey),
    locked: latest?.status === PERIOD_EVENT_STATUS.CLOSED,
    latest,
    history,
  };
}

export const isPeriodLocked = (data, dateOrPeriodKey) =>
  getPeriodLock(data, dateOrPeriodKey).locked;

export function assertPeriodEditable(data, date) {
  const lock = getPeriodLock(data, date);
  if (!lock.locked) return true;
  const error = new Error(`PERIOD_LOCKED:${lock.periodKey}`);
  error.code = "PERIOD_LOCKED";
  error.periodKey = lock.periodKey;
  throw error;
}

const validTimestamp = (value) => !Number.isNaN(Date.parse(String(value || "")));
const tehranDate = (value) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));

/** Creates an immutable close event to append to `periodClosures`. */
export function createPeriodCloseEvent(
  data = {},
  { periodKey, closedAt, closedBy, note = "", snapshot = null } = {},
) {
  const bounds = jalaaliPeriodBounds(periodKey);
  if (!bounds) throw new Error("INVALID_PERIOD_KEY");
  if (!validTimestamp(closedAt)) throw new Error("INVALID_CLOSED_AT");
  if (!String(closedBy || "").trim()) throw new Error("CLOSED_BY_REQUIRED");
  if (bounds.to >= tehranDate(closedAt)) throw new Error("PERIOD_NOT_ENDED");
  if (isPeriodLocked(data, periodKey)) throw new Error(`PERIOD_ALREADY_LOCKED:${periodKey}`);
  return Object.freeze({
    id: `period-close-${periodKey}-${String(closedAt)}`,
    periodKey,
    from: bounds.from,
    to: bounds.to,
    status: PERIOD_EVENT_STATUS.CLOSED,
    closedAt: String(closedAt),
    closedBy: String(closedBy).trim(),
    note: String(note || "").trim(),
    snapshot,
  });
}

/** Creates an audited reopen event; it never deletes the original close. */
export function createPeriodReopenEvent(
  data = {},
  { periodKey, reopenedAt, reopenedBy, reason } = {},
) {
  if (!jalaaliPeriodBounds(periodKey)) throw new Error("INVALID_PERIOD_KEY");
  if (!validTimestamp(reopenedAt)) throw new Error("INVALID_REOPENED_AT");
  if (!String(reopenedBy || "").trim()) throw new Error("REOPENED_BY_REQUIRED");
  if (!String(reason || "").trim()) throw new Error("REOPEN_REASON_REQUIRED");
  if (!isPeriodLocked(data, periodKey)) throw new Error(`PERIOD_NOT_LOCKED:${periodKey}`);
  return Object.freeze({
    id: `period-reopen-${periodKey}-${String(reopenedAt)}`,
    periodKey,
    status: PERIOD_EVENT_STATUS.REOPENED,
    reopenedAt: String(reopenedAt),
    reopenedBy: String(reopenedBy).trim(),
    reason: String(reason).trim(),
  });
}
