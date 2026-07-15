"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Analytics from "./Analytics";
import JalaliDateInput, { toFaDate } from "./JalaliDateInput";
import MoneyInput from "./MoneyInput";
import InvoiceModal, { getInvoiceNumber } from "./InvoiceModal";
import SystemLog from "./SystemLog";
import ManagementReports, { type ManagementReportAction } from "./ManagementReports";
import FinancialControlCenter from "./FinancialControlCenter";
import { BAHAR_WORKSPACE_ID, supabase } from "../lib/supabase";
import {
  rebaseWorkspaceState,
  workspaceStatesEqual,
} from "../lib/state-rebase.mjs";
import {
  calculateFinancials,
  estimateCogsPerKgDetailed,
  getEffectiveProductPrice,
  getSaleItems,
  getProductPriceComparison,
  mergeSupplierQuotes,
  reconstructProductStock,
  sanitizeSupplierQuotes,
  snapshotLegacySales,
  suggestProductPrice,
  upsertDailyProductPrice,
} from "../lib/finance.mjs";
import {
  buildCustomerLedger,
  calculateInvestorSettlement,
  calculatePartnerBalances,
  EXPENSE_CATEGORIES,
  normalizeCustomerName,
  normalizeExpenseCategory,
  summarizeExpenses,
} from "../lib/accounting.mjs";
import {
  getPaymentAccounts,
  isValidIranianCard,
  isValidIranianIban,
  withPaymentAccounts,
} from "../lib/payment-accounts.mjs";
import {
  buildPaymentLedger,
  CASH_DESTINATION_ID,
  getPaymentDestinations,
  isCashPaymentMethod,
  UNASSIGNED_DESTINATION_ID,
} from "../lib/payments.mjs";
import { formatTomanNumber } from "../lib/currency.mjs";
import { withAudit } from "../lib/audit-log.mjs";
import {
  createPeriodCloseEvent,
  createPeriodReopenEvent,
  getPeriodLock,
} from "../lib/management-reporting.mjs";
import { preparePeriodClose } from "../lib/period-close.mjs";
import { restoreInventoryError } from "../lib/mutation-guards.mjs";
type R = Record<string, any>;
const beans = [
  "روبوستا ویتنام",
  "PB",
  "Cherry",
  "روبوستا اندونزی",
  "روبوستا اوگاندا",
  "عربیکا برزیل",
  "روبوستا هند پارچمنت",
  "روبوستا برزیل کانیلون",
  "عربیکا کلمبیا",
  "عربیکا اتیوپی لکمپتی",
  "عربیکا اتیوپی گوجی",
  "عربیکا کنیا",
  "عربیکا گواتمالا",
  "عربیکا نیکاراگوئه",
  "عربیکا هند Plantation AA",
];
const roastLevels = [
  "مدیوم",
  "مدیوم شکلاتی",
  "مدیوم دارک",
  "دارک",
  "دارک شکلاتی",
  "لایت",
];
const freshSaleItem = (): R => ({
  id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
  product: "",
  roastLevel: roastLevels[0],
  kg: "",
});
const faCollator = new Intl.Collator("fa", { numeric: true, sensitivity: "base" });
const supplierStatusSortValue = (row: R) => {
  if (row.fetchStatus === "error") return "خطای دریافت";
  if (row.sourceStatus?.includes("contact-only")) return "فقط تماس";
  if (row.stale === true) return "قدیمی";
  if (row.stale === false) return "به‌روز";
  return "تازگی نامشخص";
};
const supplierSortValue = (row: R, key: string) => {
  if (key === "status") return supplierStatusSortValue(row);
  return row[key];
};
const sortSupplierRows = (
  rows: R[],
  sort: { key: string; direction: "asc" | "desc" },
) =>
  [...rows].sort((a, b) => {
    const aValue = supplierSortValue(a, sort.key),
      bValue = supplierSortValue(b, sort.key),
      aEmpty =
        aValue == null || aValue === "" || aValue === "—" ||
        (sort.key === "price" && !(Number(aValue) > 0)),
      bEmpty =
        bValue == null || bValue === "" || bValue === "—" ||
        (sort.key === "price" && !(Number(bValue) > 0));
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    if (aEmpty && bEmpty) return 0;
    const comparison =
      sort.key === "price"
        ? Number(aValue) - Number(bValue)
        : faCollator.compare(String(aValue), String(bValue));
    return sort.direction === "asc" ? comparison : -comparison;
  });
const localIsoDate = (date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
const isoAddDays = (iso: string, days: number) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const freshForm = (): R => ({
  date: localIsoDate(),
  receivedDate: localIsoDate(),
  priceDate: localIsoDate(),
});
const defaults: R = {
  stateVersion: 3,
  purchases: [],
  roasts: [],
  products: [],
  mixes: [],
  customers: [],
  sales: [],
  receipts: [],
  checks: [],
  expenses: [],
  partnerSettlements: [],
  investors: [],
  investorPayments: [],
  supplierBills: [],
  supplierPayments: [],
  accountTransactions: [],
  accountTransfers: [],
  periodClosures: [],
  auditLog: [],
  auditNotes: [],
  trash: [],
  adjustments: [],
  priceHistory: [],
  supplierSources: [],
  supplierQuotes: [],
  settings: {
    businessFa: "قهوه بحار",
    businessEn: "BAHAR COFFEE",
    address: "",
    phone1: "",
    phone2: "",
    bank: "",
    card: "",
    iban: "",
    accountHolder: "",
    thanks: "از خرید شما سپاسگزاریم",
    investorName: "سرمایه‌گذار",
    investorPrincipal: 1000,
    investorMonthlyPayment: 50,
    investorStartDate: "2026-07-14",
    investorFunded: false,
    workingCapitalMonths: 1,
    workingCapitalManualReserve: 0,
    split: 50,
    reminder: 7,
  },
};
const renameProduct = (name: string) =>
  (
    ({
      رویش: "اوکونومی",
      شکوفه: "لوکس",
      بهاران: "اسپشیال",
      "میکس بحار": "اوکونومی",
    }) as R
  )[name] || name;
const stateCollectionsWithIds = [
  "purchases", "roasts", "products", "mixes", "customers", "sales",
  "receipts", "checks", "expenses", "priceHistory", "supplierSources",
  "supplierQuotes", "partnerSettlements", "investors", "investorPayments",
  "supplierBills", "supplierPayments", "accountTransactions", "accountTransfers",
  "periodClosures", "auditLog", "auditNotes", "trash", "adjustments",
];
const migrate = (x: R) => {
  const products = (Array.isArray(x.products) ? x.products : defaults.products).map(
      (p: R) => ({ ...p, name: renameProduct(p.name) }),
    ),
    priceHistory = (Array.isArray(x.priceHistory) ? x.priceHistory : [])
      .filter(
        (row: R) =>
          Number(row.priceTomanPerKg ?? row.priceToman ?? row.price) > 0 &&
          (row.effectiveDate || row.date),
      )
      .map((row: R) => ({
        ...row,
        product: renameProduct(row.product || row.productName || ""),
        productId: row.productId == null ? undefined : String(row.productId),
        date: row.effectiveDate || row.date,
        priceToman: Number(
          row.priceTomanPerKg ?? row.priceToman ?? row.price,
        ),
      })),
    effectiveProducts = products.map((product: R) => {
      const effective = getEffectiveProductPrice(
        priceHistory,
        product,
        product.price,
        localIsoDate(),
      );
      return effective.record ? { ...product, price: effective.price } : product;
    }),
    sales = (x.sales || defaults.sales).map((s: R) => ({
      ...s,
      product: renameProduct(s.product),
      items: Array.isArray(s.items)
        ? s.items.map((item: R) => ({ ...item, product: renameProduct(item.product) }))
        : s.items,
    })),
    sourceMixes = Array.isArray(x.mixes) ? x.mixes : [],
    effectivePurchases = Array.isArray(x.purchases)
      ? x.purchases
      : defaults.purchases,
    snapshottedSales = snapshotLegacySales({
      products: effectiveProducts,
      purchases: effectivePurchases,
      sales,
    }),
    mergedSettings = {
      ...defaults.settings,
      ...x.settings,
      businessFa:
        x.settings?.businessFa ||
        x.settings?.business ||
        defaults.settings.businessFa,
    },
    investors = Array.isArray(x.investors)
      ? x.investors
      : Number(mergedSettings.investorPrincipal || mergedSettings.investorMonthlyPayment) > 0
        ? [{
            id: "legacy-investor",
            name: mergedSettings.investorName || "سرمایه‌گذار",
            status: mergedSettings.investorFunded ? "received" : "pending",
            expectedAmount: Number(mergedSettings.investorPrincipal || 0),
            receivedAmount: mergedSettings.investorFunded
              ? Number(mergedSettings.investorPrincipal || 0)
              : 0,
            returnType: "fixed",
            monthlyFixedAmount: Number(mergedSettings.investorMonthlyPayment || 0),
            monthlyRatePercent: Number(mergedSettings.investorPrincipal) > 0
              ? Number(mergedSettings.investorMonthlyPayment || 0) /
                Number(mergedSettings.investorPrincipal) * 100
              : 0,
            receivedDate: mergedSettings.investorFunded
              ? mergedSettings.investorStartDate || ""
              : "",
            active: true,
            note: "مهاجرت از نسخه قبلی؛ تا ثبت واریز واقعی، تعهدی از سود کم نمی‌شود.",
          }]
        : [];
  const migrated: R = {
    ...defaults,
    ...x,
    purchases: effectivePurchases,
    roasts: Array.isArray(x.roasts) ? x.roasts : defaults.roasts,
    products: effectiveProducts,
    mixes: sourceMixes.map((m: R) => ({
      ...m,
      product: renameProduct(m.product),
    })),
    sales: snapshottedSales,
    priceHistory,
    supplierSources: Array.isArray(x.supplierSources) ? x.supplierSources : [],
    supplierQuotes: sanitizeSupplierQuotes(x.supplierQuotes),
    partnerSettlements: Array.isArray(x.partnerSettlements) ? x.partnerSettlements : [],
    investors,
    investorPayments: Array.isArray(x.investorPayments)
      ? x.investorPayments
      : Array.isArray(x.partnerSettlements)
        ? x.partnerSettlements
        : [],
    supplierBills: Array.isArray(x.supplierBills)
      ? x.supplierBills
      : Array.isArray(x.supplierPayables)
        ? x.supplierPayables
        : [],
    supplierPayments: Array.isArray(x.supplierPayments) ? x.supplierPayments : [],
    accountTransactions: Array.isArray(x.accountTransactions) ? x.accountTransactions : [],
    accountTransfers: Array.isArray(x.accountTransfers) ? x.accountTransfers : [],
    periodClosures: Array.isArray(x.periodClosures)
      ? x.periodClosures
      : Array.isArray(x.monthClosures)
        ? x.monthClosures
        : [],
    auditLog: Array.isArray(x.auditLog) ? x.auditLog : [],
    auditNotes: Array.isArray(x.auditNotes) ? x.auditNotes : [],
    trash: Array.isArray(x.trash) ? x.trash : [],
    adjustments: Array.isArray(x.adjustments) ? x.adjustments : [],
    stateVersion: 3,
    settings: withPaymentAccounts(mergedSettings, getPaymentAccounts(mergedSettings)),
  };
  for (const collection of stateCollectionsWithIds)
    migrated[collection] = (migrated[collection] || []).map((row: R, index: number) =>
      row?.id == null || String(row.id).trim() === ""
        ? { ...row, id: `legacy-${collection}-${index}` }
        : row,
    );
  return migrated;
};
defaults.settings.thanks = "با تشکر از انتخاب شما";
const f = (n: number) =>
  new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 }).format(n);
const fm = (n: number) =>
  new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 3 }).format(n);
const fThousandToman = (toman: number) =>
  formatTomanNumber(Number(toman) || 0);
const fMoneyThousand = (millionToman: number) =>
  fThousandToman(Number(millionToman || 0) * 1_000_000);
const moneyThousandLabel = (millionToman: number) =>
  `${fMoneyThousand(millionToman)} تومان`;
const rowAmountMillion = (row: R) =>
  row?.amountToman != null
    ? Number(row.amountToman || 0) / 1_000_000
    : Number(row?.amount || 0);
const rowTotalMillion = (row: R) =>
  row?.totalToman != null
    ? Number(row.totalToman || 0) / 1_000_000
    : Number(row?.total || 0);
const isLikelyTomanEnteredAsThousand = (value: unknown) =>
  Number(value) >= 100_000;
const thousandTomanHint =
  "قیمت را مستقیم به تومان وارد کنید؛ مثلاً 1.270.000 تومان";
const deltaLabel = (value: number | null) =>
  value == null ? "سابقه کافی نیست" : `${value > 0 ? "+" : ""}${f(value)}٪`;
const supplierFetchErrorFa = (code: string) =>
  ({
    FETCH_TIMEOUT: "پایان زمان انتظار",
    FETCH_FAILED: "عدم دسترسی به منبع",
    RESPONSE_TOO_LARGE: "پاسخ بیش از حد مجاز",
    NO_QUOTES_FOUND: "قیمت معتبر پیدا نشد",
    URL_NOT_ALLOWED: "نشانی غیرمجاز",
    REDIRECT_REJECTED: "تغییر مسیر غیرمجاز",
    UNSUPPORTED_CONTENT_TYPE: "نوع پاسخ نامعتبر",
  })[code] || (String(code || "").startsWith("HTTP_") ? "خطای پاسخ منبع" : "خطای نامشخص");
const isIsoDate = (s: any) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ""))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const nav = [
  "داشبورد",
  "تحلیل فروش",
  "خرید دان سبز",
  "تولید و رُست",
  "میکس و تولید",
  "انبار",
  "محصولات و فرمول‌ها",
  "قیمت‌ها و تأمین‌کنندگان",
  "مشتریان",
  "مطالبات و بدهکاران",
  "فروش و فاکتورها",
  "دریافت‌ها",
  "گردش حساب‌ها",
  "بدهی تأمین‌کنندگان",
  "سرمایه‌گذاران",
  "چک‌ها",
  "خریدها و هزینه‌های کارگاه",
  "برداشت شرکا",
  "گزارش‌ها",
  "بستن ماه",
  "لاگ سیستم",
  "تنظیمات و بکاپ",
];
const mergeSupplierDirectory = (
  existing: R[],
  incoming: R[],
  results: R[],
  fetchedAt: string,
) => {
  const oldById = new Map((existing || []).map((source: R) => [String(source.id), source])),
    resultById = new Map((results || []).map((result: R) => [String(result.sourceId), result])),
    merged = (incoming || []).map((source: R) => {
      const previous = oldById.get(String(source.id)) || {},
        result = resultById.get(String(source.id));
      oldById.delete(String(source.id));
      return {
        ...previous,
        ...source,
        ...(result
          ? {
              lastFetchStatus: result.status,
              lastFetchError: result.error || "",
              lastFetchedAt: fetchedAt,
              lastQuoteCount: result.count || 0,
            }
          : {}),
      };
    });
  return [...merged, ...oldById.values()];
};
export default function CoffeeApp() {
  const receiptPreviewId = useId();
  const [data, setData] = useState<R>(defaults),
    [ready, setReady] = useState(false),
    [page, setPage] = useState(nav[0]),
    [form, setForm] = useState<R>(() => freshForm()),
    [editing, setEditing] = useState<{ collection: string; id: string } | null>(null),
    [msg, setMsg] = useState(""),
    [pcts, setPcts] = useState([70, 20, 10, 0]),
    [selectedInvoice, setSelectedInvoice] = useState<R | null>(null),
    [undoAction, setUndoAction] = useState<{
      id: string;
      label: string;
      restore: () => void;
    } | null>(null),
    [saleItems, setSaleItems] = useState<R[]>(() => [freshSaleItem()]),
    [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null),
    [desktopRevision, setDesktopRevision] = useState(0),
    [desktopReady, setDesktopReady] = useState(false),
    [desktopStatus, setDesktopStatus] = useState("مرورگر محلی"),
    [desktopInfo, setDesktopInfo] = useState<R | null>(null),
    [priceSyncing, setPriceSyncing] = useState(false),
    [authReady, setAuthReady] = useState(false),
    [session, setSession] = useState<R | null>(null),
    [cloudReady, setCloudReady] = useState(false),
    [cloudStatus, setCloudStatus] = useState("در حال اتصال…"),
    [mobileMenuOpen, setMobileMenuOpen] = useState(false),
    [supplierSort, setSupplierSort] = useState<{
      key: string;
      direction: "asc" | "desc";
    }>({ key: "name", direction: "asc" }),
    [paymentLedgerFilter, setPaymentLedgerFilter] = useState<R>({
      destination: "all",
      method: "all",
      customer: "all",
      from: "",
      to: "",
    });
  const desktopRevisionRef = useRef(0),
    cloudRevisionRef = useRef(0),
    cloudBaseRef = useRef<{ revision: number; state: R } | null>(null),
    cloudPendingRemoteRef = useRef<{ revision: number; state: R } | null>(null),
    cloudSyncRunningRef = useRef(false),
    cloudSyncRequestedRef = useRef(false),
    cloudSyncRunnerRef = useRef<() => Promise<void>>(async () => {}),
    priceSyncingRef = useRef(false),
    restoreInProgressRef = useRef(false),
    receiptSubmitLockRef = useRef(false),
    latestDataRef = useRef(data),
    desktopSaveQueueRef = useRef<Promise<any>>(Promise.resolve());
  const commitData = useCallback((update: R | ((current: R) => R), context: R = {}) => {
    setData((current: R) => {
      const next = typeof update === "function" ? update(current) : update,
        audited = withAudit(current, next, {
        ...context,
        actorId: session?.user?.id || null,
        actorEmail: session?.user?.email || "سیستم",
        source: context.source || "manual",
      });
      latestDataRef.current = audited;
      return audited;
    });
  }, [session?.user?.email, session?.user?.id]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mobileMenuOpen]);
  useEffect(() => {
    if (!undoAction) return;
    const timer = window.setTimeout(() => setUndoAction(null), 30_000),
      undoWithKeyboard = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null,
          editingText = target?.matches("input, textarea, [contenteditable='true']");
        if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z" || editingText)
          return;
        event.preventDefault();
        undoAction.restore();
        setUndoAction(null);
        setMsg("اطلاعات حذف‌شده برگردانده شد");
      };
    window.addEventListener("keydown", undoWithKeyboard);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", undoWithKeyboard);
    };
  }, [undoAction]);
  const queueDesktopSave=useCallback((snapshot:R)=>{const api=window.baharDesktop;if(!api||restoreInProgressRef.current)return Promise.resolve();const task=desktopSaveQueueRef.current.catch(()=>{}).then(async()=>{const r=await api.saveState(snapshot,desktopRevisionRef.current);desktopRevisionRef.current=r.revision;setDesktopRevision(r.revision);setDesktopStatus("SQLite فعال");return r});desktopSaveQueueRef.current=task.catch(()=>{setDesktopStatus("SQLite خطا")});return task},[]);
  const requestCloudSync = useCallback(() => {
    cloudSyncRequestedRef.current = true;
    if (!cloudSyncRunningRef.current) void cloudSyncRunnerRef.current();
  }, []);
  useEffect(() => {
    cloudSyncRunnerRef.current = async () => {
    if (cloudSyncRunningRef.current || !cloudReady || !session?.user?.id) return;
    cloudSyncRunningRef.current = true;
    try {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        cloudSyncRequestedRef.current = false;
        const pending = cloudPendingRemoteRef.current,
          acknowledged = cloudBaseRef.current;
        if (pending && (!acknowledged || pending.revision > acknowledged.revision)) {
          cloudPendingRemoteRef.current = null;
          const rebased = rebaseWorkspaceState({
            base: acknowledged?.state || pending.state,
            local: latestDataRef.current,
            remote: pending.state,
          });
          cloudBaseRef.current = pending;
          cloudRevisionRef.current = pending.revision;
          latestDataRef.current = rebased.state;
          setData(rebased.state);
          if (rebased.conflicts.length) {
            setCloudStatus("تعارض هم‌زمان با حفظ نسخه محلی");
            setMsg(`تغییر هم‌زمان در ${rebased.conflicts.length} فیلد ادغام شد؛ مقدار این دستگاه حفظ شد و جزئیات در لاگ دو کاربر قابل بررسی است.`);
          } else {
            setCloudStatus("تغییرات کاربر دیگر ادغام شد");
          }
          if (window.baharDesktop) void queueDesktopSave(rebased.state);
        } else if (pending) {
          cloudPendingRemoteRef.current = null;
        }

        const base = cloudBaseRef.current,
          candidate = latestDataRef.current;
        if (!base || workspaceStatesEqual(candidate, base.state)) {
          setCloudStatus("آنلاین و همگام");
          if (cloudSyncRequestedRef.current || cloudPendingRemoteRef.current) continue;
          break;
        }

        const expectedRevision = base.revision,
          { data: updated, error } = await supabase
            .from("bahar_workspaces")
            .update({
              state: candidate,
              revision: expectedRevision + 1,
              updated_at: new Date().toISOString(),
              updated_by: session.user.id,
            })
            .eq("id", BAHAR_WORKSPACE_ID)
            .eq("revision", expectedRevision)
            .select("revision");
        if (error) {
          setCloudStatus("خطا در ذخیره آنلاین — نسخه محلی محفوظ است");
          setMsg("ذخیره آنلاین فعلاً ناموفق بود؛ دریافت و تغییرات این دستگاه حذف نشده‌اند و با اتصال بعدی دوباره همگام می‌شوند");
          break;
        }
        if (updated?.length) {
          const revision = Number(updated[0].revision || expectedRevision + 1);
          if (!cloudBaseRef.current || revision >= cloudBaseRef.current.revision) {
            cloudBaseRef.current = { revision, state: candidate };
            cloudRevisionRef.current = revision;
          }
          setCloudStatus("آنلاین و همگام");
          if (
            !workspaceStatesEqual(latestDataRef.current, candidate) ||
            cloudSyncRequestedRef.current ||
            cloudPendingRemoteRef.current
          )
            continue;
          break;
        }

        setCloudStatus("تعارض هم‌زمان؛ در حال ادغام امن…");
        const { data: latest, error: latestError } = await supabase
          .from("bahar_workspaces")
          .select("state,revision")
          .eq("id", BAHAR_WORKSPACE_ID)
          .single();
        if (latestError || !latest) {
          setCloudStatus("خطا در دریافت نسخه جدید — نسخه محلی محفوظ است");
          setMsg("نسخه آنلاین تازه دریافت نشد؛ تغییرات این دستگاه همچنان محفوظ است و بعداً دوباره تلاش می‌شود");
          break;
        }
        const remote = {
          revision: Number(latest.revision || 0),
          state: migrate(latest.state),
        };
        if (
          !cloudPendingRemoteRef.current ||
          remote.revision > cloudPendingRemoteRef.current.revision
        )
          cloudPendingRemoteRef.current = remote;
      }
    } finally {
      cloudSyncRunningRef.current = false;
      if (cloudSyncRequestedRef.current || cloudPendingRemoteRef.current)
        queueMicrotask(requestCloudSync);
    }
    };
    return () => {
      cloudSyncRunnerRef.current = async () => {};
    };
  }, [cloudReady, queueDesktopSave, requestCloudSync, session?.user?.id]);
  const runSupplierSync = useCallback(async (automatic = false) => {
    const api = window.baharDesktop;
    if (
      !api?.syncSupplierPrices ||
      priceSyncingRef.current ||
      restoreInProgressRef.current
    )
      return null;
    priceSyncingRef.current = true;
    setPriceSyncing(true);
    try {
      const result = await api.syncSupplierPrices(),
        okCount = (result.results || []).filter((row: R) => row.status === "ok").length,
        errorCount = (result.results || []).length - okCount;
      if (restoreInProgressRef.current) return null;
      commitData((current: R) => ({
        ...current,
        supplierSources: mergeSupplierDirectory(
          current.supplierSources || [],
          result.sources || [],
          result.results || [],
          result.fetchedAt,
        ),
        supplierQuotes: mergeSupplierQuotes(
          current.supplierQuotes || [],
          result.quotes || [],
          { nowIso: result.fetchedAt, retentionDays: 180 },
        ),
        settings: {
          ...current.settings,
          lastSupplierSyncAttemptAt: result.fetchedAt,
          lastSupplierSyncAt:
            okCount > 0
              ? result.fetchedAt
              : current.settings?.lastSupplierSyncAt || "",
          lastSupplierSyncResults: result.results || [],
        },
      }), {
        source: automatic ? "scheduled_supplier_sync" : "manual_supplier_sync",
        summary: `قیمت تأمین‌کنندگان همگام شد: ${okCount} منبع موفق${errorCount ? ` و ${errorCount} منبع ناموفق` : ""}`,
        bulkSummaryOnly: true,
      });
      if (!automatic)
        setMsg(
          `به‌روزرسانی منابع: ${okCount} موفق${errorCount ? ` · ${errorCount} ناموفق` : ""}`,
        );
      return result;
    } catch {
      if (!automatic) setMsg("دریافت قیمت منابع ناموفق بود؛ اطلاعات قبلی حفظ شد");
      return null;
    } finally {
      priceSyncingRef.current = false;
      setPriceSyncing(false);
    }
  }, [commitData]);
  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data: authData }) => {
      if (!active) return;
      setSession(authData.session);
      setAuthReady(true);
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      setAuthReady(true);
      if (!nextSession) {
        setCloudReady(false);
        setCloudStatus("خارج از حساب");
      }
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);
  useEffect(() => {
    (async () => {
      try {
        const api = window.baharDesktop;
        if (api) {
          const loaded = await api.loadState();
          setDesktopInfo(await api.getInfo());
          if (loaded) {
            setData(migrate(loaded.state));
            setDesktopRevision(loaded.revision);
            desktopRevisionRef.current = loaded.revision;
          } else {
            const raw = localStorage.getItem("bahar-coffee-data-v2"),
              initial = raw ? migrate(JSON.parse(raw)) : defaults;
            setData(initial);
            const saved = await api.importState(initial, 0);
            setDesktopRevision(saved.revision);
            desktopRevisionRef.current = saved.revision;
          }
          setDesktopStatus("SQLite فعال");
          setDesktopReady(true);
          setReady(true);
          return;
        }
        const raw = localStorage.getItem("bahar-coffee-data-v2");
        if (raw) {
          const old = JSON.parse(raw),
            oneSample =
              Array.isArray(old.sales) &&
              old.sales.length === 1 &&
              Number(old.sales[0]?.kg) === 410;
          let next = migrate(old);
          next.purchases = next.purchases.map((p: R) => ({
            ...p,
            unitPriceToman:
              p.unitPriceToman || Math.round(((p.total || 0) * 1e6) / p.kg),
            totalToman: p.totalToman || Math.round((p.total || 0) * 1e6),
            total: p.total ?? p.totalToman / 1e6,
          }));
          if (oneSample)
            next = {
              ...next,
              purchases: defaults.purchases,
              roasts: defaults.roasts,
              mixes: defaults.mixes,
              sales: defaults.sales,
              receipts: defaults.receipts,
              expenses: defaults.expenses,
              checks: defaults.checks,
            };
          setData(next);
        }
      } catch {
        setMsg("داده ذخیره‌شده معتبر نبود؛ نمونه امن بارگذاری شد");
        setDesktopStatus("SQLite خطا");
      }
      setDesktopReady(true);
      setReady(true);
    })();
  }, []);
  useEffect(() => {
    if (!authReady || !session?.user?.id || !desktopReady) return;
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (!active) return;
      setCloudReady(false);
      setCloudStatus("در حال دریافت اطلاعات مشترک…");
      const { data: cloudRow, error } = await supabase
        .from("bahar_workspaces")
        .select("state,revision,updated_at")
        .eq("id", BAHAR_WORKSPACE_ID)
        .single();
      if (!active) return;
      if (error || !cloudRow) {
        setCloudStatus("خطا در دریافت اطلاعات مشترک");
        setMsg("اتصال به دیتابیس مشترک برقرار نشد؛ دوباره وارد شوید");
        return;
      }
      const shared = migrate(cloudRow.state);
      const revision = Number(cloudRow.revision || 0);
      cloudBaseRef.current = { revision, state: shared };
      cloudPendingRemoteRef.current = null;
      cloudRevisionRef.current = revision;
      latestDataRef.current = shared;
      setData(shared);
      setCloudStatus("آنلاین و همگام");
      setCloudReady(true);
      if (window.baharDesktop) void queueDesktopSave(shared);
    })();

    const channel = supabase
      .channel(`bahar-workspace-${BAHAR_WORKSPACE_ID}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "bahar_workspaces",
          filter: `id=eq.${BAHAR_WORKSPACE_ID}`,
        },
        (payload) => {
          const remote = payload.new as R,
            revision = Number(remote.revision || 0);
          if (!active) return;
          const newestKnownRevision = Math.max(
            cloudBaseRef.current?.revision || 0,
            cloudPendingRemoteRef.current?.revision || 0,
          );
          if (revision <= newestKnownRevision) return;
          const shared = migrate(remote.state);
          cloudPendingRemoteRef.current = { revision, state: shared };
          setCloudStatus("تغییرات جدید دریافت شد؛ در حال ادغام…");
          requestCloudSync();
        },
      )
      .subscribe();
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [authReady, session?.user?.id, desktopReady, queueDesktopSave, requestCloudSync]);
  useEffect(() => {
    if (ready && !window.baharDesktop)
      localStorage.setItem("bahar-coffee-data-v2", JSON.stringify(data));
  }, [data, ready]);
  useEffect(() => {
    if (!ready || !cloudReady || !session?.user?.id) return;
    latestDataRef.current = data;
    if (cloudBaseRef.current && workspaceStatesEqual(data, cloudBaseRef.current.state))
      return;
    const timer = setTimeout(requestCloudSync, 650);
    return () => clearTimeout(timer);
  }, [data, ready, cloudReady, session?.user?.id, requestCloudSync]);
  useEffect(() => {
    const retry = () => requestCloudSync();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [requestCloudSync]);
  useEffect(()=>{latestDataRef.current=data},[data]);
  useEffect(() => {
    const api = window.baharDesktop,
      snapshot = latestDataRef.current,
      lastAttempt = String(snapshot.settings?.lastSupplierSyncAttemptAt || "");
    if (
      !ready ||
      !desktopReady ||
      !api?.syncSupplierPrices ||
      restoreInProgressRef.current
    )
      return;
    if (
      lastAttempt.slice(0, 10) === localIsoDate() &&
      (snapshot.supplierSources || []).length > 0
    )
      return;
    void runSupplierSync(true);
  }, [desktopReady, ready, runSupplierSync]);
  useEffect(() => {
    if (!desktopReady || !window.baharDesktop) return;
    const t = setTimeout(async () => {
      try {
        await queueDesktopSave(data);
      } catch (e: any) {
        setDesktopStatus("SQLite خطا");
        if (String(e).includes("REVISION_CONFLICT"))
          setMsg("تعارض نسخه SQLite؛ برنامه را دوباره باز کنید");
      }
    }, 400);
    return () => clearTimeout(t);
  }, [data, desktopReady, queueDesktopSave]);
  useEffect(()=>{const api=window.baharDesktop;if(!api)return;return api.onFlushRequest(()=>{queueDesktopSave(latestDataRef.current).finally(()=>api.flushComplete())})},[desktopReady, queueDesktopSave]);
  const C = useMemo(() => {
    const purchased = Object.fromEntries(
        beans.map((b) => [
          b,
          data.purchases
            .filter((x: R) => x.bean === b)
            .reduce((s: number, x: R) => s + x.kg, 0),
        ]),
      ),
      roasted = Object.fromEntries(
        beans.map((b) => [
          b,
          data.roasts
            .filter((x: R) => x.bean === b)
            .reduce((s: number, x: R) => s + x.input * 0.88, 0),
        ]),
      );
    for (const m of data.mixes) {
      const p = data.products.find((x: R) => x.name === m.product);
      (m.formulaSnapshot || p?.formula || []).forEach(
        (q: R) =>
          (roasted[q.bean] = (roasted[q.bean] || 0) - (m.kg * q.pct) / 100),
      );
    }
    const final = Object.fromEntries(
      data.products.map((p: R) => [
        p.name,
        data.mixes
          .filter((m: R) => m.product === p.name)
          .reduce((s: number, m: R) => s + m.kg, 0) -
          data.sales
            .flatMap((sale: R) => getSaleItems(sale))
            .filter((item: R) => item.product === p.name)
            .reduce((s: number, item: R) => s + item.kg, 0),
      ]),
    );
    const financial = calculateFinancials(data, { to: localIsoDate() }),
      sales = financial.revenue,
      received = financial.clearedCash,
      expenses = financial.expenses,
      cogs = financial.cogs,
      profit = financial.operatingProfit,
      cashProfit = financial.distributable,
      investorObligation = financial.investorObligation;
    return {
      ...financial,
      purchased,
      roasted,
      final,
      sales,
      received,
      expenses,
      cogs,
      profit,
      cashProfit,
      investorObligation,
      green:
        Object.values(purchased).reduce((a: number, b: any) => a + b, 0) -
        data.roasts.reduce((s: number, x: R) => s + x.input, 0),
      roast: Object.values(roasted).reduce((a: number, b: any) => a + b, 0),
      finished: Object.values(final).reduce((a: number, b: any) => a + b, 0),
    };
  }, [data]);
  const currentAccountingDate = localIsoDate(),
    customerLedger = buildCustomerLedger(data, { asOf: currentAccountingDate }),
    expenseSummary = summarizeExpenses(data, { asOf: currentAccountingDate }),
    monthlyPartnerBalances = calculatePartnerBalances(data, {
      from: expenseSummary.bounds.month.from,
      to: currentAccountingDate,
    }),
    investorSettlement = calculateInvestorSettlement(data, {
      asOf: currentAccountingDate,
    }),
    selectedInvoiceLedger = selectedInvoice
      ? customerLedger.invoices.find(
          (invoice: R) => String(invoice.saleId) === String(selectedInvoice.id),
        )
      : null,
    selectedInvoiceCustomerLedger = selectedInvoiceLedger
      ? customerLedger.byCustomer[selectedInvoiceLedger.customerKey]
      : null,
    selectedInvoiceOtherBalance = Math.max(
      Number(selectedInvoiceCustomerLedger?.debt || 0) - Number(selectedInvoiceLedger?.open || 0),
      0,
    );
  const offerUndo = (label: string, restore: () => void) =>
      setUndoAction({
        id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-undo`,
        label,
        restore,
      }),
    runUndo = () => {
      if (!undoAction) return;
      undoAction.restore();
      setUndoAction(null);
      setMsg("اطلاعات حذف‌شده برگردانده شد");
    };
  const resetForm = () => {
      setForm(freshForm());
      setSaleItems([freshSaleItem()]);
      setEditing(null);
      setMsg("");
    },
    closedPeriodForDate = (date: string) => {
      if (!date) return null;
      const lock = getPeriodLock(data, date);
      return lock.locked
        ? { ...lock.latest, ...lock.bounds, periodKey: lock.periodKey }
        : null;
    },
    recordBusinessDate = (row: R) => String(
      row.date || row.paymentDate || row.receivedDate || row.clearedDate || row.dueDate || "",
    ),
    startEdit = (collection: string, row: R, values: R = row) => {
      const closedPeriod = closedPeriodForDate(recordBusinessDate(row));
      if (closedPeriod) {
        setMsg(`این رکورد در ماه بسته‌شده ${closedPeriod.periodLabel || closedPeriod.periodKey} است؛ ابتدا ماه را با ثبت دلیل باز کنید.`);
        return;
      }
      setEditing({ collection, id: String(row.id) });
      setForm({
        ...freshForm(),
        ...values,
        ...(collection === "sales" ? { finalTotal: values.total } : {}),
      });
      if (collection === "sales") setSaleItems(getSaleItems(row).map((item: R) => ({ ...item })));
      window.scrollTo({ top: 0, behavior: "smooth" });
      setMsg("در حال ویرایش؛ پس از اصلاح روی «ثبت تغییرات» بزنید");
    },
    removeRecord = (collection: string, row: R, warning = "این رکورد حذف شود؟") => {
      const closedPeriod = closedPeriodForDate(recordBusinessDate(row));
      if (closedPeriod) {
        setMsg(`حذف از ماه بسته‌شده ${closedPeriod.periodLabel || closedPeriod.periodKey} مجاز نیست؛ ابتدا ماه را باز کنید.`);
        return false;
      }
      if (collection === "purchases") {
        const remainingKg = data.purchases
            .filter((item: R) => item.bean === row.bean && String(item.id) !== String(row.id))
            .reduce((sum: number, item: R) => sum + (+item.kg || 0), 0),
          consumedKg = data.roasts
            .filter((item: R) => item.bean === row.bean)
            .reduce((sum: number, item: R) => sum + (+item.input || 0), 0);
        if (remainingKg + 1e-9 < consumedKg) {
          setMsg("این خرید قابل حذف نیست؛ بخشی از آن قبلاً وارد رُست شده است. ابتدا رکورد رُست را اصلاح کنید.");
          return false;
        }
      }
      if (collection === "roasts" && (C.roasted[row.bean] || 0) - (+row.input || 0) * 0.88 < -1e-9) {
        setMsg("این رُست قابل حذف نیست؛ بخشی از خروجی آن در تولید محصول مصرف شده است.");
        return false;
      }
      if (collection === "mixes" && (C.final[row.product] || 0) - (+row.kg || 0) < -1e-9) {
        setMsg("این تولید قابل حذف نیست؛ بخشی از محصول آن فروخته شده است.");
        return false;
      }
      if (!confirm(warning)) return false;
      const originalIndex = (data[collection] || []).findIndex(
          (item: R) => String(item.id) === String(row.id),
        ),
        deletedRow = structuredClone(row),
        trashId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-trash`;
      commitData((current: R) => ({
        ...current,
        [collection]: (current[collection] || []).filter(
          (item: R) => String(item.id) !== String(row.id),
        ),
        trash: [...(current.trash || []), {
          id: trashId,
          collection,
          entityId: String(row.id),
          entityLabel: row.name || row.title || row.customer || row.product || row.bean || row.date || "رکورد",
          originalIndex,
          snapshot: deletedRow,
          deletedAt: new Date().toISOString(),
          deletedBy: session?.user?.email || "سیستم",
        }],
      }), { summary: `${row.name || row.title || row.customer || "رکورد"} حذف و به سطل بازیابی منتقل شد` });
      if (editing?.collection === collection && editing.id === String(row.id))
        resetForm();
      offerUndo("رکورد حذف شد", () => {
        const latest = latestDataRef.current,
          lock = getPeriodLock(latest, recordBusinessDate(deletedRow)),
          inventoryError = restoreInventoryError(latest, collection, deletedRow);
        if (lock.locked) {
          setMsg(`بازیابی متوقف شد؛ ماه ${lock.periodKey} بسته است. ابتدا ماه را با ثبت دلیل باز کنید.`);
          return;
        }
        if (inventoryError) {
          setMsg(inventoryError);
          return;
        }
        commitData((current: R) => {
          if (getPeriodLock(current, recordBusinessDate(deletedRow)).locked ||
              restoreInventoryError(current, collection, deletedRow)) return current;
          const rows = [...(current[collection] || [])];
          if (rows.some((item: R) => String(item.id) === String(deletedRow.id)))
            return current;
          rows.splice(Math.max(0, Math.min(originalIndex, rows.length)), 0, deletedRow);
          return {
            ...current,
            [collection]: rows,
            trash: (current.trash || []).filter((item: R) => item.id !== trashId),
          };
        }, { actionOverride: "restore", summary: `${deletedRow.name || deletedRow.title || deletedRow.customer || "رکورد"} از سطل بازیابی شد` });
      });
      setMsg("رکورد حذف شد؛ تا ۳۰ ثانیه امکان بازگردانی دارید");
      return true;
    },
    rowActions = (collection: string, row: R, values: R = row, warning?: string) => (
      <div className="row-actions">
        <button type="button" className="link" onClick={() => startEdit(collection, row, values)}>
          ویرایش
        </button>
        <button type="button" className="link danger" onClick={() => removeRecord(collection, row, warning)}>
          حذف
        </button>
      </div>
    ),
    add = (key: string, r: R) => {
      const activeEdit = editing?.collection === key ? editing : null,
        previous = activeEdit
          ? (data[key] || []).find((item: R) => String(item.id) === activeEdit.id)
          : null,
        oldClosedPeriod = previous ? closedPeriodForDate(recordBusinessDate(previous)) : null,
        newClosedPeriod = closedPeriodForDate(recordBusinessDate(r));
      if (oldClosedPeriod || newClosedPeriod) {
        const closedPeriod = oldClosedPeriod || newClosedPeriod;
        setMsg(`ثبت یا اصلاح رکورد در ماه بسته‌شده ${closedPeriod.periodLabel || closedPeriod.periodKey} مجاز نیست.`);
        return;
      }
      commitData((current: R) => {
        const previous = activeEdit
            ? (current[key] || []).find((item: R) => String(item.id) === activeEdit.id)
            : null,
          next: R = {
            ...current,
            [key]: activeEdit
              ? (current[key] || []).map((item: R) =>
                  String(item.id) === activeEdit.id ? { ...item, ...r, id: item.id } : item,
                )
              : [
                  ...(current[key] || []),
                  {
                    id:
                      globalThis.crypto?.randomUUID?.() ||
                      `${Date.now()}-${Math.random()}`,
                    ...r,
                  },
                ],
        };
        if (key === "customers" && previous?.name && previous.name !== r.name) {
          const previousNameKey = normalizeCustomerName(previous.name),
            previousNameIsUnique = (current.customers || []).filter(
              (customer: R) => normalizeCustomerName(customer.name) === previousNameKey,
            ).length === 1;
          for (const related of ["sales", "receipts", "checks"])
            next[related] = (current[related] || []).map((item: R) =>
              (item.customerId != null
                ? String(item.customerId) === String(previous.id)
                : previousNameIsUnique && normalizeCustomerName(item.customer) === previousNameKey)
                ? { ...item, customer: r.name, customerId: item.customerId ?? previous.id }
                : item,
            );
        }
        return next;
      }, { summary: activeEdit ? "اطلاعات رکورد اصلاح شد" : "رکورد جدید ثبت شد" });
      resetForm();
      setMsg(activeEdit ? "تغییرات ذخیره شد" : "ذخیره شد");
    },
    restoreTrashRecord = (trashRow: R) => {
      const snapshot = trashRow?.snapshot,
        collection = String(trashRow?.collection || ""),
        closedPeriod = closedPeriodForDate(recordBusinessDate(snapshot || {}));
      if (!snapshot || !collection) return setMsg("نسخه حذف‌شده معتبر نیست");
      if (closedPeriod)
        return setMsg(`این رکورد متعلق به ماه بسته‌شده ${closedPeriod.periodLabel || closedPeriod.periodKey} است؛ ابتدا ماه را باز کنید.`);
      const inventoryError = restoreInventoryError(data, collection, snapshot);
      if (inventoryError) return setMsg(inventoryError);
      commitData((current: R) => {
        if (getPeriodLock(current, recordBusinessDate(snapshot)).locked ||
            restoreInventoryError(current, collection, snapshot)) return current;
        if (collection === "paymentAccounts") {
          const accounts = getPaymentAccounts(current.settings);
          if (accounts.some((row: R) => String(row.id) === String(snapshot.id))) return current;
          accounts.splice(Math.max(0, Math.min(Number(trashRow.originalIndex) || 0, accounts.length)), 0, snapshot);
          return {
            ...current,
            settings: withPaymentAccounts(current.settings, accounts),
            trash: (current.trash || []).filter((row: R) => row.id !== trashRow.id),
          };
        }
        const rows = [...(current[collection] || [])];
        if (rows.some((row: R) => String(row.id) === String(snapshot.id))) return current;
        rows.splice(Math.max(0, Math.min(Number(trashRow.originalIndex) || 0, rows.length)), 0, snapshot);
        const next: R = {
          ...current,
          [collection]: rows,
          trash: (current.trash || []).filter((row: R) => row.id !== trashRow.id),
        };
        if (collection === "priceHistory") {
          const product = current.products.find((row: R) =>
            String(row.id) === String(snapshot.productId) || row.name === snapshot.product,
          );
          if (product) {
            const price = getEffectiveProductPrice(rows, product, product.price, localIsoDate()).price;
            next.products = current.products.map((row: R) =>
              String(row.id) === String(product.id) ? { ...row, price } : row,
            );
          }
        }
        return next;
      }, { actionOverride: "restore", summary: `${trashRow.entityLabel || "رکورد"} از سطل بازیابی شد` });
      setMsg("رکورد با موفقیت بازیابی شد");
    },
    validateFinancialRow = (collection: string, row: R) => {
      const amountToman = Number(row.amountToman ?? row.totalToman ?? 0),
        date = recordBusinessDate(row);
      if (["accountTransactions", "supplierBills", "supplierPayments", "investorPayments"].includes(collection) && !isIsoDate(date))
        throw new Error("تاریخ معتبر الزامی است");
      if (["accountTransactions", "supplierPayments", "investorPayments"].includes(collection) && !(amountToman > 0))
        throw new Error("مبلغ باید بیشتر از صفر باشد");
      if (collection === "accountTransactions" && !getPaymentAccounts(data.settings).some((account: R) => String(account.id) === String(row.accountId)))
        throw new Error("حساب معتبر را انتخاب کنید");
      if (collection === "supplierBills") {
        if (!String(row.supplier || "").trim() || !(Number(row.totalToman) > 0))
          throw new Error("نام تأمین‌کننده و مبلغ کل مثبت الزامی است");
        if (!isIsoDate(row.dueDate) || row.dueDate < row.date)
          throw new Error("سررسید معتبر و بعد از تاریخ صورتحساب الزامی است");
      }
      if (collection === "supplierPayments") {
        if (!String(row.supplier || "").trim())
          throw new Error("تأمین‌کننده پرداخت را مشخص کنید");
        if (row.billId) {
          const linkedBill = (data.supplierBills || []).find((bill: R) => String(bill.id) === String(row.billId)),
            normalizeSupplier = (value: unknown) => String(value || "").replace(/\u200c/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
          if (!linkedBill) throw new Error("صورتحساب متصل پیدا نشد؛ صورتحساب معتبر را انتخاب کنید");
          if (normalizeSupplier(linkedBill.supplier) !== normalizeSupplier(row.supplier))
            throw new Error("تأمین‌کننده پرداخت باید با صورتحساب متصل یکسان باشد");
        }
      }
      if (collection === "investors") {
        if (!String(row.name || "").trim()) throw new Error("نام سرمایه‌گذار الزامی است");
        const status = String(row.status || "pending"),
          received = Number(row.receivedAmountToman || 0),
          fixed = Number(row.monthlyFixedAmountToman || 0),
          rate = Number(row.monthlyRatePercent || 0);
        if (status === "received" && (!(received > 0) || !isIsoDate(row.receivedDate)))
          throw new Error("برای فعال‌شدن تعهد، مبلغ و تاریخ واریز واقعی الزامی است");
        if (status === "closed" && (!isIsoDate(row.receivedDate) || !(received > 0) || !isIsoDate(row.closedDate) || row.closedDate < row.receivedDate))
          throw new Error("برای قرارداد پایان‌یافته، مبلغ و تاریخ دریافت و تاریخ پایان معتبر الزامی است");
        if ((status === "received" || status === "closed") && (row.returnType === "fixed" ? !(fixed > 0) : !(rate > 0)))
          throw new Error("مبلغ ثابت یا درصد ماهانه باید بیشتر از صفر باشد");
      }
      if (collection === "investorPayments") {
        if (!(data.investors || []).some((investor: R) => String(investor.id) === String(row.investorId)))
          throw new Error("سرمایه‌گذار معتبر را انتخاب کنید");
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(row.periodKey || "")))
          throw new Error("دوره شمسی باید مانند ۱۴۰۵-۰۴ باشد");
      }
    },
    upsertFinancialRecord = (collection: string, row: R) => {
      validateFinancialRow(collection, row);
      const previous = (data[collection] || []).find((item: R) => String(item.id) === String(row.id)),
        oldLock = previous ? closedPeriodForDate(recordBusinessDate(previous)) : null,
        newLock = closedPeriodForDate(recordBusinessDate(row));
      if (oldLock || newLock)
        throw new Error(`ماه ${oldLock?.periodKey || newLock?.periodKey} بسته است؛ ابتدا با ثبت دلیل بازگشایی کنید`);
      commitData((current: R) => {
        const next = {
          ...current,
          [collection]: (current[collection] || []).some((item: R) => String(item.id) === String(row.id))
            ? (current[collection] || []).map((item: R) => String(item.id) === String(row.id) ? { ...item, ...row, id: item.id } : item)
            : [...(current[collection] || []), row],
        };
        if (collection === "supplierBills" && previous && previous.supplier !== row.supplier)
          next.supplierPayments = (current.supplierPayments || []).map((payment: R) =>
            String(payment.billId) === String(row.id) ? { ...payment, supplier: row.supplier } : payment,
          );
        return next;
      }, { summary: `${previous ? "اصلاح" : "ثبت"} ${row.name || row.supplier || row.counterparty || row.note || "رکورد مالی"}` });
    },
    deleteFinancialRecord = (collection: string, row: R) => {
      if (collection === "paymentAccounts") {
        const accountId = String(row.id),
          hasReferences = [
            ...(data.accountTransactions || []).map((item: R) => item.accountId || item.paymentAccountId),
            ...(data.receipts || []).map((item: R) => item.paymentAccountId || item.accountId),
            ...(data.checks || []).map((item: R) => item.paymentAccountId || item.accountId),
            ...(data.supplierPayments || []).map((item: R) => item.accountId || item.paymentAccountId),
            ...(data.investorPayments || []).map((item: R) => item.accountId || item.paymentAccountId),
            ...(data.accountTransfers || []).flatMap((item: R) => [item.fromAccountId, item.toAccountId]),
          ].some((reference) => String(reference || "") === accountId);
        if (hasReferences)
          throw new Error("این حساب سابقه گردش، دریافت یا پرداخت دارد و حذف آن باعث قطع مسیر حسابرسی می‌شود؛ در صورت نیاز نمایش آن را غیرفعال کنید");
      }
      if (collection === "investors" && (data.investorPayments || []).some((item: R) => String(item.investorId) === String(row.id)))
        throw new Error("این سرمایه‌گذار سابقه پرداخت دارد؛ ابتدا پرداخت‌ها را اصلاح یا حذف کنید");
      if (collection === "supplierBills" && (data.supplierPayments || []).some((item: R) => String(item.billId) === String(row.id)))
        throw new Error("این صورتحساب پرداخت متصل دارد؛ ابتدا پرداخت‌ها را اصلاح یا حذف کنید");
      const lock = closedPeriodForDate(recordBusinessDate(row));
      if (lock) throw new Error(`این رکورد در ماه بسته ${lock.periodKey} است`);
      const rows = collection === "paymentAccounts" ? getPaymentAccounts(data.settings) : (data[collection] || []),
        originalIndex = rows.findIndex((item: R) => String(item.id) === String(row.id)),
        snapshot = structuredClone(row),
        trashId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-trash`,
        trashRow = {
          id: trashId,
          collection,
          entityId: String(row.id),
          entityLabel: row.name || row.supplier || row.counterparty || row.title || "رکورد مالی",
          originalIndex,
          snapshot,
          deletedAt: new Date().toISOString(),
          deletedBy: session?.user?.email || "سیستم",
        };
      commitData((current: R) => {
        if (collection === "paymentAccounts") {
          const accounts = getPaymentAccounts(current.settings).filter((item: R) => String(item.id) !== String(row.id));
          return { ...current, settings: withPaymentAccounts(current.settings, accounts), trash: [...(current.trash || []), trashRow] };
        }
        return {
          ...current,
          [collection]: (current[collection] || []).filter((item: R) => String(item.id) !== String(row.id)),
          trash: [...(current.trash || []), trashRow],
        };
      }, { summary: `${trashRow.entityLabel} حذف و به سطل بازیابی منتقل شد` });
      offerUndo(`${trashRow.entityLabel} حذف شد`, () => {
        const lockNow = getPeriodLock(latestDataRef.current, recordBusinessDate(snapshot));
        if (lockNow.locked) {
          setMsg(`بازیابی متوقف شد؛ ماه ${lockNow.periodKey} بسته است. ابتدا ماه را با ثبت دلیل باز کنید.`);
          return;
        }
        commitData((current: R) => {
          if (getPeriodLock(current, recordBusinessDate(snapshot)).locked) return current;
          if (collection === "paymentAccounts") {
            const accounts = getPaymentAccounts(current.settings);
            if (!accounts.some((item: R) => String(item.id) === String(snapshot.id)))
              accounts.splice(Math.max(0, Math.min(originalIndex, accounts.length)), 0, snapshot);
            return { ...current, settings: withPaymentAccounts(current.settings, accounts), trash: (current.trash || []).filter((item: R) => item.id !== trashId) };
          }
          const restored = [...(current[collection] || [])];
          if (!restored.some((item: R) => String(item.id) === String(snapshot.id)))
            restored.splice(Math.max(0, Math.min(originalIndex, restored.length)), 0, snapshot);
          return { ...current, [collection]: restored, trash: (current.trash || []).filter((item: R) => item.id !== trashId) };
        }, { actionOverride: "restore", summary: `${trashRow.entityLabel} بازیابی شد` });
      });
    },
    updatePaymentAccountControl = (account: R) => {
      if (!String(account.title || account.bank || "").trim()) throw new Error("نام حساب یا بانک الزامی است");
      if (!isIsoDate(account.openingDate)) throw new Error("تاریخ مانده افتتاحیه معتبر نیست");
      if (!Number.isFinite(Number(account.openingBalanceToman))) throw new Error("مانده افتتاحیه معتبر نیست");
      const lock = closedPeriodForDate(account.openingDate);
      if (lock) throw new Error(`تاریخ مانده در ماه بسته ${lock.periodKey} است`);
      commitData((current: R) => {
        const accounts = getPaymentAccounts(current.settings),
          index = accounts.findIndex((row: R) => String(row.id) === String(account.id));
        if (index >= 0) accounts[index] = { ...accounts[index], ...account };
        else accounts.push(account);
        return { ...current, settings: withPaymentAccounts(current.settings, accounts) };
      }, { summary: `مانده و اطلاعات حساب «${account.title || account.bank}» اصلاح شد` });
    },
    updateWorkingCapitalControl = (reserve: R) => {
      const keys = ["fixedAmountToman", "greenBeanBudgetToman", "workshopBudgetToman", "safetyBufferToman"];
      if (keys.some((key) => !Number.isFinite(Number(reserve[key])) || Number(reserve[key]) < 0))
        throw new Error("همه اجزای ذخیره باید عدد صفر یا مثبت باشند");
      commitData((current: R) => ({
        ...current,
        settings: { ...current.settings, workingCapitalReserve: { ...reserve } },
      }), { summary: "سیاست ذخیره سرمایه در گردش اصلاح شد" });
    },
    closeAccountingPeriod = (periodKey: string, note: string) => {
      const readiness = preparePeriodClose(data, { periodKey });
      if (readiness.bounds.to >= localIsoDate())
        throw new Error("ماه هنوز در تهران به پایان نرسیده است؛ بستن دوره از روز بعد ممکن می‌شود");
      if (!readiness.ready)
        throw new Error(`ماه بسته نشد: ${readiness.blockers.map((row: R) => row.message).join("؛ ")}`);
      const closedAt = new Date().toISOString();
      const event = createPeriodCloseEvent(data, {
          periodKey,
          closedAt,
          closedBy: session?.user?.email || "سیستم",
          note,
          snapshot: {
            ...readiness.snapshot,
            createdAt: closedAt,
            warnings: readiness.warnings,
          },
        });
      commitData((current: R) => ({ ...current, periodClosures: [...(current.periodClosures || []), event] }), {
        summary: `ماه ${periodKey} بسته و اعداد آن قفل شد`,
      });
      setMsg(`ماه ${periodKey} با موفقیت بسته شد`);
    },
    reopenAccountingPeriod = (periodKey: string, reason: string) => {
      const event = createPeriodReopenEvent(data, {
        periodKey,
        reopenedAt: new Date().toISOString(),
        reopenedBy: session?.user?.email || "سیستم",
        reason,
      });
      commitData((current: R) => ({ ...current, periodClosures: [...(current.periodClosures || []), event] }), {
        summary: `ماه ${periodKey} با دلیل «${reason}» بازگشایی شد`,
      });
      setMsg(`ماه ${periodKey} بازگشایی شد`);
    },
    inp = (n: string, l: string, type = "text") =>
      type === "date" ? (
        <JalaliDateInput
          label={l}
          value={form[n] ?? ""}
          onChange={(v) => setForm({ ...form, [n]: v })}
        />
      ) : type === "money-thousand" || type === "money-million" ? (
        <MoneyInput
          label={l}
          value={
            form[n] == null
              ? null
              : type === "money-million"
                ? Number(form[n]) * 1_000_000
                : Number(form[n]) * 1000
          }
          onValueChange={(value) =>
            setForm({
              ...form,
              [n]: value == null
                ? null
                : type === "money-million"
                  ? value / 1_000_000
                  : value / 1000,
            })
          }
          unit="تومان"
          example={type === "money-thousand" ? "1.250.000" : "78.000.000"}
        />
      ) : (
        <label>
          {l}
          <input
            required
            type={type}
            min={type === "number" ? 0.001 : undefined}
            step={type === "number" ? "any" : undefined}
            value={form[n] ?? ""}
            onChange={(e) =>
              setForm({
                ...form,
                [n]: type === "number" ? +e.target.value : e.target.value,
              })
            }
          />
        </label>
      ),
    sel = (n: string, l: string, o: string[]) => (
      <label>
        {l}
        <select
          value={form[n] ?? o[0]}
          onChange={(e) => setForm({ ...form, [n]: e.target.value })}
        >
          {o.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
    ),
    productSelect = (field: string, mode: "name" | "id" = "name") => (
      <div className="product-field">
        <label>
          محصول
          <select
            required
            disabled={data.products.length === 0}
            value={form[field] ?? ""}
            onChange={(event) =>
              setForm((current: R) => ({ ...current, [field]: event.target.value }))
            }
          >
            <option value="" disabled>
              {data.products.length ? "انتخاب محصول" : "هنوز محصولی تعریف نشده"}
            </option>
            {data.products.map((product: R) => (
              <option
                key={product.id ?? product.name}
                value={mode === "id" ? String(product.id) : product.name}
              >
                {product.name}
              </option>
            ))}
          </select>
        </label>
        {data.products.length === 0 && (
          <button
            type="button"
            className="product-create-shortcut"
            onClick={() => {
              resetForm();
              setPage("محصولات و فرمول‌ها");
            }}
          >
            ابتدا محصول را تعریف کنید
          </button>
        )}
      </div>
    );
  if (!authReady)
    return <div className="cloud-loading">در حال بررسی ورود امن…</div>;
  if (!session) return <LoginGate />;
  if (!cloudReady)
    return (
      <div className="cloud-loading">
        <b>{cloudStatus}</b>
        <button type="button" onClick={() => void supabase.auth.signOut()}>
          خروج از حساب
        </button>
      </div>
    );
  return (
    <main className={`app${mobileMenuOpen ? " menu-open" : ""}`} dir="rtl">
      <aside id="app-navigation">
        <div className="brand">
          <img src="./bahar-coffee-logo.png" alt="" />
          <div>
            <b>قهوه بحار</b>
            <small>BAHAR COFFEE</small>
          </div>
        </div>
        <nav>
          {nav.map((n, i) => (
            <button
              type="button"
              className={page === n ? "on" : ""}
              onClick={() => {
                resetForm();
                setPage(n);
                setMobileMenuOpen(false);
              }}
              key={n}
            >
              <i>{i === 0 ? "⌂" : "◇"}</i>
              {n}
            </button>
          ))}
        </nav>
        <div className="local cloud-account">
          <b>● {cloudStatus}</b>
          <small dir="ltr">{session.user.email}</small>
          <button type="button" onClick={() => void supabase.auth.signOut()}>
            خروج
          </button>
        </div>
      </aside>
      <button
        type="button"
        className="menu-backdrop"
        aria-label="بستن منو"
        onClick={() => setMobileMenuOpen(false)}
      />
      <section className="main">
        <header>
          <button
            type="button"
            className="hamb"
            aria-label={mobileMenuOpen ? "بستن منو" : "باز کردن منو"}
            aria-controls="app-navigation"
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((open) => !open)}
          >
            ☰
          </button>
          <h1>{page}</h1>
          <button
            className="quick"
            onClick={() => {
              resetForm();
              setPage("فروش و فاکتورها");
            }}
          >
            ＋ فروش جدید
          </button>
        </header>
        {msg && (
          <div className="notice" onClick={() => setMsg("")}>
            {msg} ×
          </div>
        )}
        {undoAction && (
          <div className="undo-toast" role="status" aria-live="polite">
            <span>{undoAction.label}</span>
            <button type="button" onClick={runUndo}>برگرداندن</button>
            <button
              type="button"
              className="undo-dismiss"
              aria-label="بستن پیام بازگردانی"
              onClick={() => setUndoAction(null)}
            >×</button>
          </div>
        )}
        {Page()}
        {selectedInvoice && (
          <InvoiceModal
            invoice={selectedInvoice}
            settings={data.settings}
            products={data.products}
            paidAmount={selectedInvoiceLedger?.paid || 0}
            remainingAmount={selectedInvoiceLedger?.open ?? rowTotalMillion(selectedInvoice)}
            previousBalance={selectedInvoiceOtherBalance}
            totalPayable={selectedInvoiceCustomerLedger?.debt ?? selectedInvoiceLedger?.open ?? rowTotalMillion(selectedInvoice)}
            paymentAllocations={(selectedInvoiceLedger?.allocations || []).map((allocation: R) => ({
              ...allocation,
              paymentAccountLabel:
                getPaymentDestinations(data.settings).find(
                  (destination: R) => String(destination.id) === String(allocation.paymentAccountId),
                )?.label || "تعیین‌نشده / سوابق قدیمی",
            }))}
            onClose={() => setSelectedInvoice(null)}
          />
        )}
      </section>
    </main>
  );
  function Page() {
    if (page === "لاگ سیستم")
      return <SystemLog events={data.auditLog || []} trash={data.trash || []} onRestore={restoreTrashRecord} />;
    if (page === "داشبورد") {
      const saleLineRows = data.sales.flatMap((sale: R) =>
          getSaleItems(sale).map((item: R) => ({ ...item, customer: sale.customer, date: sale.date })),
        ),
        totalSold = saleLineRows.reduce((s: number, item: R) => s + item.kg, 0),
        productRows = Object.values(
          saleLineRows.reduce((o: R, item: R) => {
            o[item.product] ??= { name: item.product, kg: 0, revenue: 0 };
            o[item.product].kg += +item.kg || 0;
            o[item.product].revenue += +(item.netProductTotal ?? item.productTotal) || 0;
            return o;
          }, {}),
        ).sort((a: any, b: any) => b.kg - a.kg),
        beanRows = Object.values(
          saleLineRows.reduce((o: R, item: R) => {
            const p = data.products.find((x: R) => x.name === item.product);
            p?.formula.forEach((q: R) => {
              o[q.bean] ??= { name: q.bean, kg: 0 };
              o[q.bean].kg += (item.kg * q.pct) / 100;
            });
            return o;
          }, {}),
         ).sort((a: any, b: any) => b.kg - a.kg),
        productStockRows = data.products.map((product: R) => ({
          product,
          stock: reconstructProductStock(data, product),
        })),
        stockAlertRows = productStockRows.filter(
          ({ stock }: R) => stock.needsRestock,
        ),
        pricedProductRows = productStockRows
          .filter(({ product }: R) => Number(product.price) > 0)
          .map(({ product, stock }: R) => ({
            product,
            stock,
            comparison: getProductPriceComparison(
              data.priceHistory,
              product,
              Number(product.price),
              localIsoDate(),
            ),
          })),
         openChecks = data.checks.filter((x: R) => x.status === "نزد ما").length,
        today = localIsoDate(),
        reminderEndDate = new Date();
      reminderEndDate.setDate(
        reminderEndDate.getDate() + Number(data.settings.reminder || 7),
      );
      const reminderEnd = localIsoDate(reminderEndDate),
        overdueChecks = data.checks.filter(
          (x: R) => x.status === "نزد ما" && x.due && x.due < today,
        ).length,
        dueSoonChecks = data.checks.filter(
          (x: R) =>
            x.status === "نزد ما" &&
            x.due &&
            x.due >= today &&
            x.due <= reminderEnd,
        ).length;
      return (
        <>
          <div className="demo">
            فضای کاری مشترک — اطلاعات بین دو حساب مجاز همگام می‌شود.
          </div>
           <div className="stats">
             <S t="سبز" v={C.green} />
             <S t="مطالبات" v={C.receivables} money />
             <S
               t="سود قابل تقسیم ماه"
               v={monthlyPartnerBalances.cogsComplete ? monthlyPartnerBalances.ownersPool : "قابل محاسبه نیست"}
               money={monthlyPartnerBalances.cogsComplete}
             />
             <S t="فروخته‌شده" v={totalSold} />
           </div>
          <div className="dashboard-finance-strip">
            <KpiCard label="بهای دان مصرف‌شده با افت ۱۲٪" value={monthlyPartnerBalances.cogsComplete ? moneyThousandLabel(monthlyPartnerBalances.cogs) : "ناقص"} tone={monthlyPartnerBalances.cogsComplete ? "" : "danger"} />
            <KpiCard label="سود پس از بهای دان و هزینه‌ها" value={monthlyPartnerBalances.cogsComplete ? moneyThousandLabel(monthlyPartnerBalances.businessProfit) : "قابل محاسبه نیست"} tone={monthlyPartnerBalances.businessProfit < 0 ? "danger" : ""} />
            <KpiCard label="تعهد سرمایه‌گذارِ دریافت‌شده" value={moneyThousandLabel(monthlyPartnerBalances.investorObligation)} />
            <KpiCard label="مانده واقعی ماه کاوه" value={monthlyPartnerBalances.cogsComplete ? moneyThousandLabel(monthlyPartnerBalances.kavehBalance) : "قابل محاسبه نیست"} tone={monthlyPartnerBalances.kavehBalance < 0 ? "danger" : "success"} />
            <KpiCard label="مانده واقعی ماه توحید" value={monthlyPartnerBalances.cogsComplete ? moneyThousandLabel(monthlyPartnerBalances.tohidBalance) : "قابل محاسبه نیست"} tone={monthlyPartnerBalances.tohidBalance < 0 ? "danger" : "success"} />
            <KpiCard label="خرج نقدی ماه (با خرید دان)" value={moneyThousandLabel(expenseSummary.month.totalCashOutflow)} />
            <KpiCard label="مطالبات بدون پوشش چک" value={moneyThousandLabel(customerLedger.totals.uncoveredReceivables)} tone="warning" />
          </div>
          {!monthlyPartnerBalances.cogsComplete && (
            <div className="debt-reminder" role="alert">
              <b>سود قابل اعتماد نیست</b>
              <span>قیمت خرید واقعی بعضی دان‌های مصرف‌شده ناقص است{monthlyPartnerBalances.cogsMissingBeans.length ? `: ${monthlyPartnerBalances.cogsMissingBeans.join("، ")}` : ""}. تا تکمیل خریدها، مانده کاوه و توحید نمایش داده نمی‌شود.</span>
            </div>
          )}
          <button
            type="button"
            className={`partner-reminder ${investorSettlement.remaining > 0 ? "pending" : "paid"}`}
            onClick={() => { resetForm(); setPage("سرمایه‌گذاران"); }}
          >
            <span>وضعیت {investorSettlement.investorName} برای {investorSettlement.periodLabel}</span>
            <b>{investorSettlement.amountDue <= 0 ? "سرمایه‌ای دریافت نشده؛ تعهد صفر است" : investorSettlement.remaining > 0 ? `${moneyThousandLabel(investorSettlement.remaining)} پرداخت‌نشده` : "پرداخت کامل شده"}</b>
          </button>
          <div className="dashboard-actions" aria-label="دسترسی سریع">
            <button type="button" onClick={() => { resetForm(); setPage("مطالبات و بدهکاران"); }}>پیگیری بدهکاران</button>
            <button type="button" onClick={() => { resetForm(); setPage("خریدها و هزینه‌های کارگاه"); }}>ثبت خرید یا هزینه کارگاه</button>
            <button type="button" onClick={() => { resetForm(); setPage("برداشت شرکا"); }}>برداشت کاوه / توحید</button>
            <button type="button" onClick={() => { resetForm(); setPage("خرید دان سبز"); }}>ثبت خرید دان سبز</button>
          </div>
          {stockAlertRows.length > 0 && (
            <div className="inventory-restock-alert">
              <div>
                <b>نیاز به تولید مجدد</b>
                <p>
                  {stockAlertRows.map(({ product, stock }: R) => (
                    <span key={product.id ?? product.name}>
                      {product.name}: {stock.rawCurrentKg < 0 ? "خطای موجودی" : stock.status === "out" ? "تمام‌شده" : `${f(stock.remainingPercent)}٪ باقی‌مانده`}
                    </span>
                  ))}
                </p>
                <small>اگر دان کافی ندارید، ابتدا خرید دان سبز را ثبت کنید.</small>
              </div>
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setPage("میکس و تولید");
                }}
              >
                ثبت تولید
              </button>
            </div>
          )}
          {pricedProductRows.length > 0 && (
            <Card title="لیست قیمت و پایش موجودی">
              <div className="price-center-toolbar">
                <p>فقط محصولات دارای قیمت نمایش داده می‌شوند؛ درصد موجودی نسبت به هدف تنظیم‌شده یا موجودی پس از آخرین تولید است.</p>
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setPage("قیمت‌ها و تأمین‌کنندگان");
                  }}
                >
                  مدیریت قیمت‌ها
                </button>
              </div>
              <div className="price-grid">
                {pricedProductRows.map(({ product, stock, comparison }: R) => (
                  <PriceCard
                    key={product.id ?? product.name}
                    product={product}
                    stock={stock}
                    comparison={comparison}
                  />
                ))}
              </div>
            </Card>
          )}
           <div className="grid2">
            <Card title="فروش بر اساس محصول">
              {productRows.map((x: any) => (
                <div className="progress-row" key={x.name}>
                  <span>{x.name}</span>
                  <b>
                    {f(x.kg)} kg · {moneyThousandLabel(x.revenue)} ·{" "}
                    {f(totalSold ? (x.kg / totalSold) * 100 : 0)}٪
                  </b>
                  <i
                    style={{
                      width: `${totalSold ? (x.kg / totalSold) * 100 : 0}%`,
                    }}
                  />
                </div>
              ))}
            </Card>
            <Card title="مصرف دانه در فروش">
              {beanRows.map((x: any) => (
                <div className="progress-row" key={x.name}>
                  <span>{x.name}</span>
                  <b>
                    {f(x.kg)} kg · {f(totalSold ? (x.kg / totalSold) * 100 : 0)}
                    ٪
                  </b>
                  <i
                    style={{
                      width: `${totalSold ? (x.kg / totalSold) * 100 : 0}%`,
                    }}
                  />
                </div>
              ))}
            </Card>
          </div>
          <div className="guardrail">
            {openChecks} چک نزد ما ({moneyThousandLabel(C.pendingChecks)}) · {dueSoonChecks}{" "}
            نزدیک سررسید · {overdueChecks} معوق · مطالبات {moneyThousandLabel(C.receivables)}
          </div>
        </>
      );
    }
    if (page === "تحلیل فروش") return <Analytics data={data} />;
    if (page === "خرید دان سبز")
      return (
        <Crud
          title="ثبت خرید"
          note={thousandTomanHint}
          editing={editing?.collection === "purchases"}
          cancel={resetForm}
          fields={
            <>
              {inp("date", "تاریخ", "date")}
              {sel("bean", "دانه", beans)}
              {inp("supplier", "تأمین‌کننده")}
              {inp("kg", "وزن", "number")}
              {inp("unitPriceThousand", "قیمت هر کیلو", "money-thousand")}
              <label>وضعیت تسویه
                <select value={form.paymentStatus || "paid"} onChange={(event) => setForm({ ...form, paymentStatus: event.target.value })}>
                  <option value="paid">پرداخت کامل</option>
                  <option value="unpaid">بدهی کامل</option>
                  <option value="partial">پرداخت بخشی</option>
                </select>
              </label>
              {(form.paymentStatus === "unpaid" || form.paymentStatus === "partial") && inp("dueDate", "سررسید پرداخت", "date")}
              {form.paymentStatus === "partial" && inp("paidAmount", "مبلغ پرداخت‌شده", "money-million")}
              {inp("invoiceNumber", "شماره فاکتور تأمین‌کننده")}
              <label>
                مبلغ کل (تومان)
                <input
                  readOnly
                  value={
                    form.kg && form.unitPriceThousand
                      ? `${fThousandToman(+form.kg * +form.unitPriceThousand * 1000)} تومان`
                      : "—"
                  }
                />
              </label>
            </>
          }
          save={() => {
            const bean = form.bean || beans[0],
              kg = +form.kg,
              supplier = String(form.supplier || "").trim(),
              paymentStatus = form.paymentStatus || "paid",
              purchaseTotal = (kg * +form.unitPriceThousand) / 1000,
              paidAmount = paymentStatus === "paid"
                ? purchaseTotal
                : paymentStatus === "partial" ? Number(form.paidAmount || 0) : 0,
              oldPurchase = editing?.collection === "purchases"
                ? data.purchases.find((row: R) => String(row.id) === editing.id)
                : null;
            if (
              !isIsoDate(form.date) ||
              !(kg > 0) ||
              !(+form.unitPriceThousand > 0) ||
              !supplier ||
              paidAmount < 0 || paidAmount > purchaseTotal ||
              ((paymentStatus === "unpaid" || paymentStatus === "partial") && !isIsoDate(form.dueDate))
            )
              return setMsg("تاریخ، تأمین‌کننده، وزن، مبلغ مثبت و در خرید اعتباری سررسید معتبر الزامی است");
            if (isLikelyTomanEnteredAsThousand(form.unitPriceThousand))
              return setMsg(thousandTomanHint);
            for (const affectedBean of new Set([oldPurchase?.bean, bean].filter(Boolean))) {
              const availableAfterEdit = data.purchases
                  .filter((row: R) => String(row.id) !== String(oldPurchase?.id))
                  .filter((row: R) => row.bean === affectedBean)
                  .reduce((sum: number, row: R) => sum + (+row.kg || 0), 0) +
                (bean === affectedBean ? kg : 0),
                alreadyRoasted = data.roasts
                  .filter((row: R) => row.bean === affectedBean)
                  .reduce((sum: number, row: R) => sum + (+row.input || 0), 0);
              if (availableAfterEdit + 1e-9 < alreadyRoasted)
                return setMsg(`خرید قابل اصلاح نیست؛ از ${affectedBean} قبلاً ${f(alreadyRoasted)} کیلو وارد رُست شده است.`);
            }
            add("purchases", {
              date: form.date,
              bean,
              supplier,
              kg,
              unitPriceToman: Math.round(+form.unitPriceThousand * 1000),
              totalToman: Math.round(kg * +form.unitPriceThousand * 1000),
              total: purchaseTotal,
              paymentStatus,
              payableTracked: true,
              dueDate: paymentStatus === "paid" ? "" : form.dueDate,
              paidAmount,
              paidAmountToman: Math.round(paidAmount * 1_000_000),
              invoiceNumber: String(form.invoiceNumber || "").trim(),
            });
          }}
          heads={[
            "تاریخ",
            "دانه",
            "تأمین‌کننده",
            "وزن",
            "قیمت/kg (تومان)",
            "مبلغ کل (تومان)",
            "تسویه",
            "عملیات",
          ]}
          rows={data.purchases.map((x: R) => [
            toFaDate(x.date),
            x.bean,
            x.supplier || "—",
            x.kg,
            fThousandToman(
              x.unitPriceToman || Math.round((x.total * 1e6) / x.kg),
            ),
            fMoneyThousand(x.totalToman ? x.totalToman / 1e6 : x.total),
            x.paymentStatus === "paid"
              ? "پرداخت کامل"
              : x.paymentStatus === "partial"
                ? `باقی‌مانده تا ${x.dueDate ? toFaDate(x.dueDate) : "—"}`
                : x.paymentStatus === "unpaid"
                  ? `بدهی تا ${x.dueDate ? toFaDate(x.dueDate) : "—"}`
                  : "نیازمند تعیین وضعیت",
            rowActions(
              "purchases",
              x,
              {
                ...x,
                unitPriceThousand: Math.round(
                  Number(x.unitPriceToman || (x.total * 1e6) / x.kg) / 1000,
                ),
              },
              "این خرید حذف شود؟ موجودی، بهای تمام‌شده و گزارش‌ها تغییر می‌کند.",
            ),
          ])}
        />
      );
    if (page === "تولید و رُست")
      return (
        <Crud
          title="رُست با افت ثابت ۱۲٪"
          editing={editing?.collection === "roasts"}
          cancel={resetForm}
          fields={
            <>
              {inp("date", "تاریخ", "date")}
              {sel("bean", "دانه", beans)}
              {inp("input", "ورودی کیلو", "number")}
              <label>
                خروجی
                <input
                  disabled
                  value={form.input ? f(form.input * 0.88) : "—"}
                />
              </label>
            </>
          }
          save={() => {
            const oldRoast = editing?.collection === "roasts"
                ? data.roasts.find((row: R) => String(row.id) === editing.id)
                : null,
              bean = form.bean || beans[0],
              input = +form.input,
              green =
                (C.purchased[bean] || 0) -
                data.roasts
                  .filter(
                    (x: R) =>
                      x.bean === bean &&
                      !(
                        editing?.collection === "roasts" &&
                        String(x.id) === editing.id
                      ),
                  )
                  .reduce((s: number, x: R) => s + x.input, 0);
            for (const affectedBean of new Set([oldRoast?.bean, bean].filter(Boolean))) {
              const roastedAfterEdit = (C.roasted[affectedBean] || 0) -
                (oldRoast?.bean === affectedBean ? (+oldRoast.input || 0) * 0.88 : 0) +
                (bean === affectedBean ? input * 0.88 : 0);
              if (roastedAfterEdit < -1e-9)
                return setMsg(`رُست قابل اصلاح نیست؛ خروجی ${affectedBean} قبلاً در تولید محصول مصرف شده است.`);
            }
            if (
              !isIsoDate(form.date) ||
              !(input > 0) ||
              input > green
            )
              return setMsg(
                "تاریخ شمسی معتبر، مقدار مثبت و موجودی سبز کافی لازم است",
              );
            add("roasts", { date: form.date, bean, input });
          }}
          heads={["تاریخ", "دانه", "ورودی", "خروجی", "عملیات"]}
          rows={data.roasts.map((x: R) => [
            toFaDate(x.date),
            x.bean,
            x.input,
            f(x.input * 0.88),
            rowActions("roasts", x, x, "این رُست حذف شود؟ موجودی تولیدشده تغییر می‌کند."),
          ])}
        />
      );
    if (page === "میکس و تولید") return Mix();
    if (page === "انبار") return Inventory();
    if (page === "محصولات و فرمول‌ها") return Products();
    if (page === "قیمت‌ها و تأمین‌کنندگان") return PricesAndSuppliers();
    if (page === "مشتریان")
      return (
        <Crud
          title="مشتری و چند آدرس"
          editing={editing?.collection === "customers"}
          cancel={resetForm}
          fields={
            <>
              {inp("name", "نام")}
              {inp("phone", "تلفن")}
              {inp("company", "نام مجموعه / فروشگاه")}
              {inp("email", "ایمیل")}
              {inp("nationalId", "کد ملی / شناسه")}
              {inp("addresses", "آدرس‌ها با ؛")}
              <label className="full-field">یادداشت مشتری<textarea value={form.notes || ""} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="سلیقه، شرایط پرداخت، زمان مناسب تماس یا هر نکته مهم" /></label>
            </>
          }
          save={() => {
            const name = String(form.name || "").trim(),
              phone = String(form.phone || "").trim();
            if (!name || !phone) return setMsg("نام و تلفن مشتری الزامی است");
            if (
              data.customers.some(
                (x: R) =>
                  !(
                    editing?.collection === "customers" &&
                    String(x.id) === editing.id
                  ) &&
                  (normalizeCustomerName(x.name) === normalizeCustomerName(name) ||
                    String(x.phone).trim() === phone),
              )
            )
              return setMsg("نام یا شماره تلفن مشتری تکراری است");
            add("customers", {
              name,
              phone,
              company: String(form.company || "").trim(),
              email: String(form.email || "").trim(),
              nationalId: String(form.nationalId || "").trim(),
              notes: String(form.notes || "").trim(),
              addresses: String(form.addresses || "")
                .split("؛")
                .filter(Boolean),
            });
          }}
          heads={["نام", "مجموعه", "تلفن", "آدرس", "عملیات"]}
          rows={data.customers.map((x: R) => [
            x.name,
            x.company || "—",
            x.phone,
            x.addresses.join(" | "),
            <div className="row-actions" key={`${x.id}-actions`}>
              <button type="button" className="link" onClick={() => { setSelectedCustomerId(String(x.id)); setPage("پرونده مشتری"); }}>پرونده</button>
              <button
                type="button"
                className="link"
                onClick={() =>
                  startEdit("customers", x, {
                    ...x,
                    addresses: (x.addresses || []).join("؛"),
                  })
                }
              >
                ویرایش
              </button>
              <button
                type="button"
                className="link danger"
                onClick={() => {
                  const hasHistory = [...data.sales, ...data.receipts, ...data.checks].some(
                    (row: R) => row.customerId != null
                      ? String(row.customerId) === String(x.id)
                      : normalizeCustomerName(row.customer) === normalizeCustomerName(x.name),
                  );
                  if (hasHistory)
                    return setMsg("این مشتری سابقه مالی دارد و برای حفظ حساب‌ها قابل حذف نیست؛ اطلاعاتش را ویرایش کنید.");
                  removeRecord("customers", x, "این مشتری حذف شود؟");
                }}
              >
                حذف
              </button>
            </div>,
          ])}
        />
      );
    if (page === "پرونده مشتری") {
      const customer = data.customers.find((row: R) => String(row.id) === String(selectedCustomerId));
      if (!customer)
        return <Card title="پرونده مشتری"><p>مشتری پیدا نشد.</p><button type="button" onClick={() => setPage("مشتریان")}>بازگشت</button></Card>;
      const ledger = customerLedger.customers.find((row: R) =>
          row.customerId != null && String(row.customerId) === String(customer.id),
        ) || {
          debt: 0, credit: 0, pendingChecks: 0, uncoveredDebt: 0, overdueDebt: 0, invoices: [],
        },
        customerInvoiceIds = new Set(
          (ledger.invoices || []).map((invoice: R) => String(invoice.saleId)),
        ),
        sales = data.sales.filter((sale: R) => customerInvoiceIds.has(String(sale.id))),
        lines = sales.flatMap((sale: R) => getSaleItems(sale).map((item: R) => ({ ...item, date: sale.date, saleId: sale.id }))),
        ledgerBySale = new Map((ledger.invoices || []).map((invoice: R) => [String(invoice.saleId), invoice])),
        currentFa = toFaDate(localIsoDate()), currentMonth = currentFa.slice(0, 7), currentYear = currentFa.slice(0, 4),
        monthSales = sales.filter((sale: R) => toFaDate(sale.date).slice(0, 7) === currentMonth),
        yearSales = sales.filter((sale: R) => toFaDate(sale.date).slice(0, 4) === currentYear),
        sumSales = (rows: R[]) => rows.reduce((sum: number, sale: R) => sum + rowTotalMillion(sale), 0),
        totalWeight = lines.reduce((sum: number, item: R) => sum + Number(item.kg || 0), 0),
        paidInvoices = (ledger.invoices || []).filter((invoice: R) => invoice.status === "paid" && invoice.paidAt),
        averagePaymentDays = paidInvoices.length
          ? paidInvoices.reduce((sum: number, invoice: R) => sum + Math.max(Math.round((new Date(`${invoice.paidAt}T00:00:00Z`).getTime() - new Date(`${invoice.date}T00:00:00Z`).getTime()) / 86_400_000), 0), 0) / paidInvoices.length
          : null,
        paymentRows = [
          ...customerLedger.clearedEvents
            .filter((event: R) => event.customerKey === ledger.key)
            .map((event: R) => ({
              ...event,
              displayDate: event.date,
              displayMethod: event.source === "check" ? "چک" : event.method || "دریافت",
              displayStatus: "وصول‌شده",
            })),
          ...customerLedger.pendingEvents
            .filter((event: R) => event.customerKey === ledger.key)
            .map((event: R) => ({
              ...event,
              displayDate: event.date,
              displayMethod: "چک",
              displayStatus: "در انتظار وصول",
            })),
        ].sort((a: R, b: R) => String(b.displayDate || "").localeCompare(String(a.displayDate || ""))),
        paymentMethods = Object.values(paymentRows.reduce((map: R, row: R) => {
          const key = row.displayMethod || "نامشخص";
          map[key] ??= { method: key, amount: 0, count: 0 };
          map[key].amount += rowAmountMillion(row); map[key].count += 1;
          return map;
        }, {})),
        productSummary = Object.values(lines.reduce((map: R, item: R) => {
          map[item.product] ??= { product: item.product, kg: 0, amount: 0 };
          map[item.product].kg += Number(item.kg || 0); map[item.product].amount += Number(item.netProductTotal ?? item.productTotal ?? 0);
          return map;
        }, {})).sort((a: any, b: any) => b.amount - a.amount),
        lastSale = [...sales].sort((a: R, b: R) => String(b.date || "").localeCompare(String(a.date || "")))[0],
        largestSale = [...sales].sort((a: R, b: R) => rowTotalMillion(b) - rowTotalMillion(a))[0];
      return (
        <>
          <div className="customer-profile-head">
            <div><button type="button" className="link" onClick={() => setPage("مشتریان")}>← بازگشت به مشتریان</button><span className="section-kicker">پرونده ۳۶۰ درجه مشتری</span><h2>{customer.name}</h2><p>{customer.company || "مشتری حقیقی"} · <span dir="ltr">{customer.phone}</span></p></div>
            <div className="dashboard-actions"><button type="button" onClick={() => { resetForm(); setForm({ ...freshForm(), customer: customer.name, customerId: customer.id }); setPage("فروش و فاکتورها"); }}>فاکتور جدید</button><button type="button" onClick={() => { resetForm(); setForm({ ...freshForm(), customer: customer.name, customerId: customer.id }); setPage("دریافت‌ها"); }}>ثبت دریافت</button></div>
          </div>
          <div className="customer-kpis">
            <KpiCard label="بدهی فعلی" value={moneyThousandLabel(ledger.debt)} tone={ledger.debt > 0 ? "danger" : "success"} />
            <KpiCard label="مانده بدون پوشش چک" value={moneyThousandLabel(ledger.uncoveredDebt)} tone={ledger.uncoveredDebt > 0 ? "warning" : ""} />
            <KpiCard label="چک نزد ما" value={moneyThousandLabel(ledger.pendingChecks)} />
            <KpiCard label="اعتبار مشتری" value={moneyThousandLabel(ledger.credit)} tone="success" />
            <KpiCard label="خرید ماه جاری" value={moneyThousandLabel(sumSales(monthSales))} />
            <KpiCard label="خرید سال جاری" value={moneyThousandLabel(sumSales(yearSales))} />
            <KpiCard label="میانگین وزن هر خرید" value={`${fm(sales.length ? totalWeight / sales.length : 0)} کیلو`} />
            <KpiCard label="میانگین زمان پرداخت" value={averagePaymentDays == null ? "سابقه کافی نیست" : `${f(averagePaymentDays)} روز`} />
          </div>
          <div className="grid2 customer-profile-grid">
            <Card title="مشخصات و یادداشت‌ها"><dl className="customer-details"><div><dt>نام</dt><dd>{customer.name}</dd></div><div><dt>مجموعه</dt><dd>{customer.company || "—"}</dd></div><div><dt>تلفن</dt><dd dir="ltr">{customer.phone}</dd></div><div><dt>ایمیل</dt><dd dir="ltr">{customer.email || "—"}</dd></div><div><dt>کد ملی / شناسه</dt><dd>{customer.nationalId || "—"}</dd></div><div><dt>آدرس‌ها</dt><dd>{(customer.addresses || []).join(" | ") || "—"}</dd></div><div className="full"><dt>یادداشت</dt><dd>{customer.notes || "—"}</dd></div></dl></Card>
            <Card title="الگوی خرید و پرداخت"><div className="customer-insights"><p><span>کل خرید تاریخی</span><b>{moneyThousandLabel(sumSales(sales))}</b></p><p><span>تعداد فاکتور</span><b>{f(sales.length)}</b></p><p><span>میانگین مبلغ فاکتور</span><b>{moneyThousandLabel(sales.length ? sumSales(sales) / sales.length : 0)}</b></p><p><span>بزرگ‌ترین فاکتور</span><b>{largestSale ? moneyThousandLabel(rowTotalMillion(largestSale)) : "—"}</b></p><p><span>آخرین خرید</span><b>{lastSale ? toFaDate(lastSale.date) : "—"}</b></p><p><span>بدهی سررسیدگذشته</span><b>{moneyThousandLabel(ledger.overdueDebt)}</b></p></div><div className="payment-methods">{paymentMethods.length ? paymentMethods.map((row: any) => <span key={row.method}>{row.method}: {moneyThousandLabel(row.amount)} · {f(row.count)} بار</span>) : <span>هنوز روش پرداختی ثبت نشده است.</span>}</div></Card>
          </div>
          <div className="card table"><div className="table-heading"><h2>سوابق فاکتورها</h2><p>همه مبالغ به تومان</p></div><div className="scroll"><table><thead><tr><th>تاریخ</th><th>اقلام</th><th>وزن</th><th>مبلغ (تومان)</th><th>پرداخت‌شده</th><th>مانده</th><th>سررسید</th><th>فاکتور</th></tr></thead><tbody>{sales.length ? [...sales].sort((a: R, b: R) => String(b.date).localeCompare(String(a.date))).map((sale: R) => { const inv: R = ledgerBySale.get(String(sale.id)) || {}; return <tr key={sale.id}><td>{toFaDate(sale.date)}</td><td>{getSaleItems(sale).map((item: R) => item.product).join(" + ")}</td><td>{fm(getSaleItems(sale).reduce((sum: number, item: R) => sum + item.kg, 0))} kg</td><td>{fMoneyThousand(rowTotalMillion(sale))}</td><td>{fMoneyThousand(inv.paid || 0)}</td><td className={(inv.open || 0) > 0 ? "money-negative" : "money-positive"}>{fMoneyThousand(inv.open || 0)}</td><td>{sale.dueDate ? toFaDate(sale.dueDate) : "—"}</td><td><button type="button" className="link" onClick={() => invoice(sale)}>مشاهده</button></td></tr>; }) : <tr><td colSpan={8} className="empty-row">هنوز فاکتوری ثبت نشده است.</td></tr>}</tbody></table></div></div>
          <div className="grid2 customer-history-grid">
            <Card title="محصولات خریداری‌شده"><div className="rows">{productSummary.length ? productSummary.map((row: any) => <div key={row.product}><span>{row.product}</span><b>{fm(row.kg)} kg · {moneyThousandLabel(row.amount)}</b></div>) : <p className="hint">هنوز خریدی ثبت نشده است.</p>}</div></Card>
            <div className="card table"><div className="table-heading"><h2>سوابق پرداخت</h2><p>همه مبالغ به تومان</p></div><div className="scroll"><table><thead><tr><th>تاریخ</th><th>روش</th><th>وضعیت</th><th>مبلغ (تومان)</th></tr></thead><tbody>{paymentRows.length ? paymentRows.map((row: R, index: number) => <tr key={row.id ?? index}><td>{toFaDate(row.displayDate)}</td><td>{row.displayMethod}</td><td>{row.displayStatus}</td><td>{fMoneyThousand(rowAmountMillion(row))}</td></tr>) : <tr><td colSpan={4} className="empty-row">هنوز پرداختی ثبت نشده است.</td></tr>}</tbody></table></div></div>
          </div>
        </>
      );
    }
    if (page === "مطالبات و بدهکاران") {
      const activeCustomers = customerLedger.customers.filter(
          (customer: R) =>
            customer.debt > 0 || customer.credit > 0 || customer.pendingChecks > 0,
        ),
        debtorCount = activeCustomers.filter((customer: R) => customer.debt > 0).length;
      return (
        <>
          <div className="analytics-head debtors-head">
            <div>
              <h2>دفتر مطالبات مشتریان</h2>
              <p>پرداخت‌ها به ترتیب تاریخ فقط به فاکتورهای همان مشتری تخصیص می‌یابند؛ چک نزد ما هنوز پرداخت محسوب نمی‌شود.</p>
            </div>
            <button type="button" onClick={() => { resetForm(); setPage("دریافت‌ها"); }}>
              ثبت دریافت جدید
            </button>
          </div>
          <div className="debt-kpis">
            <KpiCard label="کل مطالبات" value={moneyThousandLabel(customerLedger.totals.receivables)} tone="danger" />
            <KpiCard label="مطالبات سررسیدگذشته" value={moneyThousandLabel(customerLedger.totals.overdueReceivables)} tone="warning" />
            <KpiCard label="چک‌های نزد ما" value={moneyThousandLabel(customerLedger.totals.pendingChecks)} />
            <KpiCard label="اعتبار مشتریان" value={moneyThousandLabel(customerLedger.totals.credit)} tone="success" />
            <KpiCard label="تعداد بدهکاران" value={f(debtorCount)} />
          </div>
          {customerLedger.totals.overdueReceivables > 0 && (
            <div className="debt-reminder" role="status">
              <b>یادآوری پیگیری</b>
              <span>
                {activeCustomers.filter((customer: R) => customer.overdueDebt > 0).map((customer: R) => customer.customer).join("، ")}
              </span>
            </div>
          )}
          <div className="card table debtors-table">
            <div className="table-heading">
              <div><h2>مانده به تفکیک مشتری</h2><p>همه مبالغ به تومان</p></div>
            </div>
            <div className="scroll">
              <table>
                <thead><tr><th>مشتری</th><th>مانده بدهی (تومان)</th><th>چک نزد ما</th><th>بدون پوشش</th><th>اعتبار</th><th>قدیمی‌ترین فاکتور باز</th><th>وضعیت</th><th>عملیات</th></tr></thead>
                <tbody>
                  {activeCustomers.length ? activeCustomers.map((customer: R) => {
                    const status = customer.overdueDebt > 0
                      ? "سررسید گذشته"
                      : customer.debt > 0 && customer.pendingCoverage >= customer.debt
                        ? "دارای چک در انتظار"
                        : customer.debt > 0
                          ? "بدهکار"
                          : "بستانکار";
                    return (
                      <tr key={customer.key}>
                        <td><b>{customer.customer}</b></td>
                        <td className={customer.debt > 0 ? "money-negative" : ""}>{fMoneyThousand(customer.debt)}</td>
                        <td>{fMoneyThousand(customer.pendingChecks)}</td>
                        <td>{fMoneyThousand(customer.uncoveredDebt)}</td>
                        <td className={customer.credit > 0 ? "money-positive" : ""}>{fMoneyThousand(customer.credit)}</td>
                        <td>{customer.oldestOpenDate ? toFaDate(customer.oldestOpenDate) : "—"}</td>
                        <td><span className={`debt-status ${customer.overdueDebt > 0 ? "overdue" : customer.debt > 0 ? "open" : "credit"}`}>{status}</span></td>
                        <td>
                          <div className="row-actions"><button type="button" className="link" onClick={() => {
                            const byName = data.customers.filter(
                                (row: R) => normalizeCustomerName(row.name) === normalizeCustomerName(customer.customer),
                              ),
                              matched = customer.customerId != null
                                ? data.customers.find((row: R) => String(row.id) === String(customer.customerId))
                                : byName.length === 1 ? byName[0] : null;
                            if (matched) { setSelectedCustomerId(String(matched.id)); setPage("پرونده مشتری"); }
                            else setMsg("هویت این مانده بین چند مشتری هم‌نام مبهم است؛ ابتدا پرونده‌های مشتری را اصلاح کنید");
                          }}>پرونده</button><button
                            type="button"
                            className="link"
                            onClick={() => {
                              setForm({
                                ...freshForm(),
                                customer: customer.customer,
                                customerId: customer.customerId ?? null,
                              });
                              setPage("دریافت‌ها");
                            }}
                          >
                            ثبت دریافت
                          </button></div>
                        </td>
                      </tr>
                    );
                  }) : <tr><td colSpan={8} className="empty-row">هیچ مانده بدهی، چک یا اعتباری ثبت نشده است.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          <div className="card aging-card">
            <h2>عمر مطالبات</h2>
            <div className="aging-grid">
              {[
                ["جاری", customerLedger.totals.aging.current],
                ["۱ تا ۳۰ روز", customerLedger.totals.aging.overdue1To30],
                ["۳۱ تا ۶۰ روز", customerLedger.totals.aging.overdue31To60],
                ["۶۱ تا ۹۰ روز", customerLedger.totals.aging.overdue61To90],
                ["بیش از ۹۰ روز", customerLedger.totals.aging.overdueOver90],
                ["بدون سررسید", customerLedger.totals.aging.noDueDate],
              ].map(([label, value]: any) => <KpiCard key={label} label={label} value={moneyThousandLabel(value)} />)}
            </div>
          </div>
        </>
      );
    }
    if (page === "فروش و فاکتورها") return Sales();
    if (page === "دریافت‌ها") {
      const nowIso = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Tehran",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date()),
        now = new Date(`${nowIso}T00:00:00Z`),
        start = new Date(now);
      start.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 1) % 7));
      const startIso = start.toISOString().slice(0, 10),
        clearedReceiptRows = [
          ...data.receipts.filter(
            (x: R) => !String(x.method || "").includes("چک"),
          ),
          ...data.checks
            .filter(
              (x: R) =>
                String(x.status || "").replace(/\u200c/g, "") === "وصولشده",
            )
            .map((x: R) => ({
              ...x,
              date: x.clearedDate || x.receivedDate || x.due,
            })),
        ],
        sum = (fn: (x: R) => boolean) =>
          clearedReceiptRows
            .filter(fn)
            .reduce((s: number, x: R) => s + rowAmountMillion(x), 0),
        receiptKpis = [
          ["امروز", sum((x: R) => x.date === nowIso)],
          [
            "هفته جاری (شنبه تا جمعه)",
            sum((x: R) => x.date >= startIso && x.date <= nowIso),
          ],
          [
            "ماه شمسی جاری",
            sum(
              (x: R) =>
                toFaDate(x.date).slice(0, 7) === toFaDate(nowIso).slice(0, 7),
            ),
          ],
          [
            "سال شمسی جاری",
            sum(
              (x: R) =>
                toFaDate(x.date).slice(0, 4) === toFaDate(nowIso).slice(0, 4),
            ),
          ],
        ],
        paymentDestinations = getPaymentDestinations(data.settings),
        bankDestinations = paymentDestinations.filter((destination: R) => destination.type === "bank"),
        receiptMethod = form.method || "کارت به کارت",
        editingReceiptId = editing?.collection === "receipts" ? editing.id : null,
        editingReceipt = editingReceiptId
          ? data.receipts.find((row: R) => String(row.id) === editingReceiptId)
          : null,
        requestedReceiptCustomerId = String(form.customerId || "").trim(),
        namedReceiptCustomers = form.customer
          ? data.customers.filter(
              (row: R) => normalizeCustomerName(row.name) === normalizeCustomerName(form.customer),
            )
          : [],
        receiptCustomerRow =
          data.customers.find((row: R) => String(row.id) === requestedReceiptCustomerId) ||
          (namedReceiptCustomers.length === 1 ? namedReceiptCustomers[0] : null) ||
          (!form.customer && !requestedReceiptCustomerId ? data.customers[0] : null),
        receiptCustomerId = receiptCustomerRow?.id != null
          ? String(receiptCustomerRow.id)
          : "",
        receiptCustomer = receiptCustomerRow?.name || form.customer || "",
        receiptPreviewAsOf = currentAccountingDate,
        futureReceiptDate = isIsoDate(form.date) && form.date > currentAccountingDate,
        receiptBaselineData = editingReceiptId
          ? {
              ...data,
              receipts: data.receipts.filter((row: R) => String(row.id) !== editingReceiptId),
            }
          : data,
        receiptBaselineLedger = editingReceiptId || receiptPreviewAsOf !== currentAccountingDate
          ? buildCustomerLedger(receiptBaselineData, { asOf: receiptPreviewAsOf })
          : customerLedger,
        findReceiptCustomer = (ledger: R) => ledger.customers.find((row: R) =>
          receiptCustomerId
            ? String(row.customerId) === receiptCustomerId
            : normalizeCustomerName(row.customer) === normalizeCustomerName(receiptCustomer),
        ),
        receiptCustomerLedger = findReceiptCustomer(receiptBaselineLedger),
        receiptInvoiceIds = new Set(
          (receiptCustomerLedger?.invoices || []).map((invoice: R) => String(invoice.saleId)),
        ),
        receiptInvoices = data.sales
          .filter((sale: R) =>
            (!isIsoDate(sale.date) || sale.date <= receiptPreviewAsOf) &&
            (receiptInvoiceIds.has(String(sale.id)) ||
              (receiptCustomerRow?.id != null && sale.customerId != null &&
                String(sale.customerId) === String(receiptCustomerRow.id)) ||
              (sale.customerId == null && namedReceiptCustomers.length === 1 &&
                normalizeCustomerName(sale.customer) === normalizeCustomerName(receiptCustomer))),
          )
          .sort((a: R, b: R) =>
            String(b.date || "").localeCompare(String(a.date || "")) ||
            data.sales.indexOf(b) - data.sales.indexOf(a),
          ),
        latestReceiptInvoice = receiptInvoices[0] || null,
        latestReceiptLedger = latestReceiptInvoice
          ? receiptBaselineLedger.invoices.find((invoice: R) => String(invoice.saleId) === String(latestReceiptInvoice.id))
          : null,
        selectedReceiptInvoice = receiptInvoices.find((sale: R) => String(sale.id) === String(form.saleId || "")),
        selectedReceiptLedger = selectedReceiptInvoice
          ? receiptBaselineLedger.invoices.find((invoice: R) => String(invoice.saleId) === String(selectedReceiptInvoice.id))
          : null,
        receiptFormAmount = form.amountToman != null
          ? Number(form.amountToman || 0) / 1_000_000
          : Number(form.amount || 0),
        receiptAmountIsValid = Number.isFinite(receiptFormAmount) && receiptFormAmount > 0,
        receiptAmount = receiptAmountIsValid ? receiptFormAmount : 0,
        receiptProjectedLedger = receiptAmount > 0
          ? buildCustomerLedger({
              ...receiptBaselineData,
              receipts: [
                ...receiptBaselineData.receipts,
                {
                  id: `receipt-preview-${receiptPreviewId}`,
                  date: form.date || currentAccountingDate,
                  customer: receiptCustomer,
                  customerId: receiptCustomerRow?.id ?? null,
                  saleId: form.saleId || null,
                  amount: receiptAmount,
                  method: receiptMethod,
                },
              ],
            }, { asOf: receiptPreviewAsOf })
          : receiptBaselineLedger,
        projectedReceiptCustomer = findReceiptCustomer(receiptProjectedLedger),
        currentReceiptDebt = Number(receiptCustomerLedger?.debt || 0),
        currentReceiptCredit = Number(receiptCustomerLedger?.credit || 0),
        projectedReceiptDebt = Number(projectedReceiptCustomer?.debt || 0),
        projectedReceiptCredit = Number(projectedReceiptCustomer?.credit || 0),
        addedReceiptCredit = Math.max(projectedReceiptCredit - currentReceiptCredit, 0),
        selectedReceiptSpill = selectedReceiptLedger
          ? Math.max(receiptAmount - Number(selectedReceiptLedger.open || 0), 0)
          : 0,
        overpaymentRequiresConfirmation = receiptAmount > 0 && addedReceiptCredit > 1e-9,
        overpaymentConfirmationKey = [
          receiptCustomerRow?.id || receiptCustomer,
          form.date || "",
          form.saleId || "auto",
          receiptAmount.toFixed(6),
          addedReceiptCredit.toFixed(6),
        ].join("|"),
        overpaymentConfirmedForCurrentValues =
          form.overpaymentConfirmationKey === overpaymentConfirmationKey,
        editingCustomerChanged = Boolean(
          editingReceipt && (editingReceipt.customerId != null
            ? String(editingReceipt.customerId) !== receiptCustomerId
            : editingReceipt.customer !== receiptCustomer),
        ),
        selectedPaymentAccountId = isCashPaymentMethod(receiptMethod)
          ? CASH_DESTINATION_ID
          : String(form.paymentAccountId ?? (editing?.collection === "receipts" ? "" : bankDestinations[0]?.id || "")),
        destinationById = new Map(paymentDestinations.map((destination: R) => [String(destination.id), destination])),
        receiptTrackingRef = String(form.trackingRef || "").trim(),
        duplicateReceipt = receiptAmountIsValid && receiptCustomerId
          ? data.receipts.find((row: R) => {
              if (editingReceiptId && String(row.id) === editingReceiptId) return false;
              const sameCustomer = row.customerId != null
                ? String(row.customerId) === receiptCustomerId
                : namedReceiptCustomers.length === 1 &&
                  normalizeCustomerName(row.customer) === normalizeCustomerName(receiptCustomer);
              return sameCustomer &&
                row.date === form.date &&
                Math.abs(rowAmountMillion(row) - receiptAmount) <= 1e-9 &&
                String(row.method || "") === receiptMethod &&
                String(row.paymentAccountId || "") === String(selectedPaymentAccountId || "") &&
                String(row.saleId || "") === String(form.saleId || "") &&
                String(row.trackingRef || "").trim() === receiptTrackingRef;
            })
          : null;
      return (
        <>
          <div className="receipt-kpis">
            {receiptKpis.map(([label, value]: any) => (
              <div key={label}>
                <span>{label}</span>
                <b>{moneyThousandLabel(value)}</b>
              </div>
            ))}
          </div>
          <Crud
            title="دریافت نقدی/بانکی — چک را در بخش چک‌ها ثبت کنید"
            editing={editing?.collection === "receipts"}
            cancel={resetForm}
            fields={
              <>
                {inp("date", "تاریخ", "date")}
                <label>
                  مشتری
                  <select
                    value={receiptCustomerId}
                    onChange={(event) => {
                      const selectedCustomer = data.customers.find(
                        (customer: R) => String(customer.id) === event.target.value,
                      );
                      setForm({
                        ...form,
                        customerId: selectedCustomer?.id ?? null,
                        customer: selectedCustomer?.name || "",
                        saleId: "",
                        overpaymentConfirmationKey: "",
                      });
                    }}
                  >
                    {!receiptCustomerId && <option value="">مشتری معتبر را انتخاب کنید</option>}
                    {data.customers.map((customer: R) => <option key={customer.id} value={String(customer.id)}>{customer.name}</option>)}
                  </select>
                </label>
                <div className="receipt-customer-context full-field">
                  <div className="receipt-context-head">
                    <div>
                      <span>آخرین فاکتور مشتری</span>
                      <b>{latestReceiptInvoice ? `${getInvoiceNumber(latestReceiptInvoice)} · ${toFaDate(latestReceiptInvoice.date)}` : "هنوز فاکتوری ثبت نشده"}</b>
                    </div>
                    {editingReceiptId && <small>در حالت ویرایش، دریافت قبلی از مبنا خارج و مبلغ جدید جایگزین می‌شود.</small>}
                  </div>
                  {editingCustomerChanged && (
                    <p className="receipt-edit-warning">این دریافت از «{editingReceipt.customer}» جدا می‌شود و مانده آن مشتری دوباره محاسبه خواهد شد.</p>
                  )}
                  <div className="receipt-context-grid">
                    <div><span>مبلغ آخرین فاکتور</span><strong>{latestReceiptInvoice ? moneyThousandLabel(latestReceiptLedger?.total ?? rowTotalMillion(latestReceiptInvoice)) : "—"}</strong></div>
                    <div><span>مانده آخرین فاکتور</span><strong>{latestReceiptInvoice ? moneyThousandLabel(latestReceiptLedger?.open ?? rowTotalMillion(latestReceiptInvoice)) : "—"}</strong></div>
                    <div><span>{editingReceiptId ? "بدهی قبل از این دریافت" : "کل بدهی فعلی مشتری"}</span><strong className={currentReceiptDebt > 0 ? "money-negative" : "money-positive"}>{moneyThousandLabel(currentReceiptDebt)}</strong></div>
                    <div><span>{editingReceiptId ? "اعتبار قبل از این دریافت" : "اعتبار فعلی مشتری"}</span><strong className={currentReceiptCredit > 0 ? "money-positive" : ""}>{moneyThousandLabel(currentReceiptCredit)}</strong></div>
                  </div>
                </div>
                <label>
                  فاکتور مرتبط
                  <select
                    value={form.saleId || ""}
                    onChange={(event) => setForm({ ...form, saleId: event.target.value, overpaymentConfirmationKey: "" })}
                  >
                    <option value="">تخصیص خودکار به قدیمی‌ترین بدهی</option>
                    {receiptInvoices.map((sale: R) => {
                      const ledgerInvoice = receiptBaselineLedger.invoices.find((invoice: R) => String(invoice.saleId) === String(sale.id)),
                        open = Number(ledgerInvoice?.open ?? rowTotalMillion(sale)),
                        isEditingLinkedInvoice = editingReceipt && String(editingReceipt.saleId || "") === String(sale.id),
                        settled = open <= 1e-9 && !isEditingLinkedInvoice;
                      return <option key={sale.id} value={String(sale.id)} disabled={settled}>{getInvoiceNumber(sale)} · {toFaDate(sale.date)} · {settled ? "تسویه‌شده" : `مانده ${moneyThousandLabel(open)}`}</option>;
                    })}
                  </select>
                </label>
                <MoneyInput
                  label="مبلغ دریافتی"
                  value={form.amount == null && form.amountToman == null ? null : receiptFormAmount * 1_000_000}
                  onValueChange={(value) => setForm({
                    ...form,
                    amount: value == null ? null : value / 1_000_000,
                    amountToman: value,
                    overpaymentConfirmationKey: "",
                  })}
                  unit="تومان"
                  example="50.000.000"
                />
                <div className="receipt-balance-actions full-field">
                  {selectedReceiptLedger?.open > 0 && (
                    <button
                      type="button"
                      className="fill-balance"
                      onClick={() => setForm({ ...form, amount: selectedReceiptLedger.open, amountToman: Math.round(selectedReceiptLedger.open * 1_000_000), overpaymentConfirmationKey: "" })}
                    >تسویه مانده فاکتور انتخاب‌شده: {moneyThousandLabel(selectedReceiptLedger.open)}</button>
                  )}
                  {currentReceiptDebt > 0 && (
                    <button
                      type="button"
                      className="fill-balance"
                      onClick={() => setForm({ ...form, amount: currentReceiptDebt, amountToman: Math.round(currentReceiptDebt * 1_000_000), overpaymentConfirmationKey: "" })}
                    >تسویه کل بدهی مشتری: {moneyThousandLabel(currentReceiptDebt)}</button>
                  )}
                </div>
                <div className={`receipt-projection full-field ${overpaymentRequiresConfirmation ? "has-warning" : ""}`}>
                  <div><span>مبلغ دریافت واردشده</span><strong>{moneyThousandLabel(receiptAmount)}</strong></div>
                  <div><span>بدهی پس از ثبت</span><strong className={projectedReceiptDebt > 0 ? "money-negative" : "money-positive"}>{moneyThousandLabel(projectedReceiptDebt)}</strong></div>
                  <div><span>اعتبار مشتری پس از ثبت</span><strong className={projectedReceiptCredit > 0 ? "money-positive" : ""}>{moneyThousandLabel(projectedReceiptCredit)}</strong></div>
                  <p>با ثبت این دریافت، بدهی مشتری از {moneyThousandLabel(currentReceiptDebt)} به {moneyThousandLabel(projectedReceiptDebt)} می‌رسد.</p>
                  {futureReceiptDate && (
                    <p className="receipt-credit-warning">تاریخ دریافت نمی‌تواند آینده باشد؛ تا اصلاح تاریخ، این مبلغ در مانده اعمال نمی‌شود.</p>
                  )}
                  {selectedReceiptSpill > 1e-9 && !overpaymentRequiresConfirmation && (
                    <p className="receipt-allocation-note">از مبلغ دریافت، {moneyThousandLabel(selectedReceiptSpill)} بیشتر از مانده فاکتور انتخاب‌شده است و به بدهی‌های قدیمی‌تر همین مشتری تخصیص می‌یابد.</p>
                  )}
                  {overpaymentRequiresConfirmation && (
                    <p className="receipt-credit-warning">این دریافت {moneyThousandLabel(addedReceiptCredit)} بیشتر از کل بدهی است؛ مبلغ مازاد به‌عنوان اعتبار مشتری ثبت می‌شود.</p>
                  )}
                  <span className="receipt-live-summary" role="status" aria-atomic="true">بدهی پس از ثبت {moneyThousandLabel(projectedReceiptDebt)}؛ اعتبار پس از ثبت {moneyThousandLabel(projectedReceiptCredit)}</span>
                </div>
                {overpaymentRequiresConfirmation && (
                  <label className="receipt-overpayment-confirm full-field">
                    <input
                      type="checkbox"
                      checked={overpaymentConfirmedForCurrentValues}
                      onChange={(event) => setForm({
                        ...form,
                        overpaymentConfirmationKey: event.target.checked
                          ? overpaymentConfirmationKey
                          : "",
                      })}
                    />
                    <span>تأیید می‌کنم مبلغ مازاد به اعتبار مشتری اضافه شود.</span>
                  </label>
                )}
                {sel("method", "روش", ["کارت به کارت", "انتقال بانکی / شبا", "دستگاه کارتخوان", "درگاه پرداخت", "نقدی", "سایر"])}
                <label>
                  حساب مقصد
                  <select
                    value={selectedPaymentAccountId}
                    disabled={isCashPaymentMethod(receiptMethod)}
                    onChange={(event) => setForm({ ...form, paymentAccountId: event.target.value })}
                  >
                    {isCashPaymentMethod(receiptMethod)
                      ? <option value={CASH_DESTINATION_ID}>صندوق نقدی</option>
                      : <><option value="">انتخاب حساب واریز</option>{bankDestinations.map((destination: R) => <option key={destination.id} value={destination.id}>{destination.label}</option>)}</>}
                  </select>
                </label>
                <label>
                  کد پیگیری / مرجع (اختیاری)
                  <input
                    value={form.trackingRef || ""}
                    onChange={(event) => setForm({ ...form, trackingRef: event.target.value })}
                  />
                </label>
                <label className="full-field">توضیحات دریافت<textarea value={form.note || ""} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="مثلاً واریز بابت تسویه بخشی از سفارش یا نام واریزکننده" /></label>
              </>
            }
            save={() => {
              const customer = receiptCustomer,
                paymentAccountId = isCashPaymentMethod(receiptMethod)
                  ? CASH_DESTINATION_ID
                  : selectedPaymentAccountId;
              if (!isIsoDate(form.date) || !receiptAmountIsValid || !customer || !receiptCustomerRow)
                return setMsg("تاریخ معتبر، مبلغ مثبت و انتخاب مشتری الزامی است");
              if (futureReceiptDate)
                return setMsg("تاریخ دریافت نمی‌تواند آینده باشد");
              if (!isCashPaymentMethod(receiptMethod) && !bankDestinations.some((destination: R) => String(destination.id) === String(paymentAccountId)))
                return setMsg("برای دریافت بانکی، حساب مقصد را مشخص کنید");
              if (form.saleId && !receiptInvoices.some((sale: R) => String(sale.id) === String(form.saleId)))
                return setMsg("فاکتور انتخاب‌شده متعلق به این مشتری نیست");
              if (overpaymentRequiresConfirmation && !overpaymentConfirmedForCurrentValues)
                return setMsg("برای ثبت مبلغ مازاد، افزودن آن به اعتبار مشتری را تأیید کنید");
              if (duplicateReceipt)
                return setMsg("یک دریافت کاملاً مشابه قبلاً ثبت شده است؛ همان رکورد را ویرایش کنید یا کد پیگیری متفاوت وارد کنید");
              if (receiptSubmitLockRef.current)
                return setMsg("ثبت دریافت در حال انجام است؛ یک لحظه صبر کنید");
              receiptSubmitLockRef.current = true;
              try {
                add("receipts", {
                  date: form.date,
                  customer,
                  customerId: receiptCustomerRow.id,
                  saleId: form.saleId || null,
                  amount: receiptAmount,
                  amountToman: Math.round(receiptAmount * 1_000_000),
                  method: receiptMethod,
                  paymentAccountId,
                  trackingRef: receiptTrackingRef,
                  note: String(form.note || "").trim(),
                });
              } finally {
                window.setTimeout(() => { receiptSubmitLockRef.current = false; }, 800);
              }
            }}
            heads={["تاریخ", "مشتری", "فاکتور", "حساب مقصد", "روش", "کد پیگیری", "مبلغ", "توضیحات", "عملیات"]}
            rows={data.receipts.map((x: R) => [
              toFaDate(x.date),
              x.customer,
              x.saleId ? getInvoiceNumber(data.sales.find((sale: R) => String(sale.id) === String(x.saleId)) || { id: x.saleId, date: x.date }) : "خودکار / علی‌الحساب",
              isCashPaymentMethod(x.method)
                ? "صندوق نقدی"
                : destinationById.get(String(x.paymentAccountId))?.label || "تعیین‌نشده",
              x.method,
              x.trackingRef || "—",
              moneyThousandLabel(rowAmountMillion(x)),
              x.note || "—",
              rowActions("receipts", x),
            ])}
          />
        </>
      );
    }
    if (page === "گردش حساب‌ها") return <>
      <FinancialControlCenter
        data={data}
        section="accounts"
        onUpsert={upsertFinancialRecord}
        onDelete={deleteFinancialRecord}
        onUpdatePaymentAccount={updatePaymentAccountControl}
        onUpdateWorkingCapital={updateWorkingCapitalControl}
        onClosePeriod={closeAccountingPeriod}
        onReopenPeriod={reopenAccountingPeriod}
      />
      <div className="linked-ledger-divider"><span>دریافت‌های ثبت‌شده در فاکتورها و چک‌ها</span></div>
      {PaymentAccountsLedger()}
    </>;
    if (page === "بدهی تأمین‌کنندگان") return <FinancialControlCenter
      data={data}
      section="suppliers"
      onUpsert={upsertFinancialRecord}
      onDelete={deleteFinancialRecord}
      onUpdatePaymentAccount={updatePaymentAccountControl}
      onUpdateWorkingCapital={updateWorkingCapitalControl}
      onClosePeriod={closeAccountingPeriod}
      onReopenPeriod={reopenAccountingPeriod}
    />;
    if (page === "سرمایه‌گذاران") return <FinancialControlCenter
      data={data}
      section="investors"
      onUpsert={upsertFinancialRecord}
      onDelete={deleteFinancialRecord}
      onUpdatePaymentAccount={updatePaymentAccountControl}
      onUpdateWorkingCapital={updateWorkingCapitalControl}
      onClosePeriod={closeAccountingPeriod}
      onReopenPeriod={reopenAccountingPeriod}
    />;
    if (page === "بستن ماه") return <FinancialControlCenter
      data={data}
      section="periods"
      onUpsert={upsertFinancialRecord}
      onDelete={deleteFinancialRecord}
      onUpdatePaymentAccount={updatePaymentAccountControl}
      onUpdateWorkingCapital={updateWorkingCapitalControl}
      onClosePeriod={closeAccountingPeriod}
      onReopenPeriod={reopenAccountingPeriod}
    />;
    if (page === "چک‌ها") {
      const paymentDestinations = getPaymentDestinations(data.settings),
        bankDestinations = paymentDestinations.filter((destination: R) => destination.type === "bank"),
        checkStatus = form.status || "نزد ما",
        requestedCheckCustomerId = String(form.customerId || "").trim(),
        namedCheckCustomers = form.customer
          ? data.customers.filter(
              (row: R) => normalizeCustomerName(row.name) === normalizeCustomerName(form.customer),
            )
          : [],
        checkCustomerRow =
          data.customers.find((row: R) => String(row.id) === requestedCheckCustomerId) ||
          (namedCheckCustomers.length === 1 ? namedCheckCustomers[0] : null) ||
          (!form.customer && !requestedCheckCustomerId ? data.customers[0] : null),
        checkCustomerId = checkCustomerRow?.id != null ? String(checkCustomerRow.id) : "",
        checkCustomer = checkCustomerRow?.name || form.customer || "",
        checkLedgerCustomer = customerLedger.customers.find((row: R) =>
          checkCustomerId
            ? String(row.customerId) === checkCustomerId
            : normalizeCustomerName(row.customer) === normalizeCustomerName(checkCustomer),
        ),
        checkInvoiceIds = new Set(
          (checkLedgerCustomer?.invoices || []).map((invoice: R) => String(invoice.saleId)),
        ),
        checkInvoices = data.sales
          .filter((sale: R) =>
            checkInvoiceIds.has(String(sale.id)) ||
            (sale.customerId != null && String(sale.customerId) === checkCustomerId) ||
            (sale.customerId == null && namedCheckCustomers.length === 1 &&
              normalizeCustomerName(sale.customer) === normalizeCustomerName(checkCustomer)),
          )
          .sort((a: R, b: R) => String(b.date || "").localeCompare(String(a.date || ""))),
        checkFormAmount = form.amountToman != null
          ? Number(form.amountToman || 0) / 1_000_000
          : Number(form.amount || 0),
        checkAmountIsValid = Number.isFinite(checkFormAmount) && checkFormAmount > 0,
        checkAmount = checkAmountIsValid ? checkFormAmount : 0,
        selectedCheckAccountId = String(form.paymentAccountId || ""),
        destinationById = new Map(paymentDestinations.map((destination: R) => [String(destination.id), destination]));
      return (
        <Crud
          title="چک دریافتی — فقط چک وصول‌شده وارد گردش حساب می‌شود"
          editing={editing?.collection === "checks"}
          cancel={resetForm}
          fields={
            <>
              {inp("receivedDate", "تاریخ دریافت", "date")}
              {inp("due", "سررسید", "date")}
              <label>
                مشتری
                <select
                  value={checkCustomerId}
                  onChange={(event) => {
                    const selectedCustomer = data.customers.find(
                      (row: R) => String(row.id) === event.target.value,
                    );
                    setForm({
                      ...form,
                      customerId: selectedCustomer?.id ?? null,
                      customer: selectedCustomer?.name || "",
                      saleId: "",
                    });
                  }}
                >
                  {!checkCustomerId && <option value="">مشتری معتبر را انتخاب کنید</option>}
                  {data.customers.map((row: R) => <option key={row.id} value={String(row.id)}>{row.name}</option>)}
                </select>
              </label>
              <label>
                فاکتور مرتبط
                <select value={form.saleId || ""} onChange={(event) => setForm({ ...form, saleId: event.target.value })}>
                  <option value="">تخصیص خودکار به قدیمی‌ترین بدهی</option>
                  {checkInvoices.map((sale: R) => {
                    const ledgerInvoice = customerLedger.invoices.find((invoice: R) => String(invoice.saleId) === String(sale.id));
                    return <option key={sale.id} value={String(sale.id)}>{getInvoiceNumber(sale)} · {toFaDate(sale.date)} · مانده {moneyThousandLabel(ledgerInvoice?.open ?? rowTotalMillion(sale))}</option>;
                  })}
                </select>
              </label>
              <MoneyInput
                label="مبلغ چک"
                value={form.amount == null && form.amountToman == null ? null : checkFormAmount * 1_000_000}
                onValueChange={(value) => setForm({
                  ...form,
                  amount: value == null ? null : value / 1_000_000,
                  amountToman: value,
                })}
                unit="تومان"
                example="50.000.000"
              />
              {inp("checkNumber", "شماره چک / صیاد")}
              <label>
                بانک صادرکننده (اختیاری)
                <input value={form.issuerBank || ""} onChange={(event) => setForm({ ...form, issuerBank: event.target.value })} />
              </label>
              {sel("status", "وضعیت", ["نزد ما", "وصول‌شده", "برگشتی"])}
              {checkStatus === "وصول‌شده" && (
                <>
                  {inp("clearedDate", "تاریخ وصول", "date")}
                  <label>
                    حساب مقصد وصول
                    <select value={selectedCheckAccountId} onChange={(event) => setForm({ ...form, paymentAccountId: event.target.value })}>
                      <option value="">انتخاب حساب واریز</option>
                      {bankDestinations.map((destination: R) => <option key={destination.id} value={destination.id}>{destination.label}</option>)}
                    </select>
                  </label>
                </>
              )}
              <label className="full-field">توضیحات چک<textarea value={form.note || ""} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="مثلاً بابت کدام سفارش، نام صاحب چک یا توضیح پیگیری" /></label>
            </>
          }
          save={() => {
            const customer = checkCustomer,
              status = form.status || "نزد ما";
            if (
              !isIsoDate(form.receivedDate) ||
              !isIsoDate(form.due) ||
              !checkAmountIsValid ||
              !customer ||
              !checkCustomerRow
            )
              return setMsg(
                "تاریخ معتبر دریافت و سررسید، مبلغ مثبت و انتخاب مشتری الزامی است",
              );
            if (form.receivedDate > currentAccountingDate)
              return setMsg("تاریخ دریافت چک نمی‌تواند آینده باشد");
            if (form.saleId && !checkInvoices.some((sale: R) => String(sale.id) === String(form.saleId)))
              return setMsg("فاکتور انتخاب‌شده متعلق به این مشتری نیست");
            if (status === "وصول‌شده" && (!isIsoDate(form.clearedDate) || !bankDestinations.some((destination: R) => String(destination.id) === selectedCheckAccountId)))
              return setMsg("برای چک وصول‌شده، تاریخ وصول و حساب مقصد را مشخص کنید");
            if (status === "وصول‌شده" && form.clearedDate > currentAccountingDate)
              return setMsg("تاریخ وصول چک نمی‌تواند آینده باشد");
            add("checks", {
              receivedDate: form.receivedDate,
              due: form.due,
              customer,
              customerId: checkCustomerRow.id,
              saleId: form.saleId || null,
              amount: checkAmount,
              amountToman: Math.round(checkAmount * 1_000_000),
              checkNumber: String(form.checkNumber || "").trim(),
              trackingRef: String(form.checkNumber || "").trim(),
              issuerBank: String(form.issuerBank || "").trim(),
              note: String(form.note || "").trim(),
              status,
              clearedDate: status === "وصول‌شده" ? form.clearedDate : "",
              paymentAccountId: status === "وصول‌شده" ? selectedCheckAccountId : null,
            });
          }}
          heads={["دریافت", "مشتری", "فاکتور", "شماره چک", "مبلغ", "سررسید", "وضعیت", "حساب وصول", "عملیات"]}
          rows={data.checks.map((x: R) => [
            toFaDate(x.receivedDate),
            x.customer,
            x.saleId ? getInvoiceNumber(data.sales.find((sale: R) => String(sale.id) === String(x.saleId)) || { id: x.saleId, date: x.receivedDate }) : "خودکار / علی‌الحساب",
            x.checkNumber || x.trackingRef || "—",
            moneyThousandLabel(rowAmountMillion(x)),
            toFaDate(x.due),
            <select
              key={`${x.id}-status`}
              value={x.status}
              onChange={(e) => {
                const status = e.target.value,
                  nextClearedDate = status === "وصول‌شده" ? x.clearedDate || localIsoDate() : "",
                  lockedDates = [x.receivedDate, x.clearedDate, nextClearedDate]
                    .filter(Boolean)
                    .map((date) => closedPeriodForDate(String(date)))
                    .filter(Boolean);
                if (lockedDates.length) {
                  setMsg(`تغییر وضعیت این چک روی ماه بسته‌شده ${lockedDates[0].periodLabel || lockedDates[0].periodKey} اثر می‌گذارد؛ ابتدا ماه را با ثبت دلیل باز کنید.`);
                  return;
                }
                if (status === "وصول‌شده" && !x.paymentAccountId) {
                  startEdit("checks", x, {
                    ...x,
                    status,
                    clearedDate: nextClearedDate,
                  });
                  setMsg("برای ثبت وصول، حساب مقصد را انتخاب و تغییرات را ذخیره کنید");
                  return;
                }
                commitData((current: R) => ({
                  ...current,
                  checks: current.checks.map((check: R) =>
                    check.id === x.id
                      ? {
                          ...check,
                          status,
                          clearedDate:
                            status === "وصول‌شده"
                              ? nextClearedDate
                              : "",
                        }
                      : check,
                  ),
                }), { summary: `وضعیت چک ${x.checkNumber || x.trackingRef || ""} به «${status}» تغییر کرد` });
              }}
            >
              <option>نزد ما</option>
              <option>وصول‌شده</option>
              <option>برگشتی</option>
            </select>,
            String(x.status || "").replace(/\u200c/g, "") === "وصولشده"
              ? destinationById.get(String(x.paymentAccountId))?.label || "نیازمند تعیین حساب"
              : "—",
            rowActions("checks", x, x, "این چک حذف شود؟ مانده مشتری و گزارش وصول تغییر می‌کند."),
          ])}
        />
      );
    }
    if (page === "خریدها و هزینه‌های کارگاه") {
      const categories: R = {
          [EXPENSE_CATEGORIES.WORKSHOP]: "هزینه‌های کارگاه",
          [EXPENSE_CATEGORIES.REPAIRS]: "تعمیرات",
          [EXPENSE_CATEGORIES.HOME_PURCHASE]: "خریدهای منزل",
          [EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE]: "خرید دان سبز قهوه",
          [EXPENSE_CATEGORIES.SHIPPING]: "هزینه ارسال سفارش",
          [EXPENSE_CATEGORIES.OTHER_BUSINESS]: "سایر هزینه‌های کسب‌وکار",
        },
        workshopCategories = [
          "بسته‌بندی و پاکت",
          "لیبل و چاپ",
          "لوازم مصرفی",
          "قطعات و تعمیرات",
          "قبوض و انرژی",
          "حمل و ارسال",
          "تجهیزات کارگاه",
          "خرید منزل",
          "سایر",
        ],
        categoryOf = (expense: R) =>
          expense.category ? normalizeExpenseCategory(expense.category) : EXPENSE_CATEGORIES.OTHER_BUSINESS,
        dayTotal = expenseSummary.day.businessExpenses + expenseSummary.day.inventoryPurchases,
        weekTotal = expenseSummary.week.businessExpenses + expenseSummary.week.inventoryPurchases,
        monthTotal = expenseSummary.month.businessExpenses + expenseSummary.month.inventoryPurchases,
        categoryTotals = Object.entries(categories).map(([key, label]) => ({
          key,
          label,
          value: expenseSummary.month.byCategory[key] || 0,
        })),
        maxCategory = Math.max(...categoryTotals.map((x) => x.value), 1),
        selectedCategory = form.category || EXPENSE_CATEGORIES.WORKSHOP;
      return (
        <>
          <div className="expense-kpis">
            <KpiCard label="خرج امروز" value={moneyThousandLabel(dayTotal)} />
            <KpiCard label="خرج هفته جاری" value={moneyThousandLabel(weekTotal)} />
            <KpiCard label="خرج ماه شمسی" value={moneyThousandLabel(monthTotal)} />
          </div>
          <div className="grid2 expense-overview">
            <Card title="ترکیب مخارج این ماه">
              <div className="expense-bars">
                {categoryTotals.map((row) => (
                  <div className="expense-bar" key={row.key}>
                    <span>{row.label}</span>
                    <b>{moneyThousandLabel(row.value)}</b>
                    <i style={{ width: `${(row.value / maxCategory) * 100}%` }} />
                  </div>
                ))}
              </div>
            </Card>
            <Card title="قاعده اثر بر سود">
              <ul className="accounting-rules">
                <li>کارگاه، تعمیرات، خرید منزل و سایر هزینه‌های کاری مشترک‌اند و از سود کسب‌وکار کم می‌شوند.</li>
                <li>برداشت شخصی کاوه و توحید در صفحه «برداشت شرکا» ثبت می‌شود و هزینه مشترک نیست.</li>
                <li>خرید دان سبز فقط در بخش «خرید دان سبز» ثبت می‌شود تا دوباره هزینه نشود.</li>
              </ul>
              <button type="button" onClick={() => { resetForm(); setPage("خرید دان سبز"); }}>
                ثبت خرید دان سبز
              </button>
            </Card>
          </div>
          <Crud
            title="ثبت خرید یا هزینه مشترک کارگاه"
            note="مبلغ مستقیم به تومان ثبت می‌شود. دسته جزئی و توضیح را دقیق بنویسید تا سهم هر نوع خرید در گزارش مدیریتی مشخص باشد."
            editing={editing?.collection === "expenses"}
            cancel={resetForm}
            fields={
              <>
                {inp("date", "تاریخ", "date")}
                {inp("title", "شرح")}
                {inp("amount", "مبلغ", "money-million")}
                <label>
                  دسته‌بندی
                  <select
                    value={selectedCategory}
                    onChange={(event) => setForm({ ...form, category: event.target.value })}
                  >
                    {Object.entries(categories).map(([value, label]) => (
                      <option
                        key={value}
                        value={value}
                        disabled={value === EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE}
                      >{String(label)}{value === EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE ? " — از بخش خرید دان" : ""}</option>
                    ))}
                  </select>
                </label>
                <label>
                  زیر‌دسته کارگاه
                  <select
                    value={form.workshopCategory || "بسته‌بندی و پاکت"}
                    onChange={(event) => setForm({ ...form, workshopCategory: event.target.value })}
                  >
                    {workshopCategories.map((value) => <option key={value}>{value}</option>)}
                  </select>
                </label>
                {inp("supplier", "فروشنده / تأمین‌کننده")}
                <label className="full-field">توضیحات و جزئیات پیگیری
                  <textarea
                    value={form.note || ""}
                    onChange={(event) => setForm({ ...form, note: event.target.value })}
                    placeholder="مثلاً ۵۰۰ عدد پاکت کرافت برای بسته‌بندی سفارش تیرماه"
                  />
                </label>
              </>
            }
            save={() => {
              const amount = Number(form.amount),
                title = String(form.title || "").trim(),
                owner = "";
              if (!isIsoDate(form.date) || !title || !Number.isFinite(amount) || amount <= 0)
                return setMsg("تاریخ معتبر، شرح و مبلغ مثبت الزامی است");
              add("expenses", {
                date: form.date,
                title,
                amount,
                category: selectedCategory,
                workshopCategory: form.workshopCategory || "بسته‌بندی و پاکت",
                supplier: String(form.supplier || "").trim(),
                note: String(form.note || "").trim(),
                owner,
              });
            }}
            heads={["تاریخ", "شرح", "زیر‌دسته / توضیح", "اثر حسابداری", "مبلغ", "عملیات"]}
            rows={data.expenses.filter((x: R) => {
              const category = categoryOf(x);
              return category !== EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH && category !== EXPENSE_CATEGORIES.WITHDRAWAL_TOHID;
            }).map((x: R) => {
              const category = categoryOf(x),
                owner = x.owner || (category === EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH ? "کاوه" : category === EXPENSE_CATEGORIES.WITHDRAWAL_TOHID ? "توحید" : "");
              return [
                toFaDate(x.date),
                x.title,
                <><b>{x.workshopCategory || categories[category] || "هزینه‌های کارگاه"}</b>{x.note ? <small className="cell-note">{x.note}</small> : null}</>,
                category !== EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE
                  ? "کاهش سود عملیاتی"
                  : "خرید موجودی؛ خارج از هزینه عملیاتی",
                moneyThousandLabel(x.amount),
                rowActions("expenses", x, { ...x, category, owner }),
              ];
            })}
          />
        </>
      );
    }
    if (page === "برداشت شرکا") {
      const personalRows = data.expenses
          .filter((row: R) => {
            const category = normalizeExpenseCategory(row.category);
            return category === EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH || category === EXPENSE_CATEGORIES.WITHDRAWAL_TOHID;
          })
          .sort((a: R, b: R) => String(b.date || "").localeCompare(String(a.date || ""))),
        selectedOwner = form.owner || "kaveh",
        selectedWithdrawalCategory = selectedOwner === "tohid"
          ? EXPENSE_CATEGORIES.WITHDRAWAL_TOHID
          : EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH;
      return (
        <>
          <div className="expense-kpis">
            <KpiCard label="برداشت این ماه کاوه" value={moneyThousandLabel(expenseSummary.month.kavehDeductions)} />
            <KpiCard label="برداشت این ماه توحید" value={moneyThousandLabel(expenseSummary.month.tohidDeductions)} />
            <KpiCard label="مانده سهم کاوه پس از برداشت" value={monthlyPartnerBalances.cogsComplete ? moneyThousandLabel(monthlyPartnerBalances.kavehBalance) : "قابل محاسبه نیست"} />
            <KpiCard label="مانده سهم توحید پس از برداشت" value={monthlyPartnerBalances.cogsComplete ? moneyThousandLabel(monthlyPartnerBalances.tohidBalance) : "قابل محاسبه نیست"} />
          </div>

          <div className="partner-ledger-grid">
            <Card title="ثبت برداشت شخصی">
              <p className="hint">فقط پولی که کاوه یا توحید برای مصرف شخصی برمی‌دارد اینجا ثبت شود؛ این مبلغ از سهم همان شخص کم می‌شود.</p>
              <form className="standalone-form" onSubmit={(event) => {
                event.preventDefault();
                const amount = Number(form.amount), title = String(form.title || "").trim();
                if (!isIsoDate(form.date) || !(amount > 0) || !title)
                  return setMsg("تاریخ، مبلغ مثبت و بابت برداشت الزامی است");
                add("expenses", {
                  date: form.date,
                  amount,
                  title,
                  category: selectedWithdrawalCategory,
                  owner: selectedOwner,
                  installmentRef: String(form.installmentRef || "").trim(),
                  note: String(form.note || "").trim(),
                });
              }}>
                {inp("date", "تاریخ", "date")}
                <label>شخص<select value={selectedOwner} onChange={(event) => setForm({ ...form, owner: event.target.value })}><option value="kaveh">کاوه</option><option value="tohid">توحید</option></select></label>
                {inp("amount", "مبلغ برداشت", "money-million")}
                {inp("title", "بابت برداشت")}
                {inp("installmentRef", "قسط / مرجع پیگیری (اختیاری)")}
                <label className="full-field">توضیحات تکمیلی<textarea value={form.note || ""} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="مثلاً قسط سوم وام خودرو، سررسید مرداد" /></label>
                <div className="form-actions"><button>{editing?.collection === "expenses" ? "ثبت تغییرات" : "ثبت برداشت"}</button>{editing?.collection === "expenses" && <button type="button" className="secondary" onClick={resetForm}>انصراف</button>}</div>
              </form>
            </Card>

          </div>

          <div className="card table">
            <div className="table-heading"><h2>دفتر برداشت‌های شخصی</h2><p>هر برداشت با بابت، شماره قسط و توضیح قابل اصلاح یا حذف است.</p></div>
            <div className="scroll"><table><thead><tr><th>تاریخ</th><th>شخص</th><th>بابت</th><th>قسط / مرجع</th><th>توضیحات</th><th>مبلغ</th><th>عملیات</th></tr></thead><tbody>
              {personalRows.length ? personalRows.map((row: R) => {
                const owner = normalizeExpenseCategory(row.category) === EXPENSE_CATEGORIES.WITHDRAWAL_TOHID ? "tohid" : "kaveh";
                return <tr key={row.id}><td>{toFaDate(row.date)}</td><td>{owner === "tohid" ? "توحید" : "کاوه"}</td><td>{row.title}</td><td>{row.installmentRef || "—"}</td><td>{row.note || "—"}</td><td>{moneyThousandLabel(row.amount)}</td><td>{rowActions("expenses", row, { ...row, owner })}</td></tr>;
              }) : <tr><td className="empty-row" colSpan={7}>هنوز برداشت شخصی ثبت نشده است.</td></tr>}
            </tbody></table></div>
          </div>
          <div className="info-callout"><div><b>سرمایه‌گذار از برداشت شرکا جدا شد</b><p>تا وقتی واریز واقعی سرمایه ثبت نشده، هیچ تعهدی از سود کم نمی‌شود. قراردادها و پرداخت‌ها در صفحه مستقل سرمایه‌گذاران مدیریت می‌شوند.</p></div><button type="button" onClick={() => setPage("سرمایه‌گذاران")}>مدیریت سرمایه‌گذاران</button></div>
        </>
      );
    }
    if (page === "گزارش‌ها") {
      const openManagementTarget = ({ type, target, row }: ManagementReportAction) => {
        resetForm();
        if (target === "green-bean-purchase") return setPage("خرید دان سبز");
        if (target === "account-balance") return setPage("گردش حساب‌ها");
        if (target === "supplier-payable") return setPage("بدهی تأمین‌کنندگان");
        if (target === "investor") return setPage("سرمایه‌گذاران");
        if (target === "working-capital") return setPage("بستن ماه");
        if (target === "expense") {
          setPage("خریدها و هزینه‌های کارگاه");
          if (type === "edit" && row) startEdit("expenses", row, row);
          return;
        }
        if (target === "customer") {
          const customer = data.customers.find((item: R) =>
            String(item.id) === String(row?.customerId || "") || item.name === row?.customer,
          );
          if (customer) {
            setSelectedCustomerId(String(customer.id));
            setPage("پرونده مشتری");
          } else setPage("مطالبات و بدهکاران");
        }
      };
      return <ManagementReports data={data} onAction={openManagementTarget} />;
    }
    return Settings();
  }
  function Mix() {
    const editingMix =
        editing?.collection === "mixes"
          ? data.mixes.find((mix: R) => String(mix.id) === editing.id)
          : null,
      editingProduct = editingMix
        ? data.products.find((row: R) => row.name === editingMix.product)
        : null,
      editingFormula = editingMix?.formulaSnapshot || editingProduct?.formula || [],
      product = form.product || "",
      kg = +form.kg || 0,
      p = data.products.find((x: R) => x.name === product),
      finishedIntegrity = !editingMix ||
        (C.final[editingMix.product] || 0) - (+editingMix.kg || 0) +
          (editingMix.product === product ? kg : 0) >= -1e-9,
      valid =
        isIsoDate(form.date) &&
        kg > 0 &&
        p &&
        finishedIntegrity &&
        p.formula.reduce((s: number, x: R) => s + x.pct, 0) === 100 &&
        p.formula.every(
          (x: R) =>
            (C.roasted[x.bean] || 0) +
              (editingFormula.find((old: R) => old.bean === x.bean)?.pct || 0) *
                (+editingMix?.kg || 0) /
                100 >=
            (kg * x.pct) / 100,
        );
    return (
      <Crud
        title="تولید محصول از اجزای رُست‌شده"
        editing={editing?.collection === "mixes"}
        cancel={resetForm}
        note={
          !valid && kg
            ? "تاریخ، وزن مثبت، فرمول ۱۰۰٪ و موجودی کافی لازم است."
            : "رُست‌ها جدا ثبت و سپس طبق نسخه مصرف می‌شوند."
        }
        fields={
          <>
            {inp("date", "تاریخ", "date")}
            {productSelect("product")}
            {inp("kg", "وزن تولید", "number")}
          </>
        }
        save={() => {
          if (!valid)
            return setMsg("تولید ثبت نشد: تاریخ، وزن یا موجودی نامعتبر است");
          add("mixes", {
            date: form.date,
            product,
            kg,
            formulaSnapshot: (p?.formula || []).map((part: R) => ({ ...part })),
          });
        }}
        heads={["تاریخ", "محصول", "وزن", "عملیات"]}
        rows={data.mixes.map((x: R) => [
          toFaDate(x.date),
          x.product,
          x.kg,
          rowActions("mixes", x, x, "این تولید حذف شود؟ موجودی محصول و اجزای رُست‌شده تغییر می‌کند."),
        ])}
      />
    );
  }
  function Inventory() {
    const negative =
      Object.values(C.final).some((v: any) => v < 0) ||
      Object.values(C.roasted).some((v: any) => v < 0);
    return (
      <>
        {negative && (
          <div
            className="notice"
            style={{ background: "#f4e5e1", color: "#a75949" }}
          >
            هشدار: موجودی منفی شناسایی شد؛ تولید میکس یا فروش‌های قبلی را بررسی
            کنید.
          </div>
        )}
        <div className="tabs">
          <b>سبز</b>
          <b>رُست اجزا</b>
          <b>محصول نهایی</b>
        </div>
        <div className="grid2">
          <Card title="سبز">
            {beans.map((b) => (
              <p key={b}>
                {b}:{" "}
                {f(
                  (C.purchased[b] || 0) -
                    data.roasts
                      .filter((x: R) => x.bean === b)
                      .reduce((s: number, x: R) => s + x.input, 0),
                )}{" "}
                kg
              </p>
            ))}
          </Card>
          <Card title="رُست اجزا">
            {beans.map((b) => (
              <p key={b}>
                {b}: {f(C.roasted[b] || 0)} kg
              </p>
            ))}
          </Card>
        </div>
        <Card title="محصول نهایی">
          {data.products.map((p: R) => (
            <p key={p.name}>
              {p.name}: {f(C.final[p.name] || 0)} kg
            </p>
          ))}
        </Card>
      </>
    );
  }
  function Products() {
    const sum = pcts.reduce((a, b) => a + b, 0),
      draftFormula = pcts
        .map((pct, index) => ({ bean: form[`b${index}`] || beans[index], pct }))
        .filter((part) => part.pct > 0),
      priceSuggestion = suggestProductPrice(data, draftFormula, {
        roastLossPercent: 12,
        profitPercent: 25,
        asOf: localIsoDate(),
      }),
      priceAdjustmentToman = (Number(form.priceAdjustmentThousand) || 0) * 1000,
      adjustedSuggestionToman = Math.max(priceSuggestion.suggestedToman + priceAdjustmentToman, 0);
    return (
      <Crud
        title="محصول و نسخه محرمانه (کنترل گونه ۸۰/۲۰ در نسخه)"
        note={`جمع: ${sum}٪ — سه یا چهار جزء مجاز؛ فرمول روی فاکتور نمی‌آید.`}
        editing={editing?.collection === "products"}
        cancel={() => { resetForm(); setPcts([70, 20, 10, 0]); }}
        fields={
          <>
            {inp("name", "نام")}
            {inp("price", "قیمت فروش هر کیلو", "money-thousand")}
            {[0, 1, 2, 3].map((i) => (
              <label key={i}>
                جزء {i + 1}
                <select
                  value={form[`b${i}`] || beans[i]}
                  onChange={(e) =>
                    setForm({ ...form, [`b${i}`]: e.target.value })
                  }
                >
                  {beans.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={pcts[i]}
                  onChange={(e) =>
                    setPcts(pcts.map((x, j) => (i === j ? +e.target.value : x)))
                  }
                />
              </label>
            ))}
            <div className="product-pricing-assistant full-field">
              <div className="pricing-assistant-head">
                <div>
                  <span className="section-kicker">ماشین‌حساب قیمت پیشنهادی</span>
                  <h3>قیمت هر کیلو بر اساس درصدهای فرمول</h3>
                </div>
                <b>{sum}٪</b>
              </div>
              {sum !== 100 ? (
                <div className="pricing-missing">برای محاسبه قیمت، جمع درصدهای فرمول باید دقیقاً ۱۰۰٪ باشد.</div>
              ) : priceSuggestion.missingBeans.length > 0 ? (
                <div className="pricing-missing">
                  <b>برای این دان‌ها قیمت معتبر نداریم:</b>
                  <span>{priceSuggestion.missingBeans.join("، ")}</span>
                  <small>ابتدا خرید واقعی یا قیمت معتبر تأمین‌کننده را ثبت کنید؛ قیمت حدسی استفاده نمی‌شود.</small>
                  <div className="pricing-links">
                    <button type="button" onClick={() => { resetForm(); setPage("خرید دان سبز"); }}>ثبت خرید دان</button>
                    <button type="button" onClick={() => { resetForm(); setPage("قیمت‌ها و تأمین‌کنندگان"); }}>بررسی قیمت‌ها</button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="pricing-source-list">
                    {priceSuggestion.lines.map((line: R) => (
                      <div key={line.bean}>
                        <span>{line.bean} · {f(line.pct)}٪</span>
                        <b>{fThousandToman(line.price.priceToman)} تومان</b>
                        <small>{line.price.sourceLabel}{line.price.date ? ` · ${toFaDate(line.price.date)}` : ""}</small>
                      </div>
                    ))}
                  </div>
                  <div className="pricing-calculation">
                    <div><span>میانگین وزنی دان سبز</span><b>{fThousandToman(priceSuggestion.weightedGreenToman)} تومان</b></div>
                    <div><span>بعد از افزودن ۱۲٪ افت رُست</span><b>{fThousandToman(priceSuggestion.roastAdjustedToman)} تومان</b></div>
                    <div><span>بعد از افزودن ۲۵٪ سود</span><b>{fThousandToman(priceSuggestion.suggestedToman)} تومان</b></div>
                  </div>
                  <MoneyInput
                    label="تعدیل شما روی پیشنهاد؛ مثبت یا منفی"
                    value={form.priceAdjustmentThousand == null || form.priceAdjustmentThousand === "" ? null : Number(form.priceAdjustmentThousand) * 1000}
                    onValueChange={(value) => setForm({ ...form, priceAdjustmentThousand: value == null ? "" : value / 1000 })}
                    unit="تومان"
                    example="50.000"
                    min={-1_000_000_000_000}
                    required={false}
                  />
                  <div className="pricing-confirm">
                    <div><span>قیمت نهایی پیشنهادی</span><strong>{fThousandToman(adjustedSuggestionToman)} تومان</strong></div>
                    <button
                      type="button"
                      disabled={adjustedSuggestionToman <= 0}
                      onClick={() => {
                        setForm({ ...form, price: Math.round(adjustedSuggestionToman / 1000) });
                        setMsg("قیمت پیشنهادی روی فیلد قیمت فروش قرار گرفت؛ برای ذخیره محصول، دکمه ذخیره را بزنید");
                      }}
                    >
                      تأیید و اعمال این قیمت
                    </button>
                  </div>
                  <p className="pricing-rule-note">محاسبه طبق روش درخواستی شماست: میانگین وزنی قیمت دان × ۱٫۱۲ × ۱٫۲۵. قیمت بدون تأیید شما ذخیره نمی‌شود.</p>
                </>
              )}
            </div>
          </>
        }
        save={() => {
          const name = String(form.name || "").trim();
          if (!name || !(+form.price > 0) || sum !== 100)
            return setMsg("نام، قیمت مثبت و فرمول ۱۰۰٪ الزامی است");
          if (isLikelyTomanEnteredAsThousand(form.price))
            return setMsg(thousandTomanHint);
          if (data.products.some((x: R) =>
            !(
              editing?.collection === "products" &&
              String(x.id) === editing.id
            ) && String(x.name).trim() === name,
          ))
            return setMsg("نام محصول تکراری است");
          const previousProduct = editing?.collection === "products"
              ? data.products.find((row: R) => String(row.id) === editing.id)
              : null,
            id =
              previousProduct?.id ||
              globalThis.crypto?.randomUUID?.() ||
              `${Date.now()}-${Math.random()}`,
            price = Math.round(+form.price * 1000),
            formula = draftFormula,
            product = {
              id,
              name,
              price,
              formula,
            },
            initialPrice = {
              id:
                globalThis.crypto?.randomUUID?.() ||
                `${Date.now()}-${Math.random()}-price`,
              productId: String(id),
              product: name,
              date: localIsoDate(),
              priceToman: price,
              recordedAt: new Date().toISOString(),
              source: "manual",
            };
          if (previousProduct) {
            for (const affectedBean of beans) {
              const produced = data.roasts
                  .filter((row: R) => row.bean === affectedBean)
                  .reduce((total: number, row: R) => total + (+row.input || 0) * 0.88, 0),
                consumed = data.mixes.reduce((total: number, mix: R) => {
                  const recipe = mix.formulaSnapshot ||
                    data.products.find((row: R) => row.name === mix.product)?.formula || [];
                  const pct = recipe.find((part: R) => part.bean === affectedBean)?.pct || 0;
                  return total + (+mix.kg || 0) * pct / 100;
                }, 0);
              if (consumed > produced + 1e-9)
                return setMsg(`فرمول قابل ذخیره نیست؛ موجودی رُست ${affectedBean} برای سوابق تولید قبلی کافی نیست.`);
            }
          }
          commitData((current: R) => ({
            ...current,
            products: previousProduct
              ? current.products.map((row: R) => String(row.id) === String(id) ? product : row)
              : [...current.products, product],
            mixes: previousProduct
              ? current.mixes.map((row: R) =>
                  row.product === previousProduct.name
                    ? {
                        ...row,
                        product: name,
                        formulaSnapshot: row.formulaSnapshot ||
                          (previousProduct.formula || []).map((part: R) => ({ ...part })),
                      }
                    : row,
                )
              : current.mixes,
            sales: previousProduct?.name !== name
              ? current.sales.map((row: R) => ({
                  ...row,
                  product: row.product === previousProduct?.name ? name : row.product,
                  items: getSaleItems(row).map((item: R) =>
                    item.product === previousProduct?.name ? { ...item, product: name } : item,
                  ),
                }))
              : current.sales,
            priceHistory: upsertDailyProductPrice(
              (current.priceHistory || []).map((row: R) =>
                String(row.productId) === String(id) || row.product === previousProduct?.name
                  ? { ...row, productId: String(id), product: name }
                  : row,
              ),
              initialPrice,
            ),
          }), { summary: previousProduct ? `محصول «${name}» و فرمول آن اصلاح شد` : `محصول «${name}» و فرمول آن ثبت شد` });
          setPcts([70, 20, 10, 0]);
          resetForm();
          setMsg("محصول و قیمت اولیه ذخیره شد");
        }}
        heads={["محصول", "قیمت", "فرمول محرمانه", "عملیات"]}
        rows={data.products.map((x: R) => [
          x.name,
          `${fThousandToman(x.price)} تومان`,
          x.formula.map((q: R) => `${q.bean} ${q.pct}٪`).join(" + "),
          <div className="row-actions" key={`${x.id}-actions`}>
            <button
              type="button"
              className="link"
              onClick={() => {
                setPcts([0, 1, 2, 3].map((index) => Number(x.formula[index]?.pct || 0)));
                startEdit("products", x, {
                  ...x,
                  price: Number(x.price || 0) / 1000,
                  ...Object.fromEntries([0, 1, 2, 3].map((index) => [`b${index}`, x.formula[index]?.bean || beans[index]])),
                });
              }}
            >ویرایش</button>
            <button
              type="button"
              className="link danger"
              onClick={() => {
              if (
                data.mixes.some((m: R) => m.product === x.name) ||
                data.sales.some((sale: R) => getSaleItems(sale).some((item: R) => item.product === x.name))
              )
                return setMsg("قابل حذف نیست؛ سابقه دارد");
              if (!confirm("محصول حذف شود؟")) return;
              const productIndex = data.products.findIndex((p: R) => String(p.id) === String(x.id)),
                deletedProduct = structuredClone(x),
                trashId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-trash`;
              commitData((current: R) => ({
                ...current,
                products: current.products.filter((p: R) => String(p.id) !== String(x.id)),
                trash: [...(current.trash || []), {
                  id: trashId,
                  collection: "products",
                  entityId: String(x.id),
                  entityLabel: x.name,
                  originalIndex: productIndex,
                  snapshot: deletedProduct,
                  deletedAt: new Date().toISOString(),
                  deletedBy: session?.user?.email || "سیستم",
                }],
              }), { summary: `محصول «${x.name}» حذف و به سطل بازیابی منتقل شد` });
              offerUndo(`محصول «${x.name}» حذف شد`, () =>
                commitData((current: R) => {
                  const products = [...current.products];
                  if (!products.some((p: R) => String(p.id) === String(deletedProduct.id)))
                    products.splice(Math.max(0, Math.min(productIndex, products.length)), 0, deletedProduct);
                  return { ...current, products, trash: (current.trash || []).filter((row: R) => row.id !== trashId) };
                }, { actionOverride: "restore", summary: `محصول «${x.name}» بازیابی شد` }),
              );
              setMsg("محصول حذف شد؛ تا ۳۰ ثانیه امکان بازگردانی دارید");
              }}
            >حذف</button>
          </div>,
        ])}
      />
    );
  }
  function PricesAndSuppliers() {
    const selectedProductId = String(form.priceProductId ?? ""),
      selectedProduct = data.products.find(
        (product: R) => String(product.id) === selectedProductId,
      ),
      priceDate = form.priceDate ?? localIsoDate(),
      priceValue =
        form.priceValue ??
        (selectedProduct?.price ? selectedProduct.price / 1000 : ""),
      stockTargetValue =
        form.stockTargetKg ?? selectedProduct?.stockTargetKg ?? "",
      pricedProducts = data.products.filter(
        (product: R) => Number(product.price) > 0,
      ),
      sourceById = new Map(
        (data.supplierSources || []).map((source: R) => [
          String(source.id),
          source,
        ]),
      ),
      latestQuoteBySourceBean = (data.supplierQuotes || []).reduce(
        (map: Map<string, R>, quote: R) => {
          const key = `${quote.sourceId}|${quote.bean || quote.item || ""}`,
            previous = map.get(key),
            timestamp = String(
              quote.observedAt || quote.fetchedAt || quote.observedDay || "",
            );
          if (
            !previous ||
            timestamp >
              String(
                previous.observedAt ||
                  previous.fetchedAt ||
                  previous.observedDay ||
                  "",
              )
          )
            map.set(key, quote);
          return map;
        },
        new Map<string, R>(),
      ),
      latestQuotes = [...latestQuoteBySourceBean.values()],
      quotedSourceIds = new Set(
        latestQuotes.map((quote: R) => String(quote.sourceId)),
      ),
      supplierRows = [
        ...latestQuotes.map((quote: R) => {
          const source = sourceById.get(String(quote.sourceId)) || {};
          return {
            id: quote.id,
            name: source.name || quote.sourceName || "—",
            contact:
              [
                source.contactName,
                ...(source.phones || []),
                source.phone || quote.phone,
                source.handle || quote.handle,
              ]
                .filter(Boolean)
                .join(" · ") || "—",
            link:
              quote.link ||
              source.publicLink ||
              source.website ||
              source.url ||
              quote.website ||
              "—",
            item: quote.product || quote.bean || quote.item || "—",
            price: Number(
              quote.priceTomanPerKg ?? quote.priceToman ?? quote.price,
            ),
            observedAt: quote.observedAt || "",
            fetchedAt: quote.fetchedAt || "",
            stale: quote.stale,
            unit: quote.unit || "—",
            unitUnconfirmed: Boolean(quote.unitUnconfirmed),
            confidence: quote.confidence || "",
            stage: quote.stage || "",
            outlier: Boolean(quote.outlier),
            deviationPercent: Number(quote.deviationPercent || 0),
            sourceStatus: source.sourceStatus || "active",
            fetchStatus: source.lastFetchStatus || "",
            fetchError: source.lastFetchError || "",
          };
        }),
        ...(data.supplierSources || [])
          .filter((source: R) => !quotedSourceIds.has(String(source.id)))
          .map((source: R) => ({
            id: `source-${source.id}`,
            name: source.name || "—",
            contact:
              [source.contactName, ...(source.phones || []), source.phone, source.handle]
                .filter(Boolean)
                .join(" · ") || "—",
            link: source.publicLink || source.website || source.url || "—",
            item: "—",
            price: 0,
            observedAt: "",
            fetchedAt: source.lastFetchedAt || "",
            stale: null,
            unit: "—",
            unitUnconfirmed: false,
            confidence: "",
            stage: "",
            outlier: false,
            deviationPercent: 0,
            sourceStatus: source.sourceStatus || "contact-only",
            fetchStatus: source.lastFetchStatus || "",
            fetchError: source.lastFetchError || "",
          })),
      ],
      sortedSupplierRows = sortSupplierRows(supplierRows, supplierSort),
      supplierColumns = [
        ["name", "تأمین‌کننده"],
        ["contact", "شماره / آیدی"],
        ["link", "لینک عمومی"],
        ["item", "محصول یا دانه"],
        ["price", "قیمت هر کیلو (تومان)"],
        ["observedAt", "تاریخ منبع"],
        ["fetchedAt", "تاریخ دریافت"],
        ["status", "وضعیت"],
      ],
      historyRows = [...(data.priceHistory || [])].sort((a: R, b: R) =>
        String(b.date || "").localeCompare(String(a.date || "")),
      );

    const toggleSupplierSort = (key: string) =>
      setSupplierSort((current) => ({
        key,
        direction:
          current.key === key && current.direction === "asc" ? "desc" : "asc",
      }));

    const savePrice = () => {
      const priceThousand = Number(priceValue),
        price = Math.round(priceThousand * 1000),
        stockTargetKg = Number(stockTargetValue),
        today = localIsoDate();
      if (isIsoDate(priceDate) && priceDate > today)
        return setMsg("تاریخ قیمت نمی‌تواند آینده باشد");
      if (isLikelyTomanEnteredAsThousand(priceThousand))
        return setMsg(thousandTomanHint);
      if (
        !selectedProduct ||
        !isIsoDate(priceDate) ||
        !(priceThousand > 0) ||
        (stockTargetValue !== "" && !(stockTargetKg > 0))
      )
        return setMsg("محصول، تاریخ معتبر و قیمت مثبت الزامی است");
      const productId = String(selectedProduct.id),
        previousHistory = data.priceHistory || [],
        existedToday = previousHistory.some(
          (row: R) =>
            String(row.date || "") === priceDate &&
            (String(row.productId ?? "") === productId ||
              (row.productId == null && row.product === selectedProduct.name)),
        ),
        record = {
          id:
            globalThis.crypto?.randomUUID?.() ||
            `${Date.now()}-${Math.random()}`,
          productId,
          product: selectedProduct.name,
          date: priceDate,
          priceToman: Math.round(price),
          recordedAt: new Date().toISOString(),
          source: "manual",
        },
        priceHistory = upsertDailyProductPrice(previousHistory, record),
        latestPrice = getEffectiveProductPrice(
          priceHistory,
          selectedProduct,
          price,
          today,
        ).price;
      commitData((current: R) => ({
        ...current,
        priceHistory,
        products: current.products.map((product: R) =>
          String(product.id) === productId
            ? {
                ...product,
                price: latestPrice,
                stockTargetKg: stockTargetValue === "" ? undefined : stockTargetKg,
              }
            : product,
        ),
      }), { summary: existedToday ? `قیمت روز «${selectedProduct.name}» اصلاح شد` : `قیمت روز «${selectedProduct.name}» ثبت شد` });
      setForm((current: R) => ({
        ...current,
        priceProductId: productId,
        priceDate,
        priceValue: String(latestPrice / 1000),
        stockTargetKg: stockTargetValue,
      }));
      setMsg(existedToday ? "قیمت همین روز ویرایش شد" : "قیمت جدید ثبت شد");
    };

    return (
      <>
        <div className="price-page-head">
          <div>
            <h2>لیست قیمت فروش</h2>
            <p>
              قیمت هر محصول روزانه ثبت می‌شود؛ ویرایش دوباره همان روز، رکورد همان
              روز را جایگزین می‌کند.
            </p>
          </div>
          <button
            type="button"
            disabled={!window.baharDesktop || priceSyncing}
            title={
              window.baharDesktop
                ? "دریافت امن قیمت از منابع فعال"
                : "همگام‌سازی آنلاین فقط در نسخه دسکتاپ فعال است"
            }
            onClick={() => void runSupplierSync(false)}
          >
            {priceSyncing ? "در حال بررسی منابع…" : "به‌روزرسانی قیمت منابع"}
          </button>
        </div>

        <div className="card form-card price-editor">
          <h2>ثبت یا ویرایش قیمت روز</h2>
          <p className="hint">
            برای اطلاعات قدیمی سابقه ساختگی ایجاد نمی‌شود؛ مقایسه پس از ثبت قیمت در
            روزهای مختلف فعال خواهد شد.
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              savePrice();
            }}
          >
            <JalaliDateInput
              label="تاریخ قیمت"
              value={priceDate}
              onChange={(value) =>
                setForm((current: R) => ({ ...current, priceDate: value }))
              }
            />
            <div className="product-field">
              <label>
                محصول
                <select
                  required
                  disabled={data.products.length === 0}
                  value={selectedProductId}
                  onChange={(event) => {
                    const id = event.target.value,
                      product = data.products.find(
                        (item: R) => String(item.id) === id,
                      );
                    setForm((current: R) => ({
                      ...current,
                      priceProductId: id,
                      priceValue: product?.price ? String(product.price / 1000) : "",
                      stockTargetKg: product?.stockTargetKg ? String(product.stockTargetKg) : "",
                    }));
                  }}
                >
                  <option value="" disabled>
                    {data.products.length ? "انتخاب محصول" : "هنوز محصولی تعریف نشده"}
                  </option>
                  {data.products.map((product: R) => (
                    <option key={product.id ?? product.name} value={String(product.id)}>
                      {product.name}
                    </option>
                  ))}
                </select>
              </label>
              {data.products.length === 0 && (
                <button type="button" className="product-create-shortcut" onClick={() => { resetForm(); setPage("محصولات و فرمول‌ها"); }}>
                  ابتدا محصول را تعریف کنید
                </button>
              )}
            </div>
            <MoneyInput
              label="قیمت فروش هر کیلو"
              value={priceValue === "" ? null : Number(priceValue) * 1000}
              onValueChange={(value) =>
                setForm((current: R) => ({ ...current, priceValue: value == null ? "" : value / 1000 }))
              }
              unit="تومان"
              example="1.250.000"
              min={1}
              maxFractionDigits={0}
            />
            <label>
              هدف موجودی (کیلو، اختیاری)
              <input
                type="number"
                min="0.001"
                step="any"
                value={stockTargetValue}
                onChange={(event) =>
                  setForm((current: R) => ({
                    ...current,
                    stockTargetKg: event.target.value,
                  }))
                }
              />
            </label>
            <button disabled={!selectedProduct}>ثبت قیمت</button>
          </form>
        </div>

        {pricedProducts.length > 0 ? (
          <Card title="قیمت جاری و وضعیت موجودی">
            <div className="price-grid">
              {pricedProducts.map((product: R) => (
                <PriceCard
                  key={product.id ?? product.name}
                  product={product}
                  stock={reconstructProductStock(data, product)}
                  comparison={getProductPriceComparison(
                    data.priceHistory,
                    product,
                    Number(product.price),
                    localIsoDate(),
                  )}
                />
              ))}
            </div>
          </Card>
        ) : (
          <div className="notice">هنوز هیچ محصول دارای قیمت فروش نیست.</div>
        )}

        <div className="card table supplier-table">
          <div className="supplier-title">
            <div>
              <h2>قیمت تأمین‌کنندگان</h2>
              <p>
                منابع فعال روزی یک‌بار در نسخه دسکتاپ بررسی می‌شوند. قیمت‌های رصدشده
                فقط برای مقایسه‌اند و خرید، قیمت فروش یا بهای تمام‌شده را خودکار تغییر
                نمی‌دهند.
                {data.settings.lastSupplierSyncAttemptAt && (
                  <> · آخرین بررسی: {toFaDate(String(data.settings.lastSupplierSyncAttemptAt).slice(0, 10))}</>
                )}
              </p>
            </div>
            <span>{window.baharDesktop ? "دسکتاپ آنلاین" : "مرورگر آفلاین"}</span>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {supplierColumns.map(([key, label]) => {
                    const active = supplierSort.key === key;
                    return (
                      <th
                        key={key}
                        aria-sort={
                          active
                            ? supplierSort.direction === "asc"
                              ? "ascending"
                              : "descending"
                            : "none"
                        }
                      >
                        <button
                          type="button"
                          className={`sort-head${active ? " active" : ""}`}
                          onClick={() => toggleSupplierSort(key)}
                          title={`${label}؛ مرتب‌سازی ${
                            active && supplierSort.direction === "asc"
                              ? "از بیشتر به کمتر"
                              : "از کمتر به بیشتر"
                          }`}
                        >
                          <span>{label}</span>
                          <i aria-hidden="true">
                            {active
                              ? supplierSort.direction === "asc"
                                ? "▲"
                                : "▼"
                              : "↕"}
                          </i>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sortedSupplierRows.length > 0 ? (
                  sortedSupplierRows.map((row: R) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      <td dir="ltr">{row.contact}</td>
                      <td dir="ltr" className="source-link" title={row.link}>
                        {row.link}
                      </td>
                      <td>{row.item}</td>
                      <td>
                        {row.price > 0
                          ? `${row.unitUnconfirmed ? "≈ " : ""}${fThousandToman(row.price)} تومان`
                          : "—"}
                      </td>
                      <td title={row.observedAt || ""}>
                        {row.observedAt
                          ? toFaDate(String(row.observedAt).slice(0, 10))
                          : "تاریخ منبع ندارد"}
                      </td>
                      <td title={row.fetchedAt || ""}>
                        {row.fetchedAt
                          ? toFaDate(String(row.fetchedAt).slice(0, 10))
                          : "—"}
                      </td>
                      <td>
                        <div className="supplier-flags">
                          {row.sourceStatus.includes("contact-only") && (
                            <b className="neutral">فقط تماس</b>
                          )}
                          {row.fetchStatus === "error" && (
                            <b className="bad">
                              خطای دریافت{row.fetchError ? `: ${supplierFetchErrorFa(row.fetchError)}` : ""}
                            </b>
                          )}
                          {row.price > 0 && (
                            <b className={row.stale === true ? "warn" : "good"}>
                              {row.stale === true
                                ? "قدیمی"
                                : row.stale === false
                                  ? "به‌روز"
                                  : "تازگی نامشخص"}
                            </b>
                          )}
                          {row.unitUnconfirmed && (
                            <b className="warn">واحد نیازمند تأیید</b>
                          )}
                          {row.confidence === "review" && (
                            <b className="warn">نیازمند بررسی منبع</b>
                          )}
                          {row.stage === "green" && (
                            <b className="neutral">دان سبز</b>
                          )}
                          {row.price > 0 && !row.unitUnconfirmed && (
                            <b className="neutral">تومان/کیلو</b>
                          )}
                          {row.outlier && (
                            <b className="bad">
                              اختلاف {f(row.deviationPercent)}٪ · نیاز به استعلام
                            </b>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={8} className="empty-row">
                      در مرورگر دریافت آنلاین غیرفعال است؛ نسخه دسکتاپ را باز کنید.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {historyRows.length > 0 && (
          <div className="card table price-history-table">
            <h2>سابقه قیمت‌های ثبت‌شده</h2>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>تاریخ</th>
                    <th>محصول</th>
                    <th>قیمت هر کیلو (تومان)</th>
                    <th>روش ثبت</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {historyRows.map((row: R) => (
                    <tr key={row.id ?? `${row.productId}-${row.date}`}>
                      <td>{toFaDate(row.date)}</td>
                      <td>
                        {row.product ||
                          data.products.find(
                            (product: R) =>
                              String(product.id) === String(row.productId),
                          )?.name ||
                          "—"}
                      </td>
                      <td>
                        {fThousandToman(Number(row.priceToman ?? row.price))} تومان
                      </td>
                      <td>{row.source === "online" ? "آنلاین" : "دستی"}</td>
                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="link"
                            onClick={() => {
                              setForm({
                                ...freshForm(),
                                priceProductId: String(row.productId || data.products.find((product: R) => product.name === row.product)?.id || ""),
                                priceDate: row.date,
                                priceValue: Number(row.priceToman ?? row.price) / 1000,
                              });
                              window.scrollTo({ top: 0, behavior: "smooth" });
                              setMsg("قیمت را اصلاح و ثبت کنید؛ رکورد همان روز جایگزین می‌شود");
                            }}
                          >ویرایش</button>
                          <button
                            type="button"
                            className="link danger"
                            onClick={() => {
                              if (!confirm("این سابقه قیمت حذف شود؟ قیمت جاری محصول از آخرین سابقه باقی‌مانده محاسبه می‌شود.")) return;
                              const product = data.products.find(
                                  (item: R) => String(item.id) === String(row.productId) || item.name === row.product,
                                ),
                                deletedPrice = structuredClone(row),
                                remaining = (data.priceHistory || []).filter((item: R) => item !== row),
                                nextPrice = product
                                  ? getEffectiveProductPrice(remaining, product, 0, localIsoDate()).price
                                  : 0,
                                trashId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-trash`;
                              commitData((current: R) => ({
                                ...current,
                                priceHistory: remaining,
                                products: current.products.map((item: R) =>
                                  product && String(item.id) === String(product.id)
                                    ? { ...item, price: nextPrice }
                                    : item,
                                ),
                                trash: [...(current.trash || []), {
                                  id: trashId,
                                  collection: "priceHistory",
                                  entityId: String(row.id || `${row.productId}-${row.date}`),
                                  entityLabel: `قیمت ${row.product || "محصول"} در ${row.date}`,
                                  originalIndex: (data.priceHistory || []).indexOf(row),
                                  snapshot: deletedPrice,
                                  deletedAt: new Date().toISOString(),
                                  deletedBy: session?.user?.email || "سیستم",
                                }],
                              }), { summary: `سابقه قیمت «${row.product || "محصول"}» حذف شد` });
                              offerUndo("سابقه قیمت حذف شد", () =>
                                commitData((current: R) => {
                                  const exists = (current.priceHistory || []).some((item: R) =>
                                      deletedPrice.id != null
                                        ? String(item.id) === String(deletedPrice.id)
                                        : String(item.productId ?? item.product) === String(deletedPrice.productId ?? deletedPrice.product) && item.date === deletedPrice.date,
                                    ),
                                    priceHistory = exists
                                      ? current.priceHistory || []
                                      : [...(current.priceHistory || []), deletedPrice],
                                    currentProduct = current.products.find((item: R) =>
                                      String(item.id) === String(deletedPrice.productId) || item.name === deletedPrice.product,
                                    ),
                                    restoredPrice = currentProduct
                                      ? getEffectiveProductPrice(priceHistory, currentProduct, currentProduct.price, localIsoDate()).price
                                      : 0;
                                  return {
                                    ...current,
                                    priceHistory,
                                    trash: (current.trash || []).filter((item: R) => item.id !== trashId),
                                    products: current.products.map((item: R) =>
                                      currentProduct && String(item.id) === String(currentProduct.id)
                                        ? { ...item, price: restoredPrice }
                                        : item,
                                    ),
                                  };
                                }, { actionOverride: "restore", summary: `سابقه قیمت «${row.product || "محصول"}» بازیابی شد` }),
                              );
                              setMsg("سابقه قیمت حذف شد؛ تا ۳۰ ثانیه امکان بازگردانی دارید");
                            }}
                          >حذف</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </>
    );
  }
  function PaymentAccountsLedger() {
    const allLedger = buildPaymentLedger(data, { to: currentAccountingDate }),
      monthLedger = buildPaymentLedger(data, {
        from: expenseSummary.bounds.month.from,
        to: currentAccountingDate,
      }),
      rangedLedger = buildPaymentLedger(data, {
        from: paymentLedgerFilter.from || undefined,
        to: paymentLedgerFilter.to && paymentLedgerFilter.to < currentAccountingDate
          ? paymentLedgerFilter.to
          : currentAccountingDate,
      }),
      visibleRows = rangedLedger.rows.filter((row: R) =>
        (paymentLedgerFilter.destination === "all" || row.paymentAccountId === paymentLedgerFilter.destination) &&
        (paymentLedgerFilter.method === "all" || row.method === paymentLedgerFilter.method) &&
        (paymentLedgerFilter.customer === "all" || row.customer === paymentLedgerFilter.customer),
      ),
      accountCards = allLedger.destinations.filter((destination: R) => destination.type !== "unassigned"),
      methods = [...new Set(allLedger.rows.map((row: R) => row.method))],
      customers = [...new Set(allLedger.rows.map((row: R) => row.customer))],
      saleById = new Map(data.sales.map((sale: R) => [String(sale.id), sale]));
    return (
      <>
        <div className="analytics-head account-ledger-head">
          <div>
            <span className="section-kicker">مرکز تطبیق دریافت‌ها</span>
            <h2>گردش حساب‌ها و صندوق</h2>
            <p>جمع و ریز هر واریزی بر اساس حساب مقصد، مشتری، فاکتور، روش و کد پیگیری.</p>
          </div>
          <button type="button" onClick={() => { resetForm(); setPage("دریافت‌ها"); }}>＋ ثبت دریافت جدید</button>
        </div>

        <div className="debt-kpis payment-ledger-kpis">
          <KpiCard label="کل دریافت ثبت‌شده" value={moneyThousandLabel(allLedger.total)} />
          <KpiCard label="واریز به حساب‌های بانکی" value={moneyThousandLabel(allLedger.totalBank)} tone="success" />
          <KpiCard label="دریافت نقدی" value={moneyThousandLabel(allLedger.totalCash)} />
          <KpiCard label="نیازمند تعیین حساب" value={moneyThousandLabel(allLedger.totalUnassigned)} tone={allLedger.totalUnassigned > 0 ? "warning" : "success"} />
        </div>

        {allLedger.totalUnassigned > 0 && (
          <div className="debt-reminder" role="status">
            <b>نیاز به تکمیل</b>
            <span>بعضی دریافت‌های قدیمی یا چک‌های وصول‌شده حساب مقصد ندارند. از جدول پایین روی «تکمیل» بزنید.</span>
          </div>
        )}

        {allLedger.anomalies.length > 0 && (
          <div className="debt-reminder" role="alert">
            <b>دریافت نیازمند اصلاح</b>
            <span>{f(allLedger.anomalies.length)} رکورد تاریخ معتبر یا شناسه یکتا ندارد و در جمع حساب‌ها منظور نشده است.</span>
            <button type="button" onClick={() => setPage(allLedger.anomalies[0]?.source === "check" ? "چک‌ها" : "دریافت‌ها")}>بررسی رکوردها</button>
          </div>
        )}

        <div className="payment-account-grid">
          {accountCards.map((destination: R) => {
            const lifetime = allLedger.totalsByDestination[destination.id],
              month = monthLedger.totalsByDestination[destination.id];
            return (
              <article key={destination.id} className={`payment-account-summary ${destination.type}`}>
                <span>{destination.type === "cash" ? "صندوق" : "حساب مقصد"}</span>
                <h3>{destination.label}</h3>
                <strong>{moneyThousandLabel(lifetime?.amount || 0)}</strong>
                <p>ماه جاری: <b>{moneyThousandLabel(month?.amount || 0)}</b></p>
                <small>{f(lifetime?.count || 0)} تراکنش · آخرین واریز {lifetime?.lastDate ? toFaDate(lifetime.lastDate) : "—"}</small>
              </article>
            );
          })}
        </div>

        <div className="card payment-ledger-filters">
          <label>حساب مقصد<select value={paymentLedgerFilter.destination} onChange={(event) => setPaymentLedgerFilter({ ...paymentLedgerFilter, destination: event.target.value })}><option value="all">همه حساب‌ها و صندوق</option>{allLedger.destinations.map((destination: R) => <option key={destination.id} value={destination.id}>{destination.label}</option>)}</select></label>
          <label>روش پرداخت<select value={paymentLedgerFilter.method} onChange={(event) => setPaymentLedgerFilter({ ...paymentLedgerFilter, method: event.target.value })}><option value="all">همه روش‌ها</option>{methods.map((method: any) => <option key={method}>{method}</option>)}</select></label>
          <label>مشتری<select value={paymentLedgerFilter.customer} onChange={(event) => setPaymentLedgerFilter({ ...paymentLedgerFilter, customer: event.target.value })}><option value="all">همه مشتریان</option>{customers.map((customer: any) => <option key={customer}>{customer}</option>)}</select></label>
          <JalaliDateInput label="از تاریخ" value={paymentLedgerFilter.from || ""} onChange={(value) => setPaymentLedgerFilter({ ...paymentLedgerFilter, from: value })} />
          <JalaliDateInput label="تا تاریخ" value={paymentLedgerFilter.to || ""} onChange={(value) => setPaymentLedgerFilter({ ...paymentLedgerFilter, to: value })} />
          <button type="button" className="secondary" onClick={() => setPaymentLedgerFilter({ destination: "all", method: "all", customer: "all", from: "", to: "" })}>پاک‌کردن فیلترها</button>
        </div>

        <div className="card table">
          <div className="table-heading"><h2>ریز واریزی‌ها</h2><p>{f(visibleRows.length)} تراکنش · جمع فیلترشده {moneyThousandLabel(visibleRows.reduce((sum: number, row: R) => sum + row.amount, 0))}</p></div>
          <div className="scroll"><table><thead><tr><th>تاریخ</th><th>واریزکننده / مشتری</th><th>فاکتور</th><th>حساب مقصد</th><th>روش</th><th>کد پیگیری</th><th>مبلغ</th><th>توضیحات</th><th>عملیات</th></tr></thead><tbody>
            {visibleRows.length ? visibleRows.map((row: R) => {
              const sale = row.saleId != null ? saleById.get(String(row.saleId)) : null;
              return <tr key={`${row.source}-${row.id}`}><td>{toFaDate(row.date)}</td><td>{row.customer}</td><td>{sale ? getInvoiceNumber(sale) : row.saleId ? `فاکتور ${row.saleId}` : "علی‌الحساب / خودکار"}</td><td>{row.paymentAccountLabel}</td><td>{row.method}</td><td>{row.trackingRef || "—"}</td><td>{moneyThousandLabel(row.amount)}</td><td>{row.note || "—"}</td><td><button type="button" className="link" onClick={() => { startEdit(row.source === "receipt" ? "receipts" : "checks", row.raw, row.raw); setPage(row.source === "receipt" ? "دریافت‌ها" : "چک‌ها"); }}>{row.paymentAccountId === UNASSIGNED_DESTINATION_ID ? "تکمیل" : "ویرایش"}</button></td></tr>;
            }) : <tr><td className="empty-row" colSpan={9}>تراکنشی مطابق فیلترها پیدا نشد.</td></tr>}
          </tbody></table></div>
        </div>
      </>
    );
  }

  function Sales() {
    const editingSale =
        editing?.collection === "sales"
          ? data.sales.find((sale: R) => String(sale.id) === editing.id)
          : null,
      requestedCustomerId = String(form.customerId || "").trim(),
      namedCustomers = form.customer
        ? data.customers.filter((row: R) => row.name === form.customer)
        : [],
      customer =
        data.customers.find((row: R) => String(row.id) === requestedCustomerId) ||
        (namedCustomers.length === 1 ? namedCustomers[0] : null) ||
        (!form.customer && !requestedCustomerId ? data.customers[0] : null),
      customerId = customer?.id != null ? String(customer.id) : "",
      customerName = customer?.name || form.customer || "",
      address = form.address || customer?.addresses?.[0] || "",
      shippingPayer = form.shippingPayer || "با قهوه بحار",
      shippingCost = Math.max(+form.shippingCost || 0, 0),
      dueDate =
        form.dueDate ||
        isoAddDays(form.date || localIsoDate(), Number(data.settings.reminder || 7)),
      normalizedItems = saleItems.map((item: R) => {
        const product = data.products.find((row: R) => row.name === item.product),
          kg = Math.max(Number(item.kg) || 0, 0),
          pricePerKg = Math.max(Number(product?.price) || 0, 0),
          costing = estimateCogsPerKgDetailed(data, item.product, {
            asOf: form.date || localIsoDate(),
            formula: product?.formula,
          });
        return {
          ...item,
          product: item.product || "",
          roastLevel: item.roastLevel || roastLevels[0],
          kg,
          pricePerKg,
          productTotal: kg * pricePerKg / 1e6,
          cogsTotal: kg * costing.costPerKg,
          cogsPerKg: costing.costPerKg,
          cogsComplete: costing.complete,
          cogsVersion: costing.complete ? 2 : 1,
          cogsMissingBeans: costing.missingBeans,
          formulaSnapshot: (product?.formula || []).map((part: R) => ({ ...part })),
          roastYield: 0.88,
          roastCostFactor: 1.12,
        };
      }),
      productTotal = normalizedItems.reduce((sum: number, item: R) => sum + item.productTotal, 0),
      totalKg = normalizedItems.reduce((sum: number, item: R) => sum + item.kg, 0),
      customerShipping = shippingPayer === "با مشتری" ? shippingCost : 0,
      listTotal = productTotal + customerShipping,
      hasFinalTotalOverride = form.finalTotal !== "" && form.finalTotal != null,
      total = hasFinalTotalOverride ? Number(form.finalTotal) : listTotal,
      discountAmount = Math.max(listTotal - (Number.isFinite(total) ? total : 0), 0),
      netProductBudget = Math.max((Number.isFinite(total) ? total : 0) - customerShipping, 0),
      netRatio = productTotal > 0 ? Math.min(netProductBudget / productTotal, 1) : 0,
      pricedItems = normalizedItems.map((item: R) => ({
        ...item,
        netProductTotal: item.productTotal * netRatio,
      })),
      requestedByProduct = normalizedItems.reduce((map: R, item: R) => {
        map[item.product] = (map[item.product] || 0) + item.kg;
        return map;
      }, {}),
      editingByProduct = getSaleItems(editingSale || {}).reduce((map: R, item: R) => {
        map[item.product] = (map[item.product] || 0) + item.kg;
        return map;
      }, {}),
      inventoryOk = Object.entries(requestedByProduct).every(
        ([product, requested]: any) => (C.final[product] || 0) + (editingByProduct[product] || 0) + 1e-9 >= requested,
      ),
      ok =
        isIsoDate(form.date) &&
        isIsoDate(dueDate) &&
        normalizedItems.length > 0 &&
        normalizedItems.every((item: R) => item.product && item.kg > 0 && item.pricePerKg > 0) &&
        normalizedItems.every((item: R) => item.cogsComplete) &&
        productTotal > 0 &&
        Number.isFinite(total) &&
        total >= 0 &&
        total <= listTotal + 1e-9 &&
        Boolean(customerId && customerName) &&
        inventoryOk;
    return (
      <Crud
        title="فاکتور فروش چندمحصولی"
        editing={editing?.collection === "sales"}
        cancel={resetForm}
        note={
          !inventoryOk
            ? "موجودی یکی از محصولات برای این فاکتور کافی نیست."
            : normalizedItems.some((item: R) => item.product && !item.cogsComplete)
              ? `بهای تمام‌شده ناقص است؛ خرید واقعی این دان‌ها ثبت نشده: ${[...new Set(normalizedItems.flatMap((item: R) => item.cogsMissingBeans || []))].join("، ")}`
            : "هر تعداد محصول لازم است اضافه کنید؛ فرمول محرمانه در فاکتور نمایش داده نمی‌شود."
        }
        fields={
          <>
            {inp("date", "تاریخ", "date")}
            <JalaliDateInput
              label="سررسید پرداخت"
              value={dueDate}
              onChange={(value) => setForm({ ...form, dueDate: value })}
            />
            <label>
              مشتری
              <select
                value={customerId}
                onChange={(event) => {
                  const selectedCustomer = data.customers.find(
                    (row: R) => String(row.id) === event.target.value,
                  );
                  setForm({
                    ...form,
                    customerId: selectedCustomer?.id ?? null,
                    customer: selectedCustomer?.name || "",
                    address: selectedCustomer?.addresses?.[0] || "",
                  });
                }}
              >
                {!customerId && <option value="">مشتری معتبر را انتخاب کنید</option>}
                {data.customers.map((row: R) => <option key={row.id} value={String(row.id)}>{row.name}</option>)}
              </select>
            </label>
            {customer?.addresses?.length > 0 &&
              sel("address", "نشانی تحویل", customer.addresses)}
            {sel("shippingPayer", "هزینه ارسال", [
              "با قهوه بحار",
              "با مشتری",
            ])}
            <MoneyInput
              label="مبلغ ارسال"
              value={form.shippingCost == null ? null : Number(form.shippingCost) * 1_000_000}
              onValueChange={(value) => setForm({ ...form, shippingCost: value == null ? null : value / 1_000_000 })}
              unit="تومان"
              example="1.500.000"
              required={false}
            />
            <div className="invoice-lines-editor full-field">
              <div className="invoice-lines-head">
                <div><span className="section-kicker">اقلام فاکتور</span><h3>محصولات این سفارش</h3></div>
                <button type="button" onClick={() => setSaleItems([...saleItems, freshSaleItem()])}>＋ افزودن محصول</button>
              </div>
              {saleItems.map((item: R, index: number) => {
                const calculated = normalizedItems[index] || {}, stock = C.final[item.product] || 0;
                return (
                  <div className="invoice-line-card" key={item.id || index}>
                    <b className="invoice-line-number">ردیف {f(index + 1)}</b>
                    <label>محصول<select required value={item.product || ""} onChange={(event) => setSaleItems(saleItems.map((row: R, rowIndex: number) => rowIndex === index ? { ...row, product: event.target.value } : row))}><option value="" disabled>{data.products.length ? "انتخاب محصول" : "ابتدا محصول تعریف کنید"}</option>{data.products.map((product: R) => <option key={product.id ?? product.name}>{product.name}</option>)}</select></label>
                    <label>درجه رُست<select value={item.roastLevel || roastLevels[0]} onChange={(event) => setSaleItems(saleItems.map((row: R, rowIndex: number) => rowIndex === index ? { ...row, roastLevel: event.target.value } : row))}>{roastLevels.map((level) => <option key={level}>{level}</option>)}</select></label>
                    <label>وزن (کیلو)<input required type="number" min="0.001" step="any" value={item.kg ?? ""} onChange={(event) => setSaleItems(saleItems.map((row: R, rowIndex: number) => rowIndex === index ? { ...row, kg: event.target.value } : row))} /></label>
                    <label>قیمت هر کیلو<input readOnly value={`${fThousandToman(calculated.pricePerKg || 0)} تومان`} /></label>
                    <label>مبلغ ردیف<input readOnly value={moneyThousandLabel(calculated.productTotal || 0)} /></label>
                    <small className={(Number(item.kg) || 0) > stock + (editingByProduct[item.product] || 0) ? "stock-error" : ""}>موجودی فعلی: {f(stock)} کیلو</small>
                    <button type="button" className="remove-line" disabled={saleItems.length === 1} onClick={() => {
                      const deletedLine = structuredClone(item);
                      setSaleItems(saleItems.filter((_: R, rowIndex: number) => rowIndex !== index));
                      offerUndo("ردیف فاکتور حذف شد", () =>
                        setSaleItems((current: R[]) => {
                          if (current.some((row: R) => String(row.id) === String(deletedLine.id)))
                            return current;
                          const restored = [...current];
                          restored.splice(Math.max(0, Math.min(index, restored.length)), 0, deletedLine);
                          return restored;
                        }),
                      );
                    }}>حذف ردیف</button>
                  </div>
                );
              })}
              {data.products.length === 0 && <button type="button" className="product-create-shortcut" onClick={() => { resetForm(); setPage("محصولات و فرمول‌ها"); }}>ابتدا محصول را تعریف کنید</button>}
              <div className="invoice-live-total"><span>{f(totalKg)} کیلو · {f(normalizedItems.length)} ردیف · قبل از تخفیف {moneyThousandLabel(listTotal)}</span><strong>{moneyThousandLabel(total)}</strong></div>
            </div>
            <div className="invoice-adjustment full-field">
              <div>
                <span className="section-kicker">تسویه و توضیحات</span>
                <h3>مبلغ نهایی فاکتور</h3>
                <p>این مبلغ مبنای بدهی مشتری، سود و گزارش‌هاست.</p>
              </div>
              <MoneyInput
                label="مبلغ نهایی قابل پرداخت پس از تخفیف"
                value={(hasFinalTotalOverride ? total : listTotal) * 1_000_000}
                onValueChange={(value) => setForm({
                  ...form,
                  finalTotal: value == null ? null : value / 1_000_000,
                })}
                unit="تومان"
                example="40.000.000"
              />
              <button
                type="button"
                className="secondary"
                onClick={() => setForm({ ...form, finalTotal: null })}
              >حذف تخفیف و محاسبه خودکار</button>
              {total > listTotal + 1e-9 && <small className="bad">مبلغ نهایی نمی‌تواند از جمع قبل از تخفیف بیشتر باشد.</small>}
              {discountAmount > 0 && <strong className="invoice-discount-preview">تخفیف: {moneyThousandLabel(discountAmount)}</strong>}
              <label className="full-field">
                یادداشت روی فاکتور
                <textarea
                  value={form.invoiceNote || ""}
                  onChange={(event) => setForm({ ...form, invoiceNote: event.target.value })}
                  placeholder="مثلاً تخفیف همکاری، شرایط تحویل یا هر نکته‌ای که باید روی فاکتور دیده شود"
                />
              </label>
            </div>
          </>
        }
        save={() => {
          if (!Number.isFinite(total) || total < 0 || total > listTotal + 1e-9)
            return setMsg("مبلغ نهایی باید صفر یا بیشتر و حداکثر برابر جمع قبل از تخفیف باشد");
          if (!ok)
            return setMsg(
              normalizedItems.some((item: R) => item.product && !item.cogsComplete)
                ? `فروش ثبت نشد: ابتدا خرید واقعی همه دان‌های فرمول را ثبت کنید (${[...new Set(normalizedItems.flatMap((item: R) => item.cogsMissingBeans || []))].join("، ")})`
                : "فروش ثبت نشد: تاریخ شمسی معتبر، مقدار مثبت و موجودی کافی لازم است",
            );
          const previousSale = editingSale
              ? data.sales.find((row: R) => String(row.id) === String(editingSale.id))
              : null,
            oldLock = previousSale ? closedPeriodForDate(previousSale.date) : null,
            newLock = closedPeriodForDate(form.date);
          if (oldLock || newLock) {
            const lock = oldLock || newLock;
            return setMsg(`ذخیره فاکتور روی ماه بسته‌شده ${lock.periodLabel || lock.periodKey} اثر می‌گذارد؛ ابتدا ماه را با ثبت دلیل باز کنید.`);
          }
          const saleId =
              editingSale?.id ||
              globalThis.crypto?.randomUUID?.() ||
              `${Date.now()}-${Math.random()}`,
            sale = {
              id: saleId,
              date: form.date,
              dueDate,
              items: pricedItems,
              product: normalizedItems.length === 1 ? normalizedItems[0].product : `${normalizedItems.length} قلم محصول`,
              customer: customerName,
              customerId: customer?.id ?? null,
              address,
              roastLevel: normalizedItems.length === 1 ? normalizedItems[0].roastLevel : "ترکیبی",
              shippingPayer,
              shippingCost,
              kg: totalKg,
              productTotal,
              listTotal,
              discountAmount,
              total,
              invoiceNote: String(form.invoiceNote || "").trim(),
              pricePerKg: normalizedItems.length === 1 ? normalizedItems[0].pricePerKg : 0,
              cogsTotal: normalizedItems.reduce((sum: number, item: R) => sum + item.cogsTotal, 0),
              cogsComplete: normalizedItems.every((item: R) => item.cogsComplete),
              cogsVersion: 2,
              cogsMissingBeans: [],
            },
            shippingExpense =
              shippingPayer === "با قهوه بحار" && shippingCost > 0
                ? {
                    id:
                      globalThis.crypto?.randomUUID?.() ||
                      `${Date.now()}-${Math.random()}-shipping`,
                    date: form.date,
                    title: `ارسال سفارش ${customerName}`,
                    amount: shippingCost,
                    saleId,
                    category: EXPENSE_CATEGORIES.SHIPPING,
                  }
                : null;
          commitData((current: R) => {
            const sales = editingSale
                ? current.sales.map((row: R) => String(row.id) === String(saleId) ? sale : row)
                : [...current.sales, sale],
              existingShipping = current.expenses.find((row: R) => String(row.saleId) === String(saleId)),
              expensesWithoutShipping = current.expenses.filter(
                (row: R) => String(row.saleId) !== String(saleId),
              ),
              expenses = shippingExpense
                ? [...expensesWithoutShipping, { ...shippingExpense, id: existingShipping?.id || shippingExpense.id }]
                : expensesWithoutShipping;
            return { ...current, sales, expenses };
          }, { summary: editingSale ? `فاکتور ${getInvoiceNumber(sale)} اصلاح شد` : `فاکتور ${getInvoiceNumber(sale)} ثبت شد` });
          resetForm();
          setMsg("فروش و فاکتور ذخیره شد");
        }}
        heads={["تاریخ", "سررسید", "مشتری", "اقلام", "وزن کل", "مبلغ (تومان)", "فاکتور", "عملیات"]}
        rows={data.sales.map((x: R) => [
          toFaDate(x.date),
          x.dueDate ? toFaDate(x.dueDate) : "—",
          x.customer,
          getSaleItems(x).map((item: R) => `${item.product} (${f(item.kg)}kg)`).join(" + "),
          f(getSaleItems(x).reduce((sum: number, item: R) => sum + item.kg, 0)),
          fMoneyThousand(rowTotalMillion(x)),
          <button className="link" key={x.id} onClick={() => invoice(x)}>
            مشاهده / اشتراک
          </button>,
          <div className="row-actions" key={`${x.id}-actions`}>
            <button type="button" className="link" onClick={() => startEdit("sales", x, x)}>ویرایش</button>
            <button
              type="button"
              className="link danger"
              onClick={() => {
                removeRecord(
                  "sales",
                  x,
                  "این فاکتور حذف شود؟ موجودی، مطالبات و سود تغییر می‌کند. دریافت مرتبط به اعتبار مشتری تبدیل می‌شود؛ هزینه ارسالِ ثبت‌شده را در صورت نیاز جداگانه اصلاح کنید.",
                );
              }}
            >حذف</button>
          </div>,
        ])}
      />
    );
  }
  function invoice(x: R) {
    setSelectedInvoice(x);
  }
  function Settings() {
    const paymentAccounts = getPaymentAccounts(data.settings),
      setPaymentAccounts = (accounts: R[]) =>
        commitData((current: R) => ({
          ...current,
          settings: withPaymentAccounts(current.settings, accounts),
        }), { summary: "اطلاعات حساب‌های بانکی اصلاح شد" }),
      updatePaymentAccount = (index: number, key: string, value: any) =>
        setPaymentAccounts(paymentAccounts.map((account: R, accountIndex: number) =>
          accountIndex === index ? { ...account, [key]: value } : account,
        )),
      set = (k: string, v: any) =>
        commitData((current: R) => ({ ...current, settings: { ...current.settings, [k]: v } })),
      keys: any = [
        ["businessFa", "نام فارسی"],
        ["businessEn", "نام انگلیسی"],
        ["address", "آدرس"],
        ["phone1", "تلفن ۱"],
        ["phone2", "تلفن ۲"],
        ["thanks", "متن تشکر"],
      ],
      numbers: any = [
        ["split", "سهم کاوه از سود قابل تقسیم (%)"],
        ["reminder", "یادآوری چک (روز)"],
      ],
      downloadBackup = (snapshot: R, suffix = "manual") => {
        const url = URL.createObjectURL(
            new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" }),
          ),
          anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `bahar-backup-${localIsoDate()}-${suffix}.json`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      restore = (file: File) => {
        const r = new FileReader();
        r.onload = () => {
          try {
            const x = JSON.parse(String(r.result)),
              required = [
                "purchases",
                "roasts",
                "products",
                "mixes",
                "sales",
                "receipts",
                "checks",
                "expenses",
              ];
            if (!x?.settings || !required.every((k) => Array.isArray(x[k])))
              throw new Error();
            if (!confirm("بازیابی، داده فعلی فضای مشترک را جایگزین می‌کند. ابتدا یک بکاپ خودکار دانلود شود و سپس ادامه دهیم؟"))
              return setMsg("بازیابی لغو شد؛ داده فعلی تغییری نکرد");
            downloadBackup(data, "pre-restore");
            commitData((current: R) => {
              const restored = migrate(x),
                logs = [...(current.auditLog || []), ...(restored.auditLog || [])],
                auditLog = [...new Map(logs.map((row: R) => [String(row.id), row])).values()];
              return { ...restored, auditLog };
            }, {
              source: "backup_restore",
              summary: "بکاپ JSON پس از تهیه نسخه قبل از بازیابی، روی فضای کاری اعمال شد",
              preserveIncomingAudit: true,
              bulkSummaryOnly: true,
            });
            setMsg("بکاپ با موفقیت بازیابی شد");
          } catch {
            setMsg("فایل JSON معتبر نیست؛ داده فعلی تغییری نکرد");
          }
        };
        r.readAsText(file);
      };
    return (
      <Card title="تنظیمات و بکاپ فضای مشترک">
        <div className="settings">
          {keys.map(([k, l]: string[]) => (
            <label key={k}>
              {l}
              <input
                value={data.settings[k] || ""}
                onChange={(e) => set(k, e.target.value)}
              />
            </label>
          ))}
          <section className="payment-settings" aria-label="حساب‌های بانکی روی فاکتور">
            <div className="payment-settings-head">
              <div><h3>حساب‌های بانکی روی فاکتور</h3><p>هر حساب همراه با نام صاحب همان حساب در تصویر، PDF و اشتراک فاکتور نمایش داده می‌شود.</p></div>
              <button
                type="button"
                onClick={() => setPaymentAccounts([
                  ...paymentAccounts,
                  {
                    id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-payment-account`,
                    bank: "",
                    card: "",
                    iban: "",
                    accountHolder: "",
                    enabled: true,
                    showOnInvoice: true,
                  },
                ])}
              >＋ افزودن حساب</button>
            </div>
            {paymentAccounts.length ? paymentAccounts.map((account: R, index: number) => {
              const cardComplete = String(account.card || "").length === 16,
                ibanComplete = String(account.iban || "").length === 26;
              return (
                <div className="payment-settings-card" key={account.id || index}>
                  <div className="payment-settings-title"><b>حساب {f(index + 1)}</b><button type="button" className="link danger" onClick={() => {
                    try {
                      deleteFinancialRecord("paymentAccounts", account);
                      setMsg("حساب بانکی حذف و به سطل بازیابی منتقل شد؛ تا ۳۰ ثانیه امکان بازگردانی دارید");
                    } catch (error: any) {
                      setMsg(error?.message || "حذف حساب بانکی ممکن نشد");
                    }
                  }}>حذف حساب</button></div>
                  <label>بانک<input value={account.bank || ""} onChange={(event) => updatePaymentAccount(index, "bank", event.target.value)} /></label>
                  <label>صاحب حساب<input value={account.accountHolder || ""} onChange={(event) => updatePaymentAccount(index, "accountHolder", event.target.value)} /></label>
                  <label>شماره کارت<input dir="ltr" inputMode="numeric" value={account.card || ""} onChange={(event) => updatePaymentAccount(index, "card", event.target.value)} /></label>
                  <label>شماره شبا<input dir="ltr" value={account.iban || ""} onChange={(event) => updatePaymentAccount(index, "iban", event.target.value)} /></label>
                  <label className="payment-toggle"><input type="checkbox" checked={account.showOnInvoice !== false} onChange={(event) => updatePaymentAccount(index, "showOnInvoice", event.target.checked)} /> نمایش روی فاکتور</label>
                  {cardComplete && <small className={isValidIranianCard(account.card) ? "good" : "bad"}>{isValidIranianCard(account.card) ? "شماره کارت معتبر است" : "شماره کارت از نظر checksum معتبر نیست"}</small>}
                  {ibanComplete && <small className={isValidIranianIban(account.iban) ? "good" : "bad"}>{isValidIranianIban(account.iban) ? "شماره شبا معتبر است" : "شماره شبا از نظر checksum معتبر نیست"}</small>}
                </div>
              );
            }) : <p className="hint">هنوز حسابی برای نمایش روی فاکتور ثبت نشده است.</p>}
          </section>
          {numbers.map(([k, l]: string[]) => (
            <label key={k}>
              {l}
                  <input
                    type="number"
                    min="0"
                    max={k === "reminder" ? 365 : k === "split" ? 100 : undefined}
                    step="any"
                    value={data.settings[k]}
                    onChange={(e) =>
                      set(
                        k,
                        Math.min(
                          Math.max(+e.target.value || 0, 0),
                          k === "reminder" ? 365 : k === "split" ? 100 : Number.MAX_SAFE_INTEGER,
                        ),
                      )
                    }
              />
            </label>
          ))}
          <div className="info-callout"><div><b>قراردادهای سرمایه‌گذاری</b><p>مبلغ وعده‌داده‌شده، واریز واقعی و مدل ثابت یا درصدی در صفحه مستقل سرمایه‌گذاران ثبت می‌شود.</p></div><button type="button" onClick={() => setPage("سرمایه‌گذاران")}>باز کردن سرمایه‌گذاران</button></div>
        </div>
        <div className="backup">
          <button
            onClick={() => downloadBackup(data)}
          >
            دانلود JSON
          </button>
          <label className="upload">
            بازیابی JSON
            <input
              hidden
              type="file"
              accept=".json,application/json"
              onChange={(e) =>
                e.target.files?.[0] && restore(e.target.files[0])
              }
            />
          </label>
          <button
            className="danger"
            onClick={() => {
              const phrase = prompt(
                "این کار همه داده‌های عملیاتی فضای مشترک را پاک می‌کند. برای تأیید دقیقاً بنویسید: پاک کردن همه داده‌ها",
              );
              if (phrase !== "پاک کردن همه داده‌ها")
                return setMsg("پاک‌سازی لغو شد؛ عبارت تأیید درست وارد نشد");
              const deletedSnapshot = structuredClone(data);
              downloadBackup(data, "pre-clear");
              commitData((current: R) => ({
                ...structuredClone(defaults),
                settings: current.settings,
                auditLog: current.auditLog || [],
              }), {
                source: "manual_clear",
                summary: "همه داده‌های عملیاتی پس از دانلود بکاپ پاک شدند",
                preserveIncomingAudit: true,
                bulkSummaryOnly: true,
              });
              resetForm();
              offerUndo("همه داده‌های عملیاتی پاک شد", () => commitData((current: R) => ({
                ...deletedSnapshot,
                auditLog: current.auditLog || [],
              }), {
                source: "undo",
                actionOverride: "restore",
                summary: "پاک‌سازی کامل داده‌های عملیاتی بازگردانی شد",
                preserveIncomingAudit: true,
                bulkSummaryOnly: true,
              }));
              setMsg("داده‌های عملیاتی پاک شد؛ بکاپ دانلود شده و تا ۳۰ ثانیه امکان بازگردانی دارید");
            }}
          >
            پاک‌کردن داده‌های عملیاتی
          </button>
        </div>
        {window.baharDesktop && <div className="desktop-tools">
          <h2>SQLite دسکتاپ</h2>
          <p>{desktopStatus} · نسخه {desktopRevision}</p>
          <small>{desktopInfo?.dbPath}</small>
          <div className="backup">
            <button onClick={async () => {
              try {
                const backup = await window.baharDesktop!.backupNow();
                setMsg(`بکاپ ساخته شد: ${backup.path}`);
              } catch { setMsg("خطا در بکاپ SQLite"); }
            }}>بکاپ اکنون</button>
            <button onClick={async () => {
              try {
                const health = await window.baharDesktop!.health();
                setMsg(health.quickCheck?.[0]?.quick_check === "ok" ? "سلامت SQLite تأیید شد" : "SQLite نیاز به بررسی دارد");
              } catch { setMsg("خطا در بررسی سلامت"); }
            }}>بررسی سلامت</button>
            <button onClick={async () => {
              if (restoreInProgressRef.current) return;
              restoreInProgressRef.current = true;
              try {
                await desktopSaveQueueRef.current.catch(() => {});
                const list = await window.baharDesktop!.listBackups(), last = list[0];
                if (!last) return setMsg("بکاپی موجود نیست");
                if (!confirm(`بازیابی ${last.path}؟ ابتدا از وضعیت فعلی هم یک بکاپ تازه ساخته می‌شود.`)) return;
                await window.baharDesktop!.backupNow();
                const result = await window.baharDesktop!.restoreBackup(last.path),
                  restored = migrate(result.state);
                commitData((current: R) => {
                  const logs = [...(current.auditLog || []), ...(restored.auditLog || [])],
                    auditLog = [...new Map(logs.map((row: R) => [String(row.id), row])).values()],
                    next = { ...restored, auditLog };
                  latestDataRef.current = next;
                  return next;
                }, {
                  source: "desktop_restore",
                  summary: "آخرین بکاپ SQLite پس از تهیه بکاپ تازه بازیابی شد",
                  preserveIncomingAudit: true,
                  bulkSummaryOnly: true,
                });
                setDesktopRevision(result.revision);
                desktopRevisionRef.current = result.revision;
                setMsg("بکاپ SQLite بازیابی شد");
              } catch { setMsg("بازیابی SQLite ناموفق بود"); }
              finally { restoreInProgressRef.current = false; }
            }}>بازیابی آخرین بکاپ</button>
          </div>
        </div>}
        <p className="hint">
          داده‌ها در فضای مشترک امن دو حساب مجاز همگام می‌شوند؛ نسخه دسکتاپ علاوه بر آن یک آینه SQLite محلی دارد. فایل JSON شامل اطلاعات مالی است و باید محرمانه نگهداری شود.
        </p>
      </Card>
    );
  }
}

function LoginGate() {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <main className="login-screen" dir="rtl">
      <form
        className="login-card"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          void supabase.auth
            .signInWithPassword({ email: email.trim(), password })
            .then(({ error: authError }) => {
              if (authError) setError("ایمیل یا رمز عبور درست نیست");
            })
            .finally(() => setBusy(false));
        }}
      >
        <img src="./bahar-coffee-logo.png" alt="قهوه بحار" />
        <h1>ورود به قهوه بحار</h1>
        <p>فقط دو حساب تأییدشده امکان ورود دارند.</p>
        <label>
          ایمیل
          <input
            dir="ltr"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label>
          رمز عبور
          <input
            dir="ltr"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error && <div className="login-error">{error}</div>}
        <button disabled={busy}>{busy ? "در حال ورود…" : "ورود"}</button>
      </form>
    </main>
  );
}

function Crud({ title, note, fields, save, heads, rows, editing, cancel }: R) {
  return (
    <>
      <div className="card form-card">
        <h2>{title}</h2>
        {note && <p className="hint">{note}</p>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {fields}
          <div className="form-actions">
            <button>{editing ? "ثبت تغییرات" : "ذخیره"}</button>
            {editing && (
              <button type="button" className="secondary" onClick={cancel}>
                انصراف از ویرایش
              </button>
            )}
          </div>
        </form>
      </div>
      <div className="card table">
        <table>
          <thead>
            <tr>
              {heads.map((h: string) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length ? rows.map((r: any[], i: number) => (
              <tr key={i}>
                {r.map((v, j) => (
                  <td key={j}>{v}</td>
                ))}
              </tr>
            )) : (
              <tr><td className="empty-row" colSpan={Math.max(heads.length, 1)}>هنوز رکوردی ثبت نشده است.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
function Card({ title, children }: R) {
  return (
    <div className="card">
      <h2>{title}</h2>
      {children}
    </div>
  );
}
function KpiCard({ label, value, tone = "" }: R) {
  return (
    <div className={`kpi-card ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
function PriceCard({ product, stock, comparison }: R) {
  const deltaClass = (value: number | null) =>
      value == null ? "neutral" : value > 0 ? "up" : value < 0 ? "down" : "neutral",
    inventoryMessage =
      stock.rawCurrentKg < 0
        ? "خطای موجودی: فروش از تولید ثبت‌شده بیشتر است."
        : stock.status === "out"
          ? "موجودی تمام شده؛ برای تولید مجدد اقدام کنید."
          : stock.status === "low"
            ? `هشدار تولید: فقط ${f(stock.remainingPercent)}٪ موجودی مانده است.`
            : "";
  return (
    <article className={`price-card ${stock.status}`}>
      <div className="price-card-title">
        <h3>{product.name}</h3>
        <strong>{fThousandToman(Number(product.price))} تومان</strong>
      </div>
      <div className="stock-line">
        <span>موجودی {f(stock.currentKg)} کیلو</span>
        <b>
          {f(stock.remainingPercent)}٪ از {stock.referenceKind === "target" ? "هدف" : "آخرین تولید"} {f(stock.referenceKg)} کیلو
        </b>
      </div>
      <div className="stock-track" aria-label={`موجودی ${f(stock.remainingPercent)} درصد`}>
        <i style={{ width: `${stock.remainingPercent}%` }} />
      </div>
      {inventoryMessage && <p className="stock-warning">{inventoryMessage}</p>}
      <div className="price-comparisons">
        <span>
          مبنای روز قبل: {comparison.previous ? `${fThousandToman(comparison.previous.priceToman)} تومان` : "سابقه کافی نیست"}
          {comparison.previous && (
            <b className={deltaClass(comparison.previousDeltaPercent)}>
              {deltaLabel(comparison.previousDeltaPercent)}
            </b>
          )}
        </span>
        <span>
          مبنای ۷ روزه: {comparison.weekAgo ? `${fThousandToman(comparison.weekAgo.priceToman)} تومان` : "سابقه کافی نیست"}
          {comparison.weekAgo && (
            <b className={deltaClass(comparison.weekDeltaPercent)}>
              {deltaLabel(comparison.weekDeltaPercent)}
            </b>
          )}
        </span>
        {comparison.latest && (
          <small>آخرین ثبت: {toFaDate(comparison.latest.date)}</small>
        )}
      </div>
    </article>
  );
}
function S({ t, v, unit = "kg", money = false }: R) {
  return (
    <div className="stat">
      <span>{t}</span>
      <strong>
        {money ? moneyThousandLabel(v) : typeof v === "number" ? `${f(v)} ${unit}` : v}
      </strong>
    </div>
  );
}
