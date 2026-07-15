const COLLECTION_LABELS = Object.freeze({
  purchases: "خرید دان سبز",
  roasts: "رُست",
  products: "محصول",
  mixes: "تولید محصول",
  customers: "مشتری",
  sales: "فاکتور فروش",
  receipts: "دریافت",
  checks: "چک",
  expenses: "خرید و هزینه کارگاه",
  partnerSettlements: "پرداخت سرمایه‌گذار",
  supplierBills: "بدهی تأمین‌کننده",
  supplierPayments: "پرداخت تأمین‌کننده",
  accountTransactions: "گردش دستی حساب",
  investors: "سرمایه‌گذار",
  investorPayments: "پرداخت سرمایه‌گذار",
  periodClosures: "بستن ماه",
  auditNotes: "یادداشت لاگ",
  priceHistory: "سابقه قیمت",
  supplierSources: "منبع تأمین‌کننده",
  supplierQuotes: "قیمت تأمین‌کننده",
  settings: "تنظیمات",
});

const FIELD_LABELS = Object.freeze({
  name: "نام", title: "عنوان", date: "تاریخ", receivedDate: "تاریخ دریافت",
  paymentDate: "تاریخ پرداخت", due: "سررسید", dueDate: "سررسید", amount: "مبلغ",
  total: "مبلغ کل", totalToman: "مبلغ کل", kg: "وزن", input: "وزن ورودی",
  bean: "دان", product: "محصول", customer: "مشتری", supplier: "تأمین‌کننده",
  category: "دسته‌بندی", note: "توضیحات", status: "وضعیت", method: "روش",
  balance: "مانده", openingBalance: "مانده افتتاحیه", monthlyRatePercent: "درصد ماهانه",
  monthlyFixedAmount: "مبلغ ثابت ماهانه", expectedAmount: "مبلغ توافقی",
  receivedAmount: "مبلغ واریزشده", fundedAt: "تاریخ واریز سرمایه", active: "فعال",
  split: "درصد سهم کاوه", reminder: "روز یادآوری", paymentAccountId: "حساب",
  amountToman: "مبلغ (تومان)", totalToman: "مبلغ کل (تومان)",
  openingBalanceToman: "مانده افتتاحیه (تومان)", expectedAmountToman: "مبلغ توافقی (تومان)",
  receivedAmountToman: "مبلغ واریزشده (تومان)", monthlyFixedAmountToman: "مبلغ ماهانه (تومان)",
  workshopCategory: "زیر‌دسته کارگاه", invoiceNumber: "شماره فاکتور", reference: "شماره پیگیری",
});

const IGNORED_FIELDS = new Set([
  "id", "updatedAt", "updated_at", "cogsVersion", "cogsMissingBeans",
]);

const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
};

const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

const textValue = (value) => {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "بله" : "خیر";
  if (Array.isArray(value)) return `${value.length} مورد`;
  if (typeof value === "object") return "اطلاعات تکمیلی";
  return String(value);
};

const entityLabel = (record = {}) =>
  String(
    record.name || record.title || record.customer || record.supplier ||
    record.product || record.bean || record.periodLabel || record.date || record.id || "رکورد",
  );

const recordChanges = (before = {}, after = {}) =>
  [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
    .filter((field) => !IGNORED_FIELDS.has(field) && !same(before?.[field], after?.[field]))
    .map((field) => ({
      field,
      label: FIELD_LABELS[field] || field,
      before: textValue(before?.[field]),
      after: textValue(after?.[field]),
    }));

const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;

const bulkEntry = (context = {}) => ({
  id: newId(),
  timestamp: context.timestamp || new Date().toISOString(),
  actorId: context.actorId || null,
  actorEmail: context.actorEmail || "سیستم",
  source: context.source || "manual",
  action: context.actionOverride || "update",
  collection: "system",
  collectionLabel: "کل سیستم",
  entityId: "workspace",
  entityLabel: "فضای کاری قهوه بحار",
  summary: context.summary || "اطلاعات فضای کاری به‌صورت گروهی تغییر کرد",
  changes: [],
});

const makeEntry = ({ collection, action, record, before, after, context }) => {
  const effectiveAction = context.actionOverride || (collection === "periodClosures" && action === "create"
      ? record?.status === "reopened" ? "reopen" : "close"
      : action),
    collectionLabel = COLLECTION_LABELS[collection] || collection,
    label = entityLabel(record),
    verb = effectiveAction === "create" ? "اضافه شد"
      : effectiveAction === "delete" ? "حذف شد"
        : effectiveAction === "close" ? "بسته شد"
          : effectiveAction === "reopen" ? "بازگشایی شد"
            : "ویرایش شد";
  return {
    id: newId(),
    timestamp: context.timestamp || new Date().toISOString(),
    actorId: context.actorId || null,
    actorEmail: context.actorEmail || "سیستم",
    source: context.source || "manual",
    action: effectiveAction,
    collection,
    collectionLabel,
    entityId: record?.id == null ? null : String(record.id),
    entityLabel: label,
    summary: context.summary || `${collectionLabel} «${label}» ${verb}`,
    changes: action === "update" ? recordChanges(before, after) : [],
  };
};

const diffArray = (collection, beforeRows = [], afterRows = [], context = {}) => {
  const beforeById = new Map(beforeRows.map((row, index) => [String(row?.id ?? `index:${index}`), row])),
    afterById = new Map(afterRows.map((row, index) => [String(row?.id ?? `index:${index}`), row])),
    entries = [];
  for (const [id, row] of afterById) {
    if (!beforeById.has(id)) entries.push(makeEntry({ collection, action: "create", record: row, after: row, context }));
    else if (!same(beforeById.get(id), row)) entries.push(makeEntry({ collection, action: "update", record: row, before: beforeById.get(id), after: row, context }));
  }
  for (const [id, row] of beforeById)
    if (!afterById.has(id)) entries.push(makeEntry({ collection, action: "delete", record: row, before: row, context }));
  return entries;
};

export function createAuditEntries(before = {}, after = {}, context = {}) {
  const entries = [];
  for (const collection of Object.keys(COLLECTION_LABELS)) {
    if (collection === "settings" || collection === "auditNotes") continue;
    const beforeRows = Array.isArray(before?.[collection]) ? before[collection] : [],
      afterRows = Array.isArray(after?.[collection]) ? after[collection] : [];
    if (!same(beforeRows, afterRows)) entries.push(...diffArray(collection, beforeRows, afterRows, context));
  }
  if (!same(before?.settings || {}, after?.settings || {})) {
    const changes = recordChanges(before?.settings || {}, after?.settings || {});
    if (changes.length)
      entries.push({
        ...makeEntry({ collection: "settings", action: "update", record: { id: "settings", name: "تنظیمات کسب‌وکار" }, before: before?.settings, after: after?.settings, context }),
        changes,
        summary: context.summary || `تنظیمات کسب‌وکار ویرایش شد (${changes.map((item) => item.label).join("، ")})`,
      });
  }
  return entries;
}

const mergeRecent = (logs, entry, windowMs) => {
  const last = logs[logs.length - 1],
    closeEnough = last && new Date(entry.timestamp).getTime() - new Date(last.timestamp).getTime() <= windowMs,
    sameTarget = last?.action === entry.action && last?.collection === entry.collection &&
      last?.entityId === entry.entityId && last?.actorId === entry.actorId;
  if (!closeEnough || !sameTarget || entry.action !== "update") return [...logs, entry];
  const mergedByField = new Map();
  for (const change of last.changes || [])
    mergedByField.set(change.field, { ...change });
  for (const change of entry.changes || []) {
    const previous = mergedByField.get(change.field);
    mergedByField.set(change.field, {
      ...change,
      before: previous ? previous.before : change.before,
    });
  }
  const mergedChanges = [...mergedByField.values()];
  return [...logs.slice(0, -1), { ...entry, id: last.id, changes: mergedChanges }];
};

export function withAudit(before, after, context = {}) {
  if (!after || typeof after !== "object" || same(before, after)) return after;
  const entries = context.bulkSummaryOnly
    ? [bulkEntry(context)]
    : createAuditEntries(before, after, context);
  if (!entries.length) return after;
  let logs = context.preserveIncomingAudit
    ? [...(Array.isArray(after.auditLog) ? after.auditLog : [])]
    : [...(Array.isArray(before?.auditLog) ? before.auditLog : [])];
  for (const entry of entries) logs = mergeRecent(logs, entry, context.mergeWindowMs ?? 8_000);
  return { ...after, auditLog: logs.slice(-5000) };
}

export function auditCollectionLabel(collection) {
  return COLLECTION_LABELS[collection] || collection;
}
