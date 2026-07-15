import { getPaymentAccounts } from "./payment-accounts.mjs";

export const CASH_DESTINATION_ID = "cash";
export const UNASSIGNED_DESTINATION_ID = "unassigned";

const n = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const normalizeText = (value) =>
  String(value || "")
    .replace(/\u200c/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export const isCashPaymentMethod = (method) => {
  const value = normalizeText(method);
  return value === "cash" || value.includes("نقد");
};

export const isCheckPaymentMethod = (method) => {
  const value = normalizeText(method);
  return value === "check" || value.includes("چک");
};

export const paymentAccountLabel = (account) => {
  const bank = String(account?.bank || "حساب بانکی").trim(),
    holder = String(account?.accountHolder || "").trim(),
    card = String(account?.card || "").replace(/\D/g, ""),
    suffix = card.length >= 4 ? ` •••• ${card.slice(-4)}` : "";
  return `${bank}${holder ? ` — ${holder}` : ""}${suffix}`;
};

export function getPaymentDestinations(settings = {}) {
  return [
    ...getPaymentAccounts(settings)
      .filter((account) => account.enabled !== false)
      .map((account) => ({
        id: String(account.id),
        type: "bank",
        label: paymentAccountLabel(account),
        account,
      })),
    { id: CASH_DESTINATION_ID, type: "cash", label: "صندوق نقدی" },
    { id: UNASSIGNED_DESTINATION_ID, type: "unassigned", label: "تعیین‌نشده / سوابق قدیمی" },
  ];
}

const validDate = (value) => {
  const text = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
};

export function buildPaymentLedger(data = {}, { from, to } = {}) {
  const destinations = getPaymentDestinations(data.settings),
    destinationById = new Map(destinations.map((destination) => [destination.id, destination])),
    bankIds = new Set(destinations.filter((destination) => destination.type === "bank").map((destination) => destination.id)),
    rows = [],
    anomalies = [],
    seen = new Set();

  for (const receipt of data.receipts || []) {
    if (isCheckPaymentMethod(receipt.method)) continue;
    const date = String(receipt.date || "");
    if (!validDate(date)) {
      anomalies.push({ id: receipt.id ?? null, source: "receipt", reason: "invalid-date", date });
      continue;
    }
    if (to && date > to) continue;
    const id = String(receipt.id ?? `receipt-${rows.length}`),
      dedupeKey = `receipt:${id}`;
    if (seen.has(dedupeKey)) {
      anomalies.push({ id, source: "receipt", reason: "duplicate-id", date });
      continue;
    }
    seen.add(dedupeKey);
    if (from && date < from) continue;
    const requestedDestination = isCashPaymentMethod(receipt.method)
        ? CASH_DESTINATION_ID
        : String(receipt.paymentAccountId || ""),
      destinationId = destinationById.has(requestedDestination)
        ? requestedDestination
        : UNASSIGNED_DESTINATION_ID;
    rows.push({
      id,
      source: "receipt",
      date,
      customer: receipt.customer || "بدون مشتری",
      customerId: receipt.customerId ?? null,
      saleId: receipt.saleId ?? receipt.invoiceId ?? null,
      amount: Math.max(receipt.amountToman != null ? n(receipt.amountToman) / 1e6 : n(receipt.amount), 0),
      method: receipt.method || "دریافت",
      paymentAccountId: destinationId,
      paymentAccountLabel: destinationById.get(destinationId)?.label || "تعیین‌نشده",
      trackingRef: String(receipt.trackingRef || receipt.reference || "").trim(),
      note: String(receipt.note || "").trim(),
      raw: receipt,
    });
  }

  for (const check of data.checks || []) {
    const status = normalizeText(check.status);
    if (!["cleared", "cashed", "وصولشده", "وصول شده"].includes(status)) continue;
    const date = String(check.clearedDate || check.date || check.receivedDate || check.due || "");
    if (!validDate(date)) {
      anomalies.push({ id: check.id ?? null, source: "check", reason: "invalid-date", date });
      continue;
    }
    if (to && date > to) continue;
    const id = String(check.id ?? `check-${rows.length}`),
      dedupeKey = `check:${id}`;
    if (seen.has(dedupeKey)) {
      anomalies.push({ id, source: "check", reason: "duplicate-id", date });
      continue;
    }
    seen.add(dedupeKey);
    if (from && date < from) continue;
    const requestedDestination = String(check.paymentAccountId || ""),
      destinationId = destinationById.has(requestedDestination)
        ? requestedDestination
        : UNASSIGNED_DESTINATION_ID;
    rows.push({
      id,
      source: "check",
      date,
      customer: check.customer || "بدون مشتری",
      customerId: check.customerId ?? null,
      saleId: check.saleId ?? check.invoiceId ?? null,
      amount: Math.max(check.amountToman != null ? n(check.amountToman) / 1e6 : n(check.amount), 0),
      method: "چک وصول‌شده",
      paymentAccountId: destinationId,
      paymentAccountLabel: destinationById.get(destinationId)?.label || "تعیین‌نشده",
      trackingRef: String(check.trackingRef || check.checkNumber || "").trim(),
      note: String(check.note || "").trim(),
      raw: check,
    });
  }

  rows.sort((a, b) =>
    String(b.date).localeCompare(String(a.date)) || String(b.id).localeCompare(String(a.id), "en", { numeric: true }),
  );

  const totalsByDestination = Object.fromEntries(destinations.map((destination) => [destination.id, {
    ...destination,
    amount: 0,
    count: 0,
    lastDate: "",
  }]));
  for (const row of rows) {
    const total = totalsByDestination[row.paymentAccountId] || totalsByDestination[UNASSIGNED_DESTINATION_ID];
    total.amount += row.amount;
    total.count += 1;
    if (!total.lastDate || row.date > total.lastDate) total.lastDate = row.date;
  }

  return {
    rows,
    anomalies,
    destinations,
    totalsByDestination,
    total: rows.reduce((sum, row) => sum + row.amount, 0),
    totalBank: rows.filter((row) => bankIds.has(row.paymentAccountId)).reduce((sum, row) => sum + row.amount, 0),
    totalCash: rows.filter((row) => row.paymentAccountId === CASH_DESTINATION_ID).reduce((sum, row) => sum + row.amount, 0),
    totalUnassigned: rows.filter((row) => row.paymentAccountId === UNASSIGNED_DESTINATION_ID).reduce((sum, row) => sum + row.amount, 0),
  };
}
