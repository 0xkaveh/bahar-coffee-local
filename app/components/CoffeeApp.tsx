"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Analytics, { estimateCogsPerKg } from "./Analytics";
import JalaliDateInput, { toFaDate } from "./JalaliDateInput";
import { toGregorian, toJalaali } from "jalaali-js";
import { BAHAR_WORKSPACE_ID, supabase } from "../lib/supabase";
import {
  calculateFinancials,
  getEffectiveProductPrice,
  getProductPriceComparison,
  mergeSupplierQuotes,
  reconstructProductStock,
  sanitizeSupplierQuotes,
  snapshotLegacySales,
  upsertDailyProductPrice,
} from "../lib/finance.mjs";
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
const pad2 = (n: number) => String(n).padStart(2, "0");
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
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
const reportWindow = (range: string) => {
  if (range === "همه") return {};
  const now = new Date(),
    to = localIsoDate(now);
  if (range === "هفته جاری") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    start.setDate(start.getDate() - ((start.getDay() + 1) % 7));
    return { from: localIsoDate(start), to };
  }
  const j = toJalaali(now.getFullYear(), now.getMonth() + 1, now.getDate()),
    startJ = range === "ماه جاری" ? [j.jy, j.jm, 1] : [j.jy, 1, 1],
    g = toGregorian(startJ[0], startJ[1], startJ[2]);
  return { from: `${g.gy}-${pad2(g.gm)}-${pad2(g.gd)}`, to };
};
const defaults: R = {
  purchases: [],
  roasts: [],
  products: [],
  mixes: [],
  customers: [],
  sales: [],
  receipts: [],
  checks: [],
  expenses: [],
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
    partner: 5,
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
const migrate = (x: R) => {
  const oldCatalog =
      Array.isArray(x.products) &&
      x.products.length === 1 &&
      x.products[0]?.name === "میکس بحار" &&
      Array.isArray(x.products[0]?.formula) &&
      x.products[0].formula.length === 3 &&
      x.products[0].formula.map((q: R) => Number(q.pct)).join(",") ===
        "50,30,20",
    products = (
      oldCatalog ? defaults.products : x.products || defaults.products
    ).map((p: R) => ({ ...p, name: renameProduct(p.name) })),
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
    })),
    isOldSample =
      sales.length === 1 &&
      Number(sales[0].kg) === 410 &&
      renameProduct(sales[0].product) === "اوکونومی",
    sourceMixes =
      Array.isArray(x.mixes) && x.mixes.length
        ? x.mixes
        : isOldSample
          ? [{ id: 1, date: "2026-07-10", product: "اوکونومی", kg: 500 }]
          : [],
    purchaseTotals = (x.purchases || []).reduce(
      (o: R, p: R) => {
        o.kg += +p.kg || 0;
        o.cost += +p.total || 0;
        o.beans[p.bean] = (o.beans[p.bean] || 0) + (+p.kg || 0);
        return o;
      },
      { kg: 0, cost: 0, beans: {} },
    ),
    legacyPurchases =
      Array.isArray(x.purchases) &&
      x.purchases.length > 0 &&
      x.purchases.every((p: R) => !p.date) &&
      purchaseTotals.kg === 1000 &&
      purchaseTotals.cost === 420 &&
      purchaseTotals.beans[beans[0]] === 450 &&
      purchaseTotals.beans[beans[1]] === 300 &&
      purchaseTotals.beans[beans[2]] === 250,
    legacyRoasts =
      Array.isArray(x.roasts) &&
      x.roasts.length === 3 &&
      x.roasts.every((r: R) => !r.date) &&
      [400, 114, 86].every(
        (n, i) =>
          Number(x.roasts.find((r: R) => r.bean === beans[i])?.input) === n,
      ),
    effectivePurchases = legacyPurchases
      ? defaults.purchases
      : x.purchases || defaults.purchases,
    snapshottedSales = snapshotLegacySales({
      products: effectiveProducts,
      purchases: effectivePurchases,
      sales,
    });
  return {
    ...defaults,
    ...x,
    purchases: effectivePurchases,
    roasts: legacyRoasts ? defaults.roasts : x.roasts || defaults.roasts,
    products: effectiveProducts,
    mixes: sourceMixes.map((m: R) => ({
      ...m,
      product: renameProduct(m.product),
    })),
    sales: snapshottedSales,
    priceHistory,
    supplierSources: Array.isArray(x.supplierSources) ? x.supplierSources : [],
    supplierQuotes: sanitizeSupplierQuotes(x.supplierQuotes),
    settings: {
      ...defaults.settings,
      ...x.settings,
      businessFa:
        x.settings?.businessFa ||
        x.settings?.business ||
        defaults.settings.businessFa,
    },
  };
};
defaults.settings.thanks = "با تشکر از انتخاب شما";
const f = (n: number) =>
  new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 }).format(n);
const fm = (n: number) =>
  new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 3 }).format(n);
const fThousandToman = (toman: number) =>
  new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 3 }).format(
    Number(toman) / 1000,
  );
const isLikelyTomanEnteredAsThousand = (value: unknown) =>
  Number(value) >= 100_000;
const thousandTomanHint =
  "قیمت را به هزار تومان وارد کنید؛ مثلاً ۱۲۷۰ یعنی ۱٬۲۷۰٬۰۰۰ تومان";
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
  "خرید دانه",
  "تولید و رُست",
  "میکس و تولید",
  "انبار",
  "محصولات و فرمول‌ها",
  "قیمت‌ها و تأمین‌کنندگان",
  "مشتریان",
  "فروش و فاکتورها",
  "دریافت‌ها",
  "چک‌ها",
  "هزینه‌ها",
  "گزارش‌ها",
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
  const [data, setData] = useState<R>(defaults),
    [ready, setReady] = useState(false),
    [page, setPage] = useState(nav[0]),
    [form, setForm] = useState<R>({}),
    [msg, setMsg] = useState(""),
    [pcts, setPcts] = useState([70, 20, 10, 0]),
    [reportRange, setReportRange] = useState("همه"),
    [selectedInvoice, setSelectedInvoice] = useState<R | null>(null),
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
    }>({ key: "name", direction: "asc" });
  const desktopRevisionRef = useRef(0),
    cloudRevisionRef = useRef(0),
    applyingCloudStateRef = useRef(false),
    priceSyncingRef = useRef(false),
    restoreInProgressRef = useRef(false);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mobileMenuOpen]);
  const desktopSaveQueueRef=useRef<Promise<any>>(Promise.resolve()),latestDataRef=useRef(data);
  const queueDesktopSave=(snapshot:R)=>{const api=window.baharDesktop;if(!api||restoreInProgressRef.current)return Promise.resolve();const task=desktopSaveQueueRef.current.catch(()=>{}).then(async()=>{const r=await api.saveState(snapshot,desktopRevisionRef.current);desktopRevisionRef.current=r.revision;setDesktopRevision(r.revision);setDesktopStatus("SQLite فعال");return r});desktopSaveQueueRef.current=task.catch(()=>{setDesktopStatus("SQLite خطا")});return task};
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
      setData((current: R) => ({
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
      }));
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
  }, []);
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
      applyingCloudStateRef.current = true;
      latestDataRef.current = shared;
      setData(shared);
      cloudRevisionRef.current = Number(cloudRow.revision || 0);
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
          if (
            !active ||
            remote.updated_by === session.user.id ||
            revision <= cloudRevisionRef.current
          )
            return;
          const shared = migrate(remote.state);
          applyingCloudStateRef.current = true;
          cloudRevisionRef.current = revision;
          latestDataRef.current = shared;
          setData(shared);
          setCloudStatus("تغییرات کاربر دیگر دریافت شد");
          if (window.baharDesktop) void queueDesktopSave(shared);
        },
      )
      .subscribe();
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [authReady, session?.user?.id, desktopReady]);
  useEffect(() => {
    if (ready && !window.baharDesktop)
      localStorage.setItem("bahar-coffee-data-v2", JSON.stringify(data));
  }, [data, ready]);
  useEffect(() => {
    if (!ready || !cloudReady || !session?.user?.id) return;
    if (applyingCloudStateRef.current) {
      applyingCloudStateRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      void (async () => {
        const expectedRevision = cloudRevisionRef.current,
          { data: updated, error } = await supabase
            .from("bahar_workspaces")
            .update({
              state: data,
              revision: expectedRevision + 1,
              updated_at: new Date().toISOString(),
              updated_by: session.user.id,
            })
            .eq("id", BAHAR_WORKSPACE_ID)
            .eq("revision", expectedRevision)
            .select("revision");
        if (error) {
          setCloudStatus("خطا در ذخیره آنلاین");
          setMsg("ذخیره آنلاین ناموفق بود؛ نسخه محلی حفظ شد");
          return;
        }
        if (!updated?.length) {
          setCloudStatus("تعارض هم‌زمان؛ در حال تازه‌سازی…");
          const { data: latest } = await supabase
            .from("bahar_workspaces")
            .select("state,revision")
            .eq("id", BAHAR_WORKSPACE_ID)
            .single();
          if (latest) {
            const shared = migrate(latest.state);
            applyingCloudStateRef.current = true;
            cloudRevisionRef.current = Number(latest.revision || 0);
            latestDataRef.current = shared;
            setData(shared);
            setMsg("تغییر هم‌زمان کاربر دیگر دریافت شد؛ دوباره تغییرت را ثبت کن");
            setCloudStatus("آنلاین و همگام");
          }
          return;
        }
        cloudRevisionRef.current = Number(updated[0].revision);
        setCloudStatus("آنلاین و همگام");
      })();
    }, 650);
    return () => clearTimeout(timer);
  }, [data, ready, cloudReady, session?.user?.id]);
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
  }, [data, desktopReady]);
  useEffect(()=>{const api=window.baharDesktop;if(!api)return;return api.onFlushRequest(()=>{queueDesktopSave(latestDataRef.current).finally(()=>api.flushComplete())})},[desktopReady]);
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
      p?.formula.forEach(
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
            .filter((x: R) => x.product === p.name)
            .reduce((s: number, x: R) => s + x.kg, 0),
      ]),
    );
    const financial = calculateFinancials(data),
      sales = financial.revenue,
      received = financial.clearedCash,
      expenses = financial.expenses,
      cogs = financial.cogs,
      profit = financial.operatingProfit,
      cashProfit = financial.distributable,
      partner = financial.partnerShare,
      remain = financial.remainder;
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
      partner,
      remain,
      green:
        Object.values(purchased).reduce((a: number, b: any) => a + b, 0) -
        data.roasts.reduce((s: number, x: R) => s + x.input, 0),
      roast: Object.values(roasted).reduce((a: number, b: any) => a + b, 0),
      finished: Object.values(final).reduce((a: number, b: any) => a + b, 0),
    };
  }, [data]);
  const add = (key: string, r: R) => {
      setData({
        ...data,
        [key]: [
          ...data[key],
          {
            id:
              globalThis.crypto?.randomUUID?.() ||
              `${Date.now()}-${Math.random()}`,
            ...r,
          },
        ],
      });
      setForm({});
      setMsg("ذخیره شد");
    },
    inp = (n: string, l: string, type = "text") =>
      type === "date" ? (
        <JalaliDateInput
          label={l}
          value={form[n] ?? ""}
          onChange={(v) => setForm({ ...form, [n]: v })}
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
                setForm({});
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
              setForm({});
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
        {Page()}
        {selectedInvoice && (
          <div className="invoice-modal">
            <div className="invoice-sheet">
              <div className="no-print">
                <button onClick={() => setSelectedInvoice(null)}>بستن</button>
                <button onClick={() => window.print()}>چاپ</button>
              </div>
              <img src="./bahar-coffee-logo.png" alt="قهوه بحار" />
              <h2>{data.settings.businessFa}</h2>
              <b>{data.settings.businessEn}</b>
              <p>
                {data.settings.address} {data.settings.phone1}{" "}
                {data.settings.phone2}
              </p>
              <hr />
              <h3>فاکتور داخلی</h3>
              <p>
                تاریخ: {toFaDate(selectedInvoice.date)} · مشتری:{" "}
                {selectedInvoice.customer}
              </p>
              {selectedInvoice.address && <p>نشانی تحویل: {selectedInvoice.address}</p>}
              {selectedInvoice.roastLevel && (
                <p>درجه رُست: {selectedInvoice.roastLevel}</p>
              )}
              <table>
                <thead>
                  <tr>
                    <th>محصول</th>
                    <th>قیمت/kg (هزار تومان)</th>
                    <th>وزن</th>
                    <th>مبلغ کل</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{selectedInvoice.product}</td>
                    <td>
                      {fThousandToman(
                        selectedInvoice.pricePerKg ||
                          data.products.find(
                            (p: R) => p.name === selectedInvoice.product,
                          )?.price ||
                          0,
                      )}{" "}
                      هزار تومان
                    </td>
                    <td>{selectedInvoice.kg} کیلو</td>
                    <td>
                      {fm(selectedInvoice.productTotal ?? selectedInvoice.total)}{" "}
                      میلیون تومان
                    </td>
                  </tr>
                  {selectedInvoice.shippingPayer === "با مشتری" &&
                    selectedInvoice.shippingCost > 0 && (
                      <tr>
                        <td>هزینه ارسال</td>
                        <td>—</td>
                        <td>—</td>
                        <td>{fm(selectedInvoice.shippingCost)} میلیون تومان</td>
                      </tr>
                    )}
                </tbody>
              </table>
              <p>
                هزینه ارسال: {selectedInvoice.shippingPayer || "مشخص نشده"} · جمع
                نهایی: {fm(selectedInvoice.total)} میلیون تومان
              </p>
              {data.settings.card && (
                <p>
                  {data.settings.bank} · کارت: {data.settings.card} · شبا:{" "}
                  {data.settings.iban} · {data.settings.accountHolder}
                </p>
              )}
              <p>{data.settings.thanks}</p>
            </div>
          </div>
        )}
      </section>
    </main>
  );
  function Page() {
    if (page === "داشبورد") {
      const totalSold = data.sales.reduce((s: number, x: R) => s + x.kg, 0),
        productRows = Object.values(
          data.sales.reduce((o: R, s: R) => {
            o[s.product] ??= { name: s.product, kg: 0, revenue: 0 };
            o[s.product].kg += +s.kg || 0;
            o[s.product].revenue += +s.total || 0;
            return o;
          }, {}),
        ).sort((a: any, b: any) => b.kg - a.kg),
        beanRows = Object.values(
          data.sales.reduce((o: R, s: R) => {
            const p = data.products.find((x: R) => x.name === s.product);
            p?.formula.forEach((q: R) => {
              o[q.bean] ??= { name: q.bean, kg: 0 };
              o[q.bean].kg += (s.kg * q.pct) / 100;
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
             <S t="مطالبات" v={C.receivables} unit="میلیون تومان" />
             <S t="سود عملکردی" v={C.profit} unit="میلیون تومان" />
             <S t="فروخته‌شده" v={totalSold} />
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
                <small>اگر دانه کافی ندارید، ابتدا خرید دانه را ثبت کنید.</small>
              </div>
              <button
                type="button"
                onClick={() => {
                  setForm({});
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
                    setForm({});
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
                    {f(x.kg)} kg · {fm(x.revenue)} م.ت ·{" "}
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
            {openChecks} چک نزد ما ({f(C.pendingChecks)} م.ت) · {dueSoonChecks}{" "}
            نزدیک سررسید · {overdueChecks} معوق · مطالبات {f(C.receivables)}{" "}
            میلیون تومان
          </div>
        </>
      );
    }
    if (page === "تحلیل فروش") return <Analytics data={data} />;
    if (page === "خرید دانه")
      return (
        <Crud
          title="ثبت خرید"
          note={thousandTomanHint}
          fields={
            <>
              {inp("date", "تاریخ", "date")}
              {sel("bean", "دانه", beans)}
              {inp("kg", "وزن", "number")}
              {inp("unitPriceThousand", "قیمت هر کیلو (هزار تومان)", "number")}
              <label>
                مبلغ کل (میلیون تومان)
                <input
                  readOnly
                  value={
                    form.kg && form.unitPriceThousand
                      ? fm((+form.kg * +form.unitPriceThousand) / 1000)
                      : "—"
                  }
                />
              </label>
            </>
          }
          save={() => {
            if (
              !isIsoDate(form.date) ||
              !(+form.kg > 0) ||
              !(+form.unitPriceThousand > 0)
            )
              return setMsg("تاریخ شمسی معتبر، وزن و مبلغ مثبت الزامی است");
            if (isLikelyTomanEnteredAsThousand(form.unitPriceThousand))
              return setMsg(thousandTomanHint);
            add("purchases", {
              date: form.date,
              bean: form.bean || beans[0],
              kg: +form.kg,
              unitPriceToman: Math.round(+form.unitPriceThousand * 1000),
              totalToman: Math.round(+form.kg * +form.unitPriceThousand * 1000),
              total: (+form.kg * +form.unitPriceThousand) / 1000,
            });
          }}
          heads={[
            "تاریخ",
            "دانه",
            "وزن",
            "قیمت/kg (هزار تومان)",
            "مبلغ کل میلیون",
            "عملیات",
          ]}
          rows={data.purchases.map((x: R) => [
            toFaDate(x.date),
            x.bean,
            x.kg,
            fThousandToman(
              x.unitPriceToman || Math.round((x.total * 1e6) / x.kg),
            ),
            x.totalToman ? x.totalToman / 1e6 : x.total,
            <button
              type="button"
              className="link"
              key={`${x.id}-delete`}
              onClick={() => {
                if (!confirm("این خرید حذف شود؟ موجودی و محاسبات هزینه تغییر می‌کند."))
                  return;
                setData({
                  ...data,
                  purchases: data.purchases.filter((purchase: R) => purchase !== x),
                });
                setMsg("خرید حذف شد");
              }}
            >
              حذف
            </button>,
          ])}
        />
      );
    if (page === "تولید و رُست")
      return (
        <Crud
          title="رُست با افت ثابت ۱۲٪"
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
            const bean = form.bean || beans[0],
              green =
                (C.purchased[bean] || 0) -
                data.roasts
                  .filter((x: R) => x.bean === bean)
                  .reduce((s: number, x: R) => s + x.input, 0);
            if (
              !isIsoDate(form.date) ||
              !(+form.input > 0) ||
              +form.input > green
            )
              return setMsg(
                "تاریخ شمسی معتبر، مقدار مثبت و موجودی سبز کافی لازم است",
              );
            add("roasts", { date: form.date, bean, input: +form.input });
          }}
          heads={["تاریخ", "دانه", "ورودی", "خروجی"]}
          rows={data.roasts.map((x: R) => [
            toFaDate(x.date),
            x.bean,
            x.input,
            f(x.input * 0.88),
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
          fields={
            <>
              {inp("name", "نام")}
              {inp("phone", "تلفن")}
              {inp("addresses", "آدرس‌ها با ؛")}
            </>
          }
          save={() => {
            const name = String(form.name || "").trim(),
              phone = String(form.phone || "").trim();
            if (!name || !phone) return setMsg("نام و تلفن مشتری الزامی است");
            if (
              data.customers.some(
                (x: R) =>
                  String(x.name).trim() === name ||
                  String(x.phone).trim() === phone,
              )
            )
              return setMsg("نام یا شماره تلفن مشتری تکراری است");
            add("customers", {
              name,
              phone,
              addresses: String(form.addresses || "")
                .split("؛")
                .filter(Boolean),
            });
          }}
          heads={["نام", "تلفن", "آدرس"]}
          rows={data.customers.map((x: R) => [
            x.name,
            x.phone,
            x.addresses.join(" | "),
          ])}
        />
      );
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
            .reduce((s: number, x: R) => s + (+x.amount || 0), 0),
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
        ];
      return (
        <>
          <div className="receipt-kpis">
            {receiptKpis.map(([label, value]: any) => (
              <div key={label}>
                <span>{label}</span>
                <b>{fm(value)} میلیون تومان</b>
              </div>
            ))}
          </div>
          <Crud
            title="دریافت نقدی/بانکی — چک را در بخش چک‌ها ثبت کنید"
            fields={
              <>
                {inp("date", "تاریخ", "date")}
                {sel(
                  "customer",
                  "مشتری",
                  data.customers.map((x: R) => x.name),
                )}
                {inp("amount", "مبلغ میلیون", "number")}
                {sel("method", "روش", ["کارت به کارت", "نقدی"])}
              </>
            }
            save={() => {
              if (!isIsoDate(form.date) || !(+form.amount > 0))
                return setMsg("تاریخ شمسی معتبر و مبلغ مثبت الزامی است");
              add("receipts", {
                date: form.date,
                customer: form.customer || data.customers[0]?.name,
                amount: +form.amount,
                method: form.method || "کارت به کارت",
              });
            }}
            heads={["تاریخ", "مشتری", "روش", "مبلغ"]}
            rows={data.receipts.map((x: R) => [
              toFaDate(x.date),
              x.customer,
              x.method,
              x.amount,
            ])}
          />
        </>
      );
    }
    if (page === "چک‌ها")
      return (
        <Crud
          title="چک دریافتی — وضعیت چک دریافت نقدی ایجاد نمی‌کند"
          fields={
            <>
              {inp("receivedDate", "تاریخ دریافت", "date")}
              {inp("due", "سررسید", "date")}
              {sel(
                "customer",
                "مشتری",
                data.customers.map((x: R) => x.name),
              )}
              {inp("amount", "مبلغ (میلیون تومان)", "number")}
              {sel("status", "وضعیت", ["نزد ما", "وصول‌شده", "برگشتی"])}
            </>
          }
          save={() => {
            if (
              !isIsoDate(form.receivedDate) ||
              !isIsoDate(form.due) ||
              !(+form.amount > 0)
            )
              return setMsg(
                "تاریخ شمسی معتبر دریافت و سررسید، و مبلغ مثبت الزامی است",
              );
            add("checks", {
              receivedDate: form.receivedDate,
              due: form.due,
              customer: form.customer || data.customers[0]?.name,
              amount: +form.amount,
              status: form.status || "نزد ما",
            });
          }}
          heads={["دریافت", "مشتری", "مبلغ", "سررسید", "وضعیت"]}
          rows={data.checks.map((x: R) => [
            toFaDate(x.receivedDate),
            x.customer,
            x.amount,
            toFaDate(x.due),
            <select
              key={`${x.id}-status`}
              value={x.status}
              onChange={(e) => {
                const status = e.target.value;
                setData({
                  ...data,
                  checks: data.checks.map((check: R) =>
                    check.id === x.id
                      ? {
                          ...check,
                          status,
                          clearedDate:
                            status === "وصول‌شده"
                              ? check.clearedDate || localIsoDate()
                              : "",
                        }
                      : check,
                  ),
                });
              }}
            >
              <option>نزد ما</option>
              <option>وصول‌شده</option>
              <option>برگشتی</option>
            </select>,
          ])}
        />
      );
    if (page === "هزینه‌ها")
      return (
        <Crud
          title="هزینه"
          fields={
            <>
              {inp("date", "تاریخ", "date")}
              {inp("title", "شرح")}
              {inp("amount", "مبلغ میلیون", "number")}
            </>
          }
          save={() => {
            const amount = Number(form.amount);
            if (
              !isIsoDate(form.date) ||
              !Number.isFinite(amount) ||
              amount <= 0
            )
              return setMsg("تاریخ شمسی معتبر و مبلغ مثبت الزامی است");
            add("expenses", {
              date: form.date,
              title: String(form.title || "").trim(),
              amount,
            });
          }}
          heads={["تاریخ", "شرح", "مبلغ"]}
          rows={data.expenses.map((x: R) => [
            toFaDate(x.date),
            x.title,
            x.amount,
          ])}
        />
      );
    if (page === "گزارش‌ها") {
      const period = reportWindow(reportRange),
        report = calculateFinancials(data, period);
      return (
        <>
          <div className="analytics-head">
            <div>
              <h2>گزارش سود و زیان</h2>
              <p>مبنای تاریخ، تقویم شمسی و شروع هفته شنبه است.</p>
            </div>
            <div className="filters">
              <select
                value={reportRange}
                onChange={(e) => setReportRange(e.target.value)}
              >
                <option>همه</option>
                <option>هفته جاری</option>
                <option>ماه جاری</option>
                <option>سال جاری</option>
              </select>
            </div>
          </div>
          <div className="grid2">
            <Card title={`P&L عملکردی — ${reportRange}`}>
              <Rows
                r={[
                  ["فروش", report.revenue],
                  ["COGS با اثر افت ۱۲٪", -report.cogs],
                  ["سود ناخالص", report.grossProfit],
                  ["هزینه", -report.expenses],
                  ["سود خالص عملکردی", report.operatingProfit],
                ]}
              />
            </Card>
            <Card title="تقسیم سود بر مبنای وصول — کل دوره">
              <Rows
                r={[
                  ["وصول قطعی", C.clearedCash],
                  ["مطالبات باز", C.receivables],
                  ["چک‌های در انتظار", C.pendingChecks],
                  ["فروش فاکتورهای کاملاً تسویه‌شده", C.settledRevenue],
                  ["سود قابل تقسیم پس از همه هزینه‌ها", C.cashProfit],
                  [`سهم شریک ${data.settings.partner}٪`, C.partner],
                  ["مانده", C.remain],
                  [`سهم شما ${data.settings.split}٪`, C.ownerShare],
                  [
                    `سهم برادر ${100 - data.settings.split}٪`,
                    C.brotherShare,
                  ],
                ]}
              />
            </Card>
          </div>
        </>
      );
    }
    return Settings();
  }
  function Mix() {
    const product = form.product || data.products[0]?.name,
      kg = +form.kg || 0,
      p = data.products.find((x: R) => x.name === product),
      valid =
        isIsoDate(form.date) &&
        kg > 0 &&
        p &&
        p.formula.reduce((s: number, x: R) => s + x.pct, 0) === 100 &&
        p.formula.every(
          (x: R) => (C.roasted[x.bean] || 0) >= (kg * x.pct) / 100,
        );
    return (
      <Crud
        title="تولید محصول از اجزای رُست‌شده"
        note={
          !valid && kg
            ? "تاریخ، وزن مثبت، فرمول ۱۰۰٪ و موجودی کافی لازم است."
            : "رُست‌ها جدا ثبت و سپس طبق نسخه مصرف می‌شوند."
        }
        fields={
          <>
            {inp("date", "تاریخ", "date")}
            {sel(
              "product",
              "محصول",
              data.products.map((x: R) => x.name),
            )}
            {inp("kg", "وزن تولید", "number")}
          </>
        }
        save={() => {
          if (!valid)
            return setMsg("تولید ثبت نشد: تاریخ، وزن یا موجودی نامعتبر است");
          add("mixes", { date: form.date, product, kg });
        }}
        heads={["تاریخ", "محصول", "وزن"]}
        rows={data.mixes.map((x: R) => [
          toFaDate(x.date),
          x.product,
          x.kg,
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
    const sum = pcts.reduce((a, b) => a + b, 0);
    return (
      <Crud
        title="محصول و نسخه محرمانه (کنترل گونه ۸۰/۲۰ در نسخه)"
        note={`جمع: ${sum}٪ — سه یا چهار جزء مجاز؛ فرمول روی فاکتور نمی‌آید.`}
        fields={
          <>
            {inp("name", "نام")}
            {inp("price", "قیمت فروش هر کیلو (هزار تومان)", "number")}
            {[0, 1, 2, 3].map((i) => (
              <label key={i}>
                جزء {i + 1}
                <select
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
          </>
        }
        save={() => {
          const name = String(form.name || "").trim();
          if (!name || !(+form.price > 0) || sum !== 100)
            return setMsg("نام، قیمت مثبت و فرمول ۱۰۰٪ الزامی است");
          if (isLikelyTomanEnteredAsThousand(form.price))
            return setMsg(thousandTomanHint);
          if (data.products.some((x: R) => String(x.name).trim() === name))
            return setMsg("نام محصول تکراری است");
          const id =
              globalThis.crypto?.randomUUID?.() ||
              `${Date.now()}-${Math.random()}`,
            price = Math.round(+form.price * 1000),
            product = {
              id,
              name,
              price,
              formula: pcts
                .map((pct, i) => ({ bean: form[`b${i}`] || beans[i], pct }))
                .filter((x) => x.pct > 0),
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
          setData({
            ...data,
            products: [...data.products, product],
            priceHistory: upsertDailyProductPrice(
              data.priceHistory || [],
              initialPrice,
            ),
          });
          setForm({});
          setMsg("محصول و قیمت اولیه ذخیره شد");
        }}
        heads={["محصول", "قیمت", "فرمول محرمانه", "عملیات"]}
        rows={data.products.map((x: R) => [
          x.name,
          `${fThousandToman(x.price)} هزار تومان`,
          x.formula.map((q: R) => `${q.bean} ${q.pct}٪`).join(" + "),
          <button
            className="link"
            key={`${x.id}-delete`}
            onClick={() => {
              if (
                data.mixes.some((m: R) => m.product === x.name) ||
                data.sales.some((s: R) => s.product === x.name)
              )
                return setMsg("قابل حذف نیست؛ سابقه دارد");
              if (confirm("محصول حذف شود؟"))
                setData({
                  ...data,
                  products: data.products.filter((p: R) => p.id !== x.id),
                  priceHistory: (data.priceHistory || []).filter(
                    (row: R) =>
                      String(row.productId ?? "") !== String(x.id) &&
                      row.product !== x.name,
                  ),
                });
            }}
          >
            حذف
          </button>,
        ])}
      />
    );
  }
  function PricesAndSuppliers() {
    const selectedProductId = String(
        form.priceProductId ?? data.products[0]?.id ?? "",
      ),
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
        ["price", "قیمت هر کیلو (هزار تومان)"],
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
      setData({
        ...data,
        priceHistory,
        products: data.products.map((product: R) =>
          String(product.id) === productId
            ? {
                ...product,
                price: latestPrice,
                stockTargetKg: stockTargetValue === "" ? undefined : stockTargetKg,
              }
            : product,
        ),
      });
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
            <label>
              محصول
              <select
                value={selectedProductId}
                onChange={(event) => {
                  const id = event.target.value,
                    product = data.products.find(
                      (item: R) => String(item.id) === id,
                    );
                  setForm((current: R) => ({
                    ...current,
                    priceProductId: id,
                    priceValue: product?.price
                      ? String(product.price / 1000)
                      : "",
                    stockTargetKg: product?.stockTargetKg
                      ? String(product.stockTargetKg)
                      : "",
                  }));
                }}
              >
                {data.products.map((product: R) => (
                  <option key={product.id ?? product.name} value={String(product.id)}>
                    {product.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              قیمت فروش هر کیلو (هزار تومان)
              <input
                required
                type="number"
                min="1"
                step="1"
                value={priceValue}
                onChange={(event) =>
                  setForm((current: R) => ({
                    ...current,
                    priceValue: event.target.value,
                  }))
                }
              />
            </label>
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
                          ? `${row.unitUnconfirmed ? "≈ " : ""}${fThousandToman(row.price)} هزار تومان`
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
                            <b className="neutral">هزار تومان/کیلو</b>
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
                    <th>قیمت هر کیلو (هزار تومان)</th>
                    <th>روش ثبت</th>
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
                        {fThousandToman(Number(row.priceToman ?? row.price))} هزار تومان
                      </td>
                      <td>{row.source === "online" ? "آنلاین" : "دستی"}</td>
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
  function Sales() {
    const product = form.product || data.products[0]?.name,
      customerName = form.customer || data.customers[0]?.name,
      customer = data.customers.find((x: R) => x.name === customerName),
      address = form.address || customer?.addresses?.[0] || "",
      roastLevel = form.roastLevel || roastLevels[0],
      shippingPayer = form.shippingPayer || "با قهوه بحار",
      shippingCost = Math.max(+form.shippingCost || 0, 0),
      kg = +form.kg || 0,
      pricePerKg =
        +data.products.find((x: R) => x.name === product)?.price || 0,
      productTotal = (kg * pricePerKg) / 1e6,
      total = productTotal + (shippingPayer === "با مشتری" ? shippingCost : 0),
      ok =
        isIsoDate(form.date) &&
        kg > 0 &&
        productTotal > 0 &&
        Boolean(customerName) &&
        (C.final[product] || 0) >= kg;
    return (
      <Crud
        title="فروش از موجودی محصول نهایی"
        note={
          !ok && kg
            ? "وزن، مبلغ یا موجودی محصول معتبر نیست."
            : "فرمول محرمانه در فاکتور نمایش داده نمی‌شود."
        }
        fields={
          <>
            {inp("date", "تاریخ", "date")}
            {sel(
              "product",
              "محصول",
              data.products.map((x: R) => x.name),
            )}
            {sel(
              "customer",
              "مشتری",
              data.customers.map((x: R) => x.name),
            )}
            {customer?.addresses?.length > 0 &&
              sel("address", "نشانی تحویل", customer.addresses)}
            {sel("roastLevel", "درجه رُست", roastLevels)}
            {inp("kg", "وزن", "number")}
            {sel("shippingPayer", "هزینه ارسال", [
              "با قهوه بحار",
              "با مشتری",
            ])}
            <label>
              مبلغ ارسال (میلیون تومان، اختیاری)
              <input
                type="number"
                min="0"
                step="any"
                value={form.shippingCost ?? ""}
                onChange={(e) =>
                  setForm({ ...form, shippingCost: +e.target.value })
                }
              />
            </label>
            <label>
              قیمت هر کیلو (هزار تومان)
              <input readOnly value={fThousandToman(pricePerKg)} />
            </label>
            <label>
              مبلغ کل (میلیون تومان)
              <input readOnly value={fm(total)} />
            </label>
          </>
        }
        save={() => {
          if (!ok)
            return setMsg(
              "فروش ثبت نشد: تاریخ شمسی معتبر، مقدار مثبت و موجودی کافی لازم است",
            );
          const saleId =
              globalThis.crypto?.randomUUID?.() ||
              `${Date.now()}-${Math.random()}`,
            sale = {
              id: saleId,
              date: form.date,
              product,
              customer: customerName,
              address,
              roastLevel,
              shippingPayer,
              shippingCost,
              kg,
              productTotal,
              total,
              pricePerKg,
              cogsTotal: kg * estimateCogsPerKg(data, product),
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
                  }
                : null;
          setData({
            ...data,
            sales: [...data.sales, sale],
            expenses: shippingExpense
              ? [...data.expenses, shippingExpense]
              : data.expenses,
          });
          setForm({});
          setMsg("فروش و فاکتور ذخیره شد");
        }}
        heads={["تاریخ", "مشتری", "محصول", "رُست", "وزن", "مبلغ", "فاکتور"]}
        rows={data.sales.map((x: R) => [
          toFaDate(x.date),
          x.customer,
          x.product,
          x.roastLevel || "—",
          x.kg,
          fm(x.total),
          <button className="link" key={x.id} onClick={() => invoice(x)}>
            چاپ
          </button>,
        ])}
      />
    );
  }
  function invoice(x: R) {
    setSelectedInvoice(x);
  }
  function Settings() {
    const set = (k: string, v: any) =>
        setData({ ...data, settings: { ...data.settings, [k]: v } }),
      keys: any = [
        ["businessFa", "نام فارسی"],
        ["businessEn", "نام انگلیسی"],
        ["address", "آدرس"],
        ["phone1", "تلفن ۱"],
        ["phone2", "تلفن ۲"],
        ["bank", "بانک"],
        ["card", "شماره کارت"],
        ["iban", "شبا"],
        ["accountHolder", "صاحب حساب"],
        ["thanks", "متن تشکر"],
      ],
      numbers: any = [
        ["partner", "سهم شریک (%)"],
        ["split", "سهم شما از مانده (%)"],
        ["reminder", "یادآوری چک (روز)"],
      ],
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
            setData(migrate(x));
            setMsg("بکاپ با موفقیت بازیابی شد");
          } catch {
            setMsg("فایل JSON معتبر نیست؛ داده فعلی تغییری نکرد");
          }
        };
        r.readAsText(file);
      };
    return (
      <Card title="تنظیمات محلی و بکاپ">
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
          {numbers.map(([k, l]: string[]) => (
            <label key={k}>
              {l}
              <input
                type="number"
                min="0"
                step="any"
                value={data.settings[k]}
                onChange={(e) => set(k, +e.target.value)}
              />
            </label>
          ))}
        </div>
        <div className="backup">
          <button
            onClick={() => {
              const a = document.createElement("a");
              a.href = URL.createObjectURL(
                new Blob([JSON.stringify(data, null, 2)]),
              );
              a.download = "bahar-backup.json";
              a.click();
            }}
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
            onClick={() =>
              confirm("همه داده‌های عملیاتی پاک شوند؟ تنظیمات کسب‌وکار حفظ می‌شود.") &&
              setData({ ...structuredClone(defaults), settings: data.settings })
            }
          >
            پاک‌کردن داده‌های عملیاتی
          </button>
        </div>
        {window.baharDesktop&&<div className="desktop-tools"><h2>SQLite دسکتاپ</h2><p>{desktopStatus} · نسخه {desktopRevision}</p><small>{desktopInfo?.dbPath}</small><div className="backup"><button onClick={async()=>{try{const b=await window.baharDesktop!.backupNow();setMsg(`بکاپ ساخته شد: ${b.path}`)}catch{setMsg("خطا در بکاپ SQLite")}}}>بکاپ اکنون</button><button onClick={async()=>{try{const h=await window.baharDesktop!.health();setMsg(h.quickCheck?.[0]?.quick_check==="ok"?"سلامت SQLite تأیید شد":"SQLite نیاز به بررسی دارد")}catch{setMsg("خطا در بررسی سلامت")}}}>بررسی سلامت</button><button onClick={async()=>{if(restoreInProgressRef.current)return;restoreInProgressRef.current=true;try{await desktopSaveQueueRef.current.catch(()=>{});const list=await window.baharDesktop!.listBackups(),last=list[0];if(!last)return setMsg("بکاپی موجود نیست");if(confirm(`بازیابی ${last.path}؟`)){const r=await window.baharDesktop!.restoreBackup(last.path),restored=migrate(r.state);latestDataRef.current=restored;setData(restored);setDesktopRevision(r.revision);desktopRevisionRef.current=r.revision;setMsg("بکاپ SQLite بازیابی شد")}}catch{setMsg("بازیابی SQLite ناموفق بود")}finally{restoreInProgressRef.current=false}}}>بازیابی آخرین بکاپ</button></div></div>}
        <p className="hint">
          {window.baharDesktop?"اطلاعات فقط در SQLite محلی و بکاپ‌های رمزنگاری‌نشده دستگاه شما ذخیره می‌شود؛ از فایل‌ها محافظت کنید.":"اطلاعات فقط در localStorage همین مرورگر ذخیره می‌شود و در کد عمومی وجود ندارد."}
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

function Crud({ title, note, fields, save, heads, rows }: R) {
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
          <button>ذخیره</button>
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
            {rows.map((r: any[], i: number) => (
              <tr key={i}>
                {r.map((v, j) => (
                  <td key={j}>{v}</td>
                ))}
              </tr>
            ))}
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
        <strong>{fThousandToman(Number(product.price))} هزار تومان</strong>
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
          مبنای روز قبل: {comparison.previous ? `${fThousandToman(comparison.previous.priceToman)} هزار تومان` : "سابقه کافی نیست"}
          {comparison.previous && (
            <b className={deltaClass(comparison.previousDeltaPercent)}>
              {deltaLabel(comparison.previousDeltaPercent)}
            </b>
          )}
        </span>
        <span>
          مبنای ۷ روزه: {comparison.weekAgo ? `${fThousandToman(comparison.weekAgo.priceToman)} هزار تومان` : "سابقه کافی نیست"}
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
function S({ t, v, unit = "kg" }: R) {
  return (
    <div className="stat">
      <span>{t}</span>
      <strong>
        {f(v)} {unit}
      </strong>
    </div>
  );
}
function Rows({ r }: R) {
  return (
    <div className="rows">
      {r.map((x: any[]) => (
        <div key={x[0]}>
          <span>{x[0]}</span>
          <b>{fm(x[1])} میلیون تومان</b>
        </div>
      ))}
    </div>
  );
}
