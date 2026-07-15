"use client";

import { useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { formatTomanNumber } from "../lib/currency.mjs";
import {
  buildManualAccountLedger,
  buildSupplierPayables,
  calculateInvestorMonthlyReturn,
  getPeriodLock,
  jalaaliPeriodKey,
} from "../lib/management-reporting.mjs";
import JalaliDateInput, { toFaDate } from "./JalaliDateInput";
import MoneyInput from "./MoneyInput";
import "./financial-control-center.css";

type Row = Record<string, any>;
type MaybePromise<T> = T | Promise<T>;

export type FinancialControlSection =
  | "accounts"
  | "suppliers"
  | "investors"
  | "periods";

export type FinancialControlCenterProps = {
  data: Row;
  section: FinancialControlSection;
  onUpsert: (collection: string, row: Row) => MaybePromise<void>;
  onDelete: (collection: string, row: Row) => MaybePromise<void>;
  onUpdatePaymentAccount: (account: Row) => MaybePromise<void>;
  onUpdateWorkingCapital: (reserve: Row) => MaybePromise<void>;
  onClosePeriod: (periodKey: string, note: string) => MaybePromise<void>;
  onReopenPeriod: (periodKey: string, reason: string) => MaybePromise<void>;
};

type Perform = (
  key: string,
  action: () => MaybePromise<void>,
  successMessage: string,
) => Promise<boolean>;

const n = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const todayInTehran = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const makeId = (prefix: string) => {
  const random = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  return `${prefix}-${random}`;
};

const tomanFrom = (row: Row, tomanKeys: string[], millionKeys: string[]) => {
  for (const key of tomanKeys) {
    if (row?.[key] != null && Number.isFinite(Number(row[key]))) return Number(row[key]);
  }
  for (const key of millionKeys) {
    if (row?.[key] != null && Number.isFinite(Number(row[key]))) return Number(row[key]) * 1_000_000;
  }
  return 0;
};

const toman = (value: number | null | undefined) =>
  value == null || !Number.isFinite(Number(value))
    ? "نامشخص"
    : `${formatTomanNumber(Number(value))} تومان`;

const millionToman = (value: number | null | undefined) =>
  value == null ? "نامشخص" : toman(Number(value) * 1_000_000);

const faDate = (value?: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? toFaDate(String(value)) : "—";

const statusLabels: Record<string, string> = {
  paid: "تسویه‌شده",
  partial: "پرداخت بخشی",
  unpaid: "پرداخت‌نشده",
  unverified: "نیازمند تعیین وضعیت",
};

const returnLabels: Record<string, string> = {
  fixed: "مبلغ ثابت ماهانه",
  percent: "درصد ماهانه",
};

function Panel({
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
    <section className={`fcc-panel ${className}`}>
      <header className="fcc-panel-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

function Metric({
  label,
  value,
  hint,
  tone = "neutral",
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "neutral" | "positive" | "warning" | "danger";
}) {
  return (
    <article className={`fcc-metric is-${tone}`}>
      <span>{label}</span>
      <strong dir="ltr">{value}</strong>
      <small>{hint}</small>
    </article>
  );
}

function TextField({
  label,
  value,
  onChange,
  required = false,
  type = "text",
  placeholder,
  dir,
}: {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  required?: boolean;
  type?: "text" | "number";
  placeholder?: string;
  dir?: "rtl" | "ltr";
}) {
  return (
    <label className="fcc-field">
      <span>{label}</span>
      <input
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        dir={dir}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}

function SelectField({
  label,
  value,
  onChange,
  children,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  required?: boolean;
}) {
  return (
    <label className="fcc-field">
      <span>{label}</span>
      <select
        value={value}
        required={required}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {children}
      </select>
    </label>
  );
}

function NoteField({
  label,
  value,
  onChange,
  placeholder,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <label className="fcc-field fcc-field-wide">
      <span>{label}</span>
      <textarea
        value={value}
        required={required}
        placeholder={placeholder}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}

function FormActions({
  saving,
  submitLabel = "ذخیره",
  onCancel,
}: {
  saving: boolean;
  submitLabel?: string;
  onCancel: () => void;
}) {
  return (
    <div className="fcc-form-actions">
      <button className="fcc-button is-primary" type="submit" disabled={saving}>
        {saving ? "در حال ذخیره…" : submitLabel}
      </button>
      <button className="fcc-button is-quiet" type="button" onClick={onCancel}>
        انصراف
      </button>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="fcc-empty">{children}</div>;
}

function AccountsSection({
  data,
  onUpsert,
  onDelete,
  onUpdatePaymentAccount,
  perform,
  busyKey,
}: FinancialControlCenterProps & { perform: Perform; busyKey: string }) {
  const accounts: Row[] = Array.isArray(data?.settings?.paymentAccounts)
    ? data.settings.paymentAccounts
    : [];
  const ledger = useMemo(
    () => buildManualAccountLedger(data, { asOf: todayInTehran() }),
    [data],
  );
  const [accountDraft, setAccountDraft] = useState<Row | null>(null);
  const [transactionDraft, setTransactionDraft] = useState<Row | null>(null);

  const editAccount = (account?: Row) => {
    const source = account || {};
    setAccountDraft({
      ...source,
      id: source.id || makeId("account"),
      title: source.title || source.bank || "",
      bank: source.bank || "",
      accountHolder: source.accountHolder || "",
      card: source.card || "",
      iban: source.iban || "",
      openingBalanceToman: tomanFrom(
        source,
        ["openingBalanceToman", "initialBalanceToman", "balanceToman"],
        ["openingBalance", "initialBalance", "balance"],
      ),
      openingDate: source.openingDate || source.balanceDate || todayInTehran(),
      enabled: source.enabled !== false,
    });
  };

  const editTransaction = (transaction?: Row) => {
    const source = transaction || {};
    setTransactionDraft({
      ...source,
      id: source.id || makeId("account-transaction"),
      direction: source.direction || source.type || "credit",
      accountId: source.accountId || source.paymentAccountId || accounts[0]?.id || "",
      date: source.date || todayInTehran(),
      amountToman: Math.abs(
        tomanFrom(source, ["amountToman", "totalToman"], ["amount", "total"]),
      ),
      method: source.method || "کارت‌به‌کارت",
      counterparty: source.counterparty || "",
      reference: source.reference || source.trackingRef || "",
      note: source.note || source.description || "",
    });
  };

  const submitAccount = async (event: FormEvent) => {
    event.preventDefault();
    if (!accountDraft) return;
    const saved = await perform(
      `account:${accountDraft.id}`,
      () => onUpdatePaymentAccount(accountDraft),
      "اطلاعات حساب و آخرین مانده تأییدشده ذخیره شد.",
    );
    if (saved) setAccountDraft(null);
  };

  const submitTransaction = async (event: FormEvent) => {
    event.preventDefault();
    if (!transactionDraft) return;
    const saved = await perform(
      `account-transaction:${transactionDraft.id}`,
      () => onUpsert("accountTransactions", transactionDraft),
      "گردش حساب ذخیره شد.",
    );
    if (saved) setTransactionDraft(null);
  };

  const remove = async (collection: string, row: Row, noun: string) => {
    if (!window.confirm(`«${noun}» حذف شود؟ امکان بازگردانی از لاگ سیستم وجود دارد.`)) return;
    await perform(
      `delete:${collection}:${row.id}`,
      () => onDelete(collection, row),
      `${noun} حذف شد.`,
    );
  };

  return (
    <div className="fcc-section-stack">
      <div className="fcc-metrics">
        <Metric
          label="مانده واقعی ثبت‌شده"
          value={millionToman(ledger.totals.knownBalance)}
          hint={`${ledger.totals.knownAccounts} حساب از ${ledger.totals.activeAccounts} حساب فعال`}
          tone={ledger.complete ? "positive" : "warning"}
        />
        <Metric
          label="جمع واریزها"
          value={millionToman(ledger.totals.inflow)}
          hint="از تاریخ آخرین مانده تأییدشده تا امروز"
          tone="positive"
        />
        <Metric
          label="جمع برداشت‌ها"
          value={millionToman(ledger.totals.outflow)}
          hint={`${ledger.rows.length} گردش دستی ثبت شده`}
          tone="danger"
        />
      </div>

      {!ledger.complete && (
        <div className="fcc-alert is-warning">
          <b>مانده نقدی هنوز قطعی نیست.</b>
          <span>
            برای همه حساب‌های فعال، آخرین مانده تأییدشده و تاریخ آن را وارد کنید؛ گردش‌های بدون حساب نیز باید اصلاح شوند.
          </span>
        </div>
      )}

      <div className="fcc-alert is-info">
        <b>مرجع وجه امن، مانده‌ای است که خودتان تأیید می‌کنید.</b>
        <span>
          انتخاب حساب روی دریافت یا پرداخت فقط مسیر حسابرسی را مشخص می‌کند. برای به‌روزشدن مانده، یا مانده تأییدشده جدید ثبت کنید یا همان حرکت را یک‌بار در گردش دستی وارد کنید؛ هر دو را برای یک تراکنش انجام ندهید.
        </span>
      </div>

      <Panel
        title="حساب‌های دریافت و پرداخت"
        subtitle="آخرین مانده‌ای را که از بانک یا صندوق بررسی کرده‌اید مستقیم به تومان وارد کنید؛ فقط گردش‌های دستی بعد از همان تاریخ روی آن اعمال می‌شوند."
        action={
          <button className="fcc-button is-primary" type="button" onClick={() => editAccount()}>
            + حساب جدید
          </button>
        }
      >
        <div className="fcc-account-grid">
          {ledger.accounts.map((account: Row) => (
            <article className={`fcc-account-card ${account.openingKnown ? "" : "is-incomplete"}`} key={account.id}>
              <div className="fcc-account-title">
                <div>
                  <span>{account.raw?.bank || "حساب دستی"}</span>
                  <h4>{account.title}</h4>
                  <small>{account.accountHolder || "نام دارنده ثبت نشده"}</small>
                </div>
                <span className={`fcc-state ${account.openingKnown ? "is-good" : "is-warn"}`}>
                  {account.openingKnown ? "قابل اتکا" : "ناقص"}
                </span>
              </div>
              <div className="fcc-account-balance">
                <span>مانده تا امروز</span>
                <strong dir="ltr">{millionToman(account.balance)}</strong>
              </div>
              <dl className="fcc-mini-ledger">
                <div><dt>مانده مبنا</dt><dd>{millionToman(account.openingKnown ? account.openingBalance : null)}</dd></div>
                <div><dt>واریز</dt><dd className="is-positive">+ {millionToman(account.inflow)}</dd></div>
                <div><dt>برداشت</dt><dd className="is-negative">− {millionToman(account.outflow)}</dd></div>
              </dl>
              <div className="fcc-row-actions">
                <button type="button" onClick={() => editAccount(account.raw)}>اصلاح</button>
                <button className="is-danger" type="button" onClick={() => remove("paymentAccounts", account.raw, account.title)}>حذف</button>
              </div>
            </article>
          ))}
          {!ledger.accounts.length && <Empty>هنوز حسابی ثبت نشده است.</Empty>}
        </div>
      </Panel>

      {accountDraft && (
        <Panel title={accounts.some((row) => row.id === accountDraft.id) ? "اصلاح حساب" : "حساب جدید"} className="fcc-editor">
          <form className="fcc-form-grid" onSubmit={submitAccount}>
            <TextField label="عنوان حساب" value={accountDraft.title} required onChange={(value) => setAccountDraft({ ...accountDraft, title: value })} />
            <TextField label="بانک" value={accountDraft.bank} onChange={(value) => setAccountDraft({ ...accountDraft, bank: value })} />
            <TextField label="نام دارنده" value={accountDraft.accountHolder} onChange={(value) => setAccountDraft({ ...accountDraft, accountHolder: value })} />
            <TextField label="شماره کارت" value={accountDraft.card} dir="ltr" onChange={(value) => setAccountDraft({ ...accountDraft, card: value })} />
            <TextField label="شماره شبا" value={accountDraft.iban} dir="ltr" onChange={(value) => setAccountDraft({ ...accountDraft, iban: value })} />
            <MoneyInput label="آخرین مانده تأییدشده" value={accountDraft.openingBalanceToman} min={-9_000_000_000_000} onValueChange={(value) => setAccountDraft({ ...accountDraft, openingBalanceToman: value ?? 0 })} />
            <JalaliDateInput label="تاریخ این مانده" value={accountDraft.openingDate} onChange={(value) => setAccountDraft({ ...accountDraft, openingDate: value })} />
            <label className="fcc-check"><input type="checkbox" checked={accountDraft.enabled !== false} onChange={(event) => setAccountDraft({ ...accountDraft, enabled: event.currentTarget.checked })} /><span>حساب فعال است</span></label>
            <div className="fcc-field-wide"><FormActions saving={busyKey === `account:${accountDraft.id}`} onCancel={() => setAccountDraft(null)} /></div>
          </form>
        </Panel>
      )}

      <Panel
        title="گردش دستی حساب‌ها"
        subtitle="هر واریز یا برداشت بانکی را با حساب مقصد، روش، مرجع و توضیح ثبت کنید."
        action={<button className="fcc-button is-primary" type="button" disabled={!accounts.length} onClick={() => editTransaction()}>+ ثبت گردش</button>}
      >
        <div className="fcc-table-wrap">
          <table className="fcc-table">
            <thead><tr><th>تاریخ</th><th>حساب</th><th>نوع</th><th>طرف حساب / شرح</th><th>مرجع</th><th>مبلغ</th><th aria-label="عملیات" /></tr></thead>
            <tbody>
              {[...(data.accountTransactions || [])].reverse().map((row: Row) => {
                const account = accounts.find((item) => String(item.id) === String(row.accountId || row.paymentAccountId));
                const isDebit = (row.direction || row.type) === "debit";
                return (
                  <tr key={row.id}>
                    <td>{faDate(row.date)}</td>
                    <td>{account?.title || account?.bank || "حساب نامشخص"}</td>
                    <td><span className={`fcc-state ${isDebit ? "is-bad" : "is-good"}`}>{isDebit ? "برداشت" : "واریز"}</span></td>
                    <td><b>{row.counterparty || row.note || "—"}</b><small>{row.method || ""}</small></td>
                    <td dir="ltr">{row.reference || row.trackingRef || "—"}</td>
                    <td className={isDebit ? "fcc-negative" : "fcc-positive"} dir="ltr">{isDebit ? "− " : "+ "}{toman(tomanFrom(row, ["amountToman"], ["amount"]))}</td>
                    <td><div className="fcc-row-actions"><button type="button" onClick={() => editTransaction(row)}>اصلاح</button><button className="is-danger" type="button" onClick={() => remove("accountTransactions", row, "گردش حساب")}>حذف</button></div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!data.accountTransactions?.length && <Empty>گردش دستی ثبت نشده است.</Empty>}
        </div>
      </Panel>

      {transactionDraft && (
        <Panel title={data.accountTransactions?.some((row: Row) => row.id === transactionDraft.id) ? "اصلاح گردش" : "ثبت گردش حساب"} className="fcc-editor">
          <form className="fcc-form-grid" onSubmit={submitTransaction}>
            <SelectField label="نوع گردش" value={transactionDraft.direction} required onChange={(value) => setTransactionDraft({ ...transactionDraft, direction: value })}><option value="credit">واریز به حساب</option><option value="debit">برداشت از حساب</option></SelectField>
            <SelectField label="حساب" value={transactionDraft.accountId} required onChange={(value) => setTransactionDraft({ ...transactionDraft, accountId: value })}><option value="">انتخاب حساب</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.title || account.bank}</option>)}</SelectField>
            <JalaliDateInput label="تاریخ" value={transactionDraft.date} onChange={(value) => setTransactionDraft({ ...transactionDraft, date: value })} />
            <MoneyInput label="مبلغ" value={transactionDraft.amountToman} onValueChange={(value) => setTransactionDraft({ ...transactionDraft, amountToman: value ?? 0 })} />
            <TextField label="روش" value={transactionDraft.method} placeholder="کارت‌به‌کارت، پایا، نقدی…" onChange={(value) => setTransactionDraft({ ...transactionDraft, method: value })} />
            <TextField label="طرف حساب" value={transactionDraft.counterparty} onChange={(value) => setTransactionDraft({ ...transactionDraft, counterparty: value })} />
            <TextField label="شماره پیگیری / مرجع" value={transactionDraft.reference} dir="ltr" onChange={(value) => setTransactionDraft({ ...transactionDraft, reference: value })} />
            <NoteField label="شرح" value={transactionDraft.note} onChange={(value) => setTransactionDraft({ ...transactionDraft, note: value })} />
            <div className="fcc-field-wide"><FormActions saving={busyKey === `account-transaction:${transactionDraft.id}`} onCancel={() => setTransactionDraft(null)} /></div>
          </form>
        </Panel>
      )}
    </div>
  );
}

function SuppliersSection({
  data,
  onUpsert,
  onDelete,
  perform,
  busyKey,
}: FinancialControlCenterProps & { perform: Perform; busyKey: string }) {
  const ledger = useMemo(
    () => buildSupplierPayables(data, { asOf: todayInTehran() }),
    [data],
  );
  const accounts: Row[] = data?.settings?.paymentAccounts || [];
  const [billDraft, setBillDraft] = useState<Row | null>(null);
  const [paymentDraft, setPaymentDraft] = useState<Row | null>(null);
  const supplierNames = useMemo(
    () => [...new Set([
      ...(data.supplierBills || []).map((row: Row) => row.supplier || row.supplierName),
      ...(data.supplierPayments || []).map((row: Row) => row.supplier || row.supplierName),
      ...(data.purchases || []).map((row: Row) => row.supplier || row.supplierName),
    ].filter(Boolean))] as string[],
    [data],
  );

  const editBill = (bill?: Row) => {
    const source = bill || {};
    setBillDraft({
      ...source,
      id: source.id || makeId("supplier-bill"),
      supplier: source.supplier || source.supplierName || "",
      date: source.date || todayInTehran(),
      dueDate: source.dueDate || todayInTehran(),
      invoiceNumber: source.invoiceNumber || source.reference || "",
      totalToman: tomanFrom(source, ["totalToman", "amountToman"], ["total", "amount"]),
      note: source.note || source.description || "",
      payableTracked: true,
    });
  };

  const editPayment = (payment?: Row) => {
    const source = payment || {};
    setPaymentDraft({
      ...source,
      id: source.id || makeId("supplier-payment"),
      supplier: source.supplier || source.supplierName || supplierNames[0] || "",
      billId: source.billId || source.supplierBillId || "",
      date: source.date || source.paymentDate || todayInTehran(),
      amountToman: tomanFrom(source, ["amountToman"], ["amount"]),
      accountId: source.accountId || source.paymentAccountId || accounts[0]?.id || "",
      method: source.method || "کارت‌به‌کارت",
      reference: source.reference || source.trackingRef || "",
      note: source.note || "",
    });
  };

  const submit = async (event: FormEvent, collection: string, row: Row, close: () => void) => {
    event.preventDefault();
    const saved = await perform(
      `${collection}:${row.id}`,
      () => onUpsert(collection, row),
      collection === "supplierBills" ? "صورتحساب تأمین‌کننده ذخیره شد." : "پرداخت تأمین‌کننده ذخیره شد.",
    );
    if (saved) close();
  };

  const remove = async (collection: string, row: Row, noun: string) => {
    if (!window.confirm(`${noun} حذف شود؟`)) return;
    await perform(`delete:${collection}:${row.id}`, () => onDelete(collection, row), `${noun} حذف شد.`);
  };

  return (
    <div className="fcc-section-stack">
      <div className="fcc-metrics">
        <Metric label="بدهی قطعی تأمین‌کنندگان" value={millionToman(ledger.totals.confirmedPayable)} hint={`${ledger.suppliers.length} تأمین‌کننده در دفتر معین`} tone={ledger.totals.confirmedPayable > 0 ? "warning" : "positive"} />
        <Metric label="سررسید گذشته" value={millionToman(ledger.totals.overdue)} hint="بدهی باز با تاریخ سررسید گذشته" tone={ledger.totals.overdue > 0 ? "danger" : "positive"} />
        <Metric label="خریدهای نیازمند تعیین وضعیت" value={millionToman(ledger.totals.unverifiedPotentialPayable)} hint={`${ledger.totals.unverifiedBills} خرید قدیمی بدون وضعیت پرداخت`} tone={ledger.complete ? "positive" : "warning"} />
      </div>

      {!ledger.complete && <div className="fcc-alert is-warning"><b>بدهی قابل اتکا هنوز کامل نیست.</b><span>خریدهای قدیمی بالا باید نقدی یا بدهی علامت‌گذاری شوند؛ تا آن زمان در «بدترین حالت بدهی» دیده می‌شوند.</span></div>}

      <Panel title="مانده به تفکیک تأمین‌کننده" subtitle="پرداخت‌ها ابتدا به صورتحساب انتخاب‌شده و سپس به روش قدیمی‌ترین بدهی تخصیص پیدا می‌کنند.">
        <div className="fcc-supplier-grid">
          {ledger.suppliers.map((supplier: Row) => (
            <article className="fcc-supplier-card" key={supplier.key}>
              <div><span>تأمین‌کننده</span><h4>{supplier.supplier}</h4></div>
              <strong dir="ltr">{millionToman(supplier.confirmedPayable)}</strong>
              <dl><div><dt>معوق</dt><dd>{millionToman(supplier.overdue)}</dd></div><div><dt>اعتبار نزد فروشنده</dt><dd>{millionToman(supplier.credit)}</dd></div><div><dt>تأییدنشده</dt><dd>{millionToman(supplier.unverifiedPotentialPayable)}</dd></div></dl>
            </article>
          ))}
          {!ledger.suppliers.length && <Empty>هنوز بدهی یا پرداخت تأمین‌کننده ثبت نشده است.</Empty>}
        </div>
      </Panel>

      <Panel title="صورتحساب‌ها" subtitle="مبلغ کل، تاریخ و سررسید هر خرید نسیه را جداگانه نگه دارید." action={<button className="fcc-button is-primary" type="button" onClick={() => editBill()}>+ صورتحساب جدید</button>}>
        <div className="fcc-table-wrap">
          <table className="fcc-table"><thead><tr><th>تأمین‌کننده</th><th>شماره / تاریخ</th><th>سررسید</th><th>وضعیت</th><th>کل</th><th>مانده</th><th aria-label="عملیات" /></tr></thead>
            <tbody>{ledger.bills.filter((bill: Row) => bill.source === "supplier_bill").map((bill: Row) => (
              <tr className={bill.overdue ? "is-overdue" : ""} key={bill.id}><td><b>{bill.supplier}</b><small>{bill.note}</small></td><td><b dir="ltr">{bill.invoiceNumber || "—"}</b><small>{faDate(bill.date)}</small></td><td>{faDate(bill.dueDate)}</td><td><span className={`fcc-state is-${bill.status}`}>{statusLabels[bill.status] || bill.status}</span></td><td dir="ltr">{millionToman(bill.total)}</td><td className={bill.open > 0 ? "fcc-negative" : "fcc-positive"} dir="ltr">{millionToman(bill.open)}</td><td><div className="fcc-row-actions"><button type="button" onClick={() => editBill(bill.raw)}>اصلاح</button><button className="is-danger" type="button" onClick={() => remove("supplierBills", bill.raw, "صورتحساب")}>حذف</button></div></td></tr>
            ))}</tbody>
          </table>
          {!data.supplierBills?.length && <Empty>صورتحساب مستقلی ثبت نشده است.</Empty>}
        </div>
      </Panel>

      {billDraft && (
        <Panel title={data.supplierBills?.some((row: Row) => row.id === billDraft.id) ? "اصلاح صورتحساب" : "صورتحساب جدید"} className="fcc-editor">
          <form className="fcc-form-grid" onSubmit={(event) => submit(event, "supplierBills", billDraft, () => setBillDraft(null))}>
            <label className="fcc-field"><span>تأمین‌کننده</span><input list="fcc-suppliers" value={billDraft.supplier} required onChange={(event) => setBillDraft({ ...billDraft, supplier: event.currentTarget.value })} /><datalist id="fcc-suppliers">{supplierNames.map((name) => <option value={name} key={name} />)}</datalist></label>
            <TextField label="شماره صورتحساب" value={billDraft.invoiceNumber} dir="ltr" onChange={(value) => setBillDraft({ ...billDraft, invoiceNumber: value })} />
            <JalaliDateInput label="تاریخ صورتحساب" value={billDraft.date} onChange={(value) => setBillDraft({ ...billDraft, date: value })} />
            <JalaliDateInput label="تاریخ سررسید" value={billDraft.dueDate} onChange={(value) => setBillDraft({ ...billDraft, dueDate: value })} />
            <MoneyInput label="مبلغ کل" value={billDraft.totalToman} onValueChange={(value) => setBillDraft({ ...billDraft, totalToman: value ?? 0 })} />
            <NoteField label="توضیح" value={billDraft.note} placeholder="نوع دان، توافق پرداخت یا هر نکته پیگیری…" onChange={(value) => setBillDraft({ ...billDraft, note: value })} />
            <div className="fcc-field-wide"><FormActions saving={busyKey === `supplierBills:${billDraft.id}`} onCancel={() => setBillDraft(null)} /></div>
          </form>
        </Panel>
      )}

      <Panel title="پرداخت به تأمین‌کنندگان" subtitle="پرداخت را به صورتحساب و حساب بانکی مربوط وصل کنید تا مانده دقیق بماند." action={<button className="fcc-button is-primary" type="button" onClick={() => editPayment()}>+ ثبت پرداخت</button>}>
        <div className="fcc-table-wrap">
          <table className="fcc-table"><thead><tr><th>تاریخ</th><th>تأمین‌کننده</th><th>صورتحساب</th><th>حساب / روش</th><th>مرجع</th><th>مبلغ</th><th aria-label="عملیات" /></tr></thead>
            <tbody>{[...(data.supplierPayments || [])].reverse().map((payment: Row) => {
              const account = accounts.find((row) => String(row.id) === String(payment.accountId || payment.paymentAccountId));
              const bill = (data.supplierBills || []).find((row: Row) => String(row.id) === String(payment.billId || payment.supplierBillId));
              return <tr key={payment.id}><td>{faDate(payment.date || payment.paymentDate)}</td><td><b>{payment.supplier || payment.supplierName || "—"}</b><small>{payment.note}</small></td><td>{bill?.invoiceNumber || "تخصیص خودکار"}</td><td><b>{account?.title || account?.bank || "—"}</b><small>{payment.method}</small></td><td dir="ltr">{payment.reference || payment.trackingRef || "—"}</td><td dir="ltr">{toman(tomanFrom(payment, ["amountToman"], ["amount"]))}</td><td><div className="fcc-row-actions"><button type="button" onClick={() => editPayment(payment)}>اصلاح</button><button className="is-danger" type="button" onClick={() => remove("supplierPayments", payment, "پرداخت")}>حذف</button></div></td></tr>;
            })}</tbody>
          </table>
          {!data.supplierPayments?.length && <Empty>پرداختی ثبت نشده است.</Empty>}
        </div>
      </Panel>

      {paymentDraft && (
        <Panel title={data.supplierPayments?.some((row: Row) => row.id === paymentDraft.id) ? "اصلاح پرداخت" : "ثبت پرداخت"} className="fcc-editor">
          <form className="fcc-form-grid" onSubmit={(event) => submit(event, "supplierPayments", paymentDraft, () => setPaymentDraft(null))}>
            <label className="fcc-field"><span>تأمین‌کننده</span><input list="fcc-suppliers-payment" value={paymentDraft.supplier} required onChange={(event) => setPaymentDraft({ ...paymentDraft, supplier: event.currentTarget.value })} /><datalist id="fcc-suppliers-payment">{supplierNames.map((name) => <option value={name} key={name} />)}</datalist></label>
            <SelectField label="صورتحساب مرتبط" value={String(paymentDraft.billId || "")} onChange={(value) => {
              const bill = (data.supplierBills || []).find((row: Row) => String(row.id) === value);
              setPaymentDraft({ ...paymentDraft, billId: value, supplier: bill?.supplier || paymentDraft.supplier });
            }}><option value="">تخصیص خودکار به قدیمی‌ترین بدهی</option>{(data.supplierBills || []).map((bill: Row) => <option value={bill.id} key={bill.id}>{bill.supplier} — {bill.invoiceNumber || faDate(bill.date)}</option>)}</SelectField>
            <JalaliDateInput label="تاریخ پرداخت" value={paymentDraft.date} onChange={(value) => setPaymentDraft({ ...paymentDraft, date: value })} />
            <MoneyInput label="مبلغ پرداخت" value={paymentDraft.amountToman} onValueChange={(value) => setPaymentDraft({ ...paymentDraft, amountToman: value ?? 0 })} />
            <SelectField label="حساب پرداخت‌کننده" value={String(paymentDraft.accountId || "")} onChange={(value) => setPaymentDraft({ ...paymentDraft, accountId: value })}><option value="">ثبت نشده</option>{accounts.map((account) => <option value={account.id} key={account.id}>{account.title || account.bank}</option>)}</SelectField>
            <TextField label="روش پرداخت" value={paymentDraft.method} onChange={(value) => setPaymentDraft({ ...paymentDraft, method: value })} />
            <TextField label="شماره پیگیری / مرجع" value={paymentDraft.reference} dir="ltr" onChange={(value) => setPaymentDraft({ ...paymentDraft, reference: value })} />
            <NoteField label="توضیح" value={paymentDraft.note} onChange={(value) => setPaymentDraft({ ...paymentDraft, note: value })} />
            <div className="fcc-field-wide"><FormActions saving={busyKey === `supplierPayments:${paymentDraft.id}`} onCancel={() => setPaymentDraft(null)} /></div>
          </form>
        </Panel>
      )}
    </div>
  );
}

function InvestorsSection({
  data,
  onUpsert,
  onDelete,
  perform,
  busyKey,
}: FinancialControlCenterProps & { perform: Perform; busyKey: string }) {
  const investors: Row[] = data.investors || [];
  const payments: Row[] = data.investorPayments || [];
  const accounts: Row[] = data?.settings?.paymentAccounts || [];
  const [investorDraft, setInvestorDraft] = useState<Row | null>(null);
  const [paymentDraft, setPaymentDraft] = useState<Row | null>(null);
  const calculations = investors.map((investor) => ({ investor, result: calculateInvestorMonthlyReturn(investor) }));
  const preview = investorDraft ? calculateInvestorMonthlyReturn(investorDraft) : null;

  const editInvestor = (investor?: Row) => {
    const source = investor || {};
    const expectedAmountToman = tomanFrom(
      source,
      ["expectedAmountToman", "committedAmountToman", "principalToman"],
      ["expectedAmount", "committedAmount", "principal"],
    );
    setInvestorDraft({
      ...source,
      id: source.id || makeId("investor"),
      name: source.name || source.investorName || "",
      status: source.status || "pending",
      expectedAmountToman,
      committedAmountToman: expectedAmountToman,
      receivedAmountToman: tomanFrom(source, ["receivedAmountToman", "fundedAmountToman"], ["receivedAmount", "fundedAmount"]),
      receivedDate: source.receivedDate || source.fundedDate || "",
      closedDate: source.closedDate || source.endedDate || "",
      returnType: source.returnType || source.paymentModel || "fixed",
      monthlyFixedAmountToman: tomanFrom(source, ["monthlyFixedAmountToman", "monthlyPaymentToman"], ["monthlyFixedAmount", "monthlyPayment"]),
      monthlyRatePercent: n(source.monthlyRatePercent ?? source.ratePercent ?? source.rate),
      note: source.note || "",
    });
  };

  const editPayment = (payment?: Row) => {
    const source = payment || {};
    setPaymentDraft({
      ...source,
      id: source.id || makeId("investor-payment"),
      investorId: source.investorId || investors[0]?.id || "",
      periodKey: source.periodKey || jalaaliPeriodKey(todayInTehran()) || "",
      date: source.date || source.paymentDate || todayInTehran(),
      amountToman: tomanFrom(source, ["amountToman"], ["amount"]),
      accountId: source.accountId || source.paymentAccountId || accounts[0]?.id || "",
      method: source.method || "کارت‌به‌کارت",
      reference: source.reference || source.trackingRef || "",
      note: source.note || "",
    });
  };

  const submitInvestor = async (event: FormEvent) => {
    event.preventDefault();
    if (!investorDraft) return;
    const row: Row = {
      ...investorDraft,
      committedAmountToman: investorDraft.expectedAmountToman,
    };
    const saved = await perform(`investors:${row.id}`, () => onUpsert("investors", row), "پرونده سرمایه‌گذار ذخیره شد.");
    if (saved) setInvestorDraft(null);
  };

  const submitPayment = async (event: FormEvent) => {
    event.preventDefault();
    if (!paymentDraft) return;
    const saved = await perform(`investorPayments:${paymentDraft.id}`, () => onUpsert("investorPayments", paymentDraft), "پرداخت سود سرمایه‌گذار ذخیره شد.");
    if (saved) setPaymentDraft(null);
  };

  const remove = async (collection: string, row: Row, noun: string) => {
    if (!window.confirm(`${noun} حذف شود؟`)) return;
    await perform(`delete:${collection}:${row.id}`, () => onDelete(collection, row), `${noun} حذف شد.`);
  };

  const totalExpected = investors.reduce((sum, row) => sum + tomanFrom(row, ["expectedAmountToman", "committedAmountToman", "principalToman"], ["expectedAmount", "committedAmount", "principal"]), 0);
  const totalReceived = calculations.reduce((sum, row) => sum + (row.result.funded ? row.result.receivedAmount * 1_000_000 : 0), 0);
  const monthlyDue = calculations.reduce((sum, row) => sum + row.result.monthlyObligation * 1_000_000, 0);

  return (
    <div className="fcc-section-stack">
      <div className="fcc-metrics">
        <Metric label="سرمایه وعده‌شده" value={toman(totalExpected)} hint="صرفاً قرارداد یا پیشنهاد؛ تعهد سود ایجاد نمی‌کند" />
        <Metric label="سرمایه واقعاً دریافت‌شده" value={toman(totalReceived)} hint={`${calculations.filter((row) => row.result.funded).length} پرونده تاریخ‌دار · ${calculations.filter((row) => row.result.active).length} فعال`} tone={totalReceived > 0 ? "positive" : "warning"} />
        <Metric label="تعهد ماهانه جاری" value={toman(monthlyDue)} hint="فقط برای سرمایه دریافت‌شده و تاریخ‌دار" tone={monthlyDue > 0 ? "warning" : "positive"} />
      </div>

      <div className="fcc-alert is-info"><b>قاعده ایمنی سرمایه‌گذار</b><span>تا وقتی وضعیت «دریافت‌شده»، مبلغ واقعی و تاریخ دریافت ثبت نشده باشد، تعهد ماهانه دقیقاً صفر است.</span></div>

      <Panel title="پرونده سرمایه‌گذاران" subtitle="برای هر قرارداد، مبلغ وعده‌شده را از وجه واقعاً دریافت‌شده جدا نگه دارید." action={<button className="fcc-button is-primary" type="button" onClick={() => editInvestor()}>+ سرمایه‌گذار جدید</button>}>
        <div className="fcc-investor-grid">
          {calculations.map(({ investor, result }) => {
            const ended = result.status === "closed" && result.funded,
              displayedReturn = ended ? result.contractMonthlyReturn : result.monthlyObligation;
            return (
              <article className={`fcc-investor-card ${result.active ? "is-active" : "is-pending"}`} key={investor.id}>
                <header><div><span>{ended ? "قرارداد پایان‌یافته" : result.active ? "سرمایه دریافت‌شده" : "در انتظار واریز"}</span><h4>{investor.name || "بدون نام"}</h4></div><span className={`fcc-state ${result.active ? "is-good" : "is-warn"}`}>{ended ? "پایان‌یافته" : result.active ? "فعال" : "بدون تعهد"}</span></header>
                <div className="fcc-investor-obligation"><span>{ended ? "سود ماهانه قراردادی" : "سود ماهانه محاسبه‌شده"}</span><strong dir="ltr">{millionToman(displayedReturn)}</strong><small>{ended ? `تعهد جاری پس از ${faDate(investor.closedDate)} صفر است` : result.active ? returnLabels[result.returnType] : "تا زمان واریز واقعی، صفر"}</small></div>
                <dl><div><dt>مبلغ دریافت‌شده</dt><dd>{millionToman(result.receivedAmount)}</dd></div><div><dt>مدل</dt><dd>{returnLabels[result.returnType]}</dd></div><div><dt>نرخ / مبلغ</dt><dd>{result.returnType === "fixed" ? millionToman(result.fixedAmount) : `${formatTomanNumber(result.ratePercent)}٪`}</dd></div></dl>
                <div className="fcc-row-actions"><button type="button" onClick={() => editInvestor(investor)}>اصلاح</button><button className="is-danger" type="button" onClick={() => remove("investors", investor, `پرونده ${investor.name || "سرمایه‌گذار"}`)}>حذف</button></div>
              </article>
            );
          })}
          {!investors.length && <Empty>سرمایه‌گذاری ثبت نشده؛ سرمایه وعده‌شده فعلی نیز تعهدی ایجاد نمی‌کند.</Empty>}
        </div>
      </Panel>

      {investorDraft && (
        <Panel title={investors.some((row) => row.id === investorDraft.id) ? "اصلاح پرونده سرمایه‌گذار" : "پرونده سرمایه‌گذار جدید"} className="fcc-editor">
          <form className="fcc-form-grid" onSubmit={submitInvestor}>
            <TextField label="نام سرمایه‌گذار" value={investorDraft.name} required onChange={(value) => setInvestorDraft({ ...investorDraft, name: value })} />
            <SelectField label="وضعیت دریافت" value={investorDraft.status} required onChange={(value) => setInvestorDraft({ ...investorDraft, status: value })}><option value="pending">هنوز واریز نشده</option><option value="received">دریافت شده</option><option value="closed">قرارداد پایان یافته</option></SelectField>
            <MoneyInput label="مبلغ وعده‌شده" value={investorDraft.expectedAmountToman} onValueChange={(value) => setInvestorDraft({ ...investorDraft, expectedAmountToman: value ?? 0, committedAmountToman: value ?? 0 })} />
            <MoneyInput label="مبلغ واقعاً دریافت‌شده" value={investorDraft.receivedAmountToman} onValueChange={(value) => setInvestorDraft({ ...investorDraft, receivedAmountToman: value ?? 0 })} />
            <JalaliDateInput label="تاریخ دریافت واقعی" value={investorDraft.receivedDate} required={investorDraft.status === "received"} onChange={(value) => setInvestorDraft({ ...investorDraft, receivedDate: value })} />
            {investorDraft.status === "closed" && <JalaliDateInput label="تاریخ پایان قرارداد" value={investorDraft.closedDate || ""} required onChange={(value) => setInvestorDraft({ ...investorDraft, closedDate: value })} />}
            <SelectField label="مدل سود" value={investorDraft.returnType} required onChange={(value) => setInvestorDraft({ ...investorDraft, returnType: value })}><option value="fixed">مبلغ ثابت ماهانه</option><option value="percent">درصد ماهانه از اصل دریافتی</option></SelectField>
            {investorDraft.returnType === "fixed" ? <MoneyInput label="سود ثابت ماهانه" value={investorDraft.monthlyFixedAmountToman} onValueChange={(value) => setInvestorDraft({ ...investorDraft, monthlyFixedAmountToman: value ?? 0 })} /> : <TextField label="درصد ماهانه" value={investorDraft.monthlyRatePercent} type="number" dir="ltr" onChange={(value) => setInvestorDraft({ ...investorDraft, monthlyRatePercent: n(value) })} />}
            <NoteField label="توضیحات قرارداد" value={investorDraft.note} placeholder="شماره قرارداد، شیوه پرداخت یا شروط مهم…" onChange={(value) => setInvestorDraft({ ...investorDraft, note: value })} />
            <div className={`fcc-calculator fcc-field-wide ${preview?.funded ? "is-active" : "is-pending"}`}><span>{preview?.status === "closed" ? "سود ماهانه قرارداد تا تاریخ پایان" : "پیش‌نمایش تعهد ماهانه"}</span><strong dir="ltr">{millionToman(preview?.status === "closed" ? preview?.contractMonthlyReturn || 0 : preview?.monthlyObligation || 0)}</strong><small>{preview?.status === "closed" && preview?.funded ? "پس از تاریخ پایان، تعهد جاری صفر است." : preview?.active ? `بر مبنای ${returnLabels[preview.returnType]}` : "پرونده هنوز دریافت‌شده و تاریخ‌دار نیست؛ تعهد صفر باقی می‌ماند."}</small></div>
            <div className="fcc-field-wide"><FormActions saving={busyKey === `investors:${investorDraft.id}`} onCancel={() => setInvestorDraft(null)} /></div>
          </form>
        </Panel>
      )}

      <Panel title="پرداخت سود سرمایه‌گذاران" subtitle="هر پرداخت را به سرمایه‌گذار، ماه شمسی و حساب بانکی مربوط وصل کنید." action={<button className="fcc-button is-primary" type="button" disabled={!investors.length} onClick={() => editPayment()}>+ ثبت پرداخت</button>}>
        <div className="fcc-table-wrap"><table className="fcc-table"><thead><tr><th>تاریخ</th><th>سرمایه‌گذار</th><th>دوره</th><th>حساب / روش</th><th>مرجع</th><th>مبلغ</th><th aria-label="عملیات" /></tr></thead><tbody>
          {[...payments].reverse().map((payment) => {
            const investor = investors.find((row) => String(row.id) === String(payment.investorId));
            const account = accounts.find((row) => String(row.id) === String(payment.accountId || payment.paymentAccountId));
            return <tr key={payment.id}><td>{faDate(payment.date || payment.paymentDate)}</td><td><b>{investor?.name || "نامشخص"}</b><small>{payment.note}</small></td><td dir="ltr">{payment.periodKey || "—"}</td><td><b>{account?.title || account?.bank || "—"}</b><small>{payment.method}</small></td><td dir="ltr">{payment.reference || payment.trackingRef || "—"}</td><td dir="ltr">{toman(tomanFrom(payment, ["amountToman"], ["amount"]))}</td><td><div className="fcc-row-actions"><button type="button" onClick={() => editPayment(payment)}>اصلاح</button><button className="is-danger" type="button" onClick={() => remove("investorPayments", payment, "پرداخت سرمایه‌گذار")}>حذف</button></div></td></tr>;
          })}
        </tbody></table>{!payments.length && <Empty>پرداخت سودی ثبت نشده است.</Empty>}</div>
      </Panel>

      {paymentDraft && (
        <Panel title={payments.some((row) => row.id === paymentDraft.id) ? "اصلاح پرداخت سود" : "ثبت پرداخت سود"} className="fcc-editor">
          <form className="fcc-form-grid" onSubmit={submitPayment}>
            <SelectField label="سرمایه‌گذار" value={String(paymentDraft.investorId)} required onChange={(value) => setPaymentDraft({ ...paymentDraft, investorId: value })}><option value="">انتخاب سرمایه‌گذار</option>{investors.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</SelectField>
            <TextField label="دوره شمسی" value={paymentDraft.periodKey} required dir="ltr" placeholder="1405-04" onChange={(value) => setPaymentDraft({ ...paymentDraft, periodKey: value })} />
            <JalaliDateInput label="تاریخ پرداخت" value={paymentDraft.date} onChange={(value) => setPaymentDraft({ ...paymentDraft, date: value })} />
            <MoneyInput label="مبلغ پرداخت" value={paymentDraft.amountToman} onValueChange={(value) => setPaymentDraft({ ...paymentDraft, amountToman: value ?? 0 })} />
            <SelectField label="حساب پرداخت‌کننده" value={String(paymentDraft.accountId || "")} onChange={(value) => setPaymentDraft({ ...paymentDraft, accountId: value })}><option value="">ثبت نشده</option>{accounts.map((row) => <option key={row.id} value={row.id}>{row.title || row.bank}</option>)}</SelectField>
            <TextField label="روش پرداخت" value={paymentDraft.method} onChange={(value) => setPaymentDraft({ ...paymentDraft, method: value })} />
            <TextField label="شماره پیگیری / مرجع" value={paymentDraft.reference} dir="ltr" onChange={(value) => setPaymentDraft({ ...paymentDraft, reference: value })} />
            <NoteField label="توضیح" value={paymentDraft.note} onChange={(value) => setPaymentDraft({ ...paymentDraft, note: value })} />
            <div className="fcc-field-wide"><FormActions saving={busyKey === `investorPayments:${paymentDraft.id}`} onCancel={() => setPaymentDraft(null)} /></div>
          </form>
        </Panel>
      )}
    </div>
  );
}

const monthNames = [
  "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
  "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
];

function PeriodsSection({
  data,
  onUpdateWorkingCapital,
  onClosePeriod,
  onReopenPeriod,
  perform,
  busyKey,
}: FinancialControlCenterProps & { perform: Perform; busyKey: string }) {
  const currentKey = jalaaliPeriodKey(todayInTehran()) || "1405-01";
  const currentYear = Number(currentKey.split("-")[0]);
  const [periodKey, setPeriodKey] = useState(currentKey);
  const [closeNote, setCloseNote] = useState("");
  const source = data?.settings?.workingCapitalReserve || data?.workingCapitalReserve || {};
  const [reserve, setReserve] = useState<Row>(() => ({
    ...source,
    fixedAmountToman: tomanFrom(source, ["fixedAmountToman", "targetAmountToman", "amountToman"], ["fixedAmount", "targetAmount", "amount"]),
    greenBeanBudgetToman: tomanFrom(source, ["greenBeanBudgetToman"], ["greenBeanBudget"]),
    workshopBudgetToman: tomanFrom(source, ["workshopBudgetToman"], ["workshopBudget"]),
    safetyBufferToman: tomanFrom(source, ["safetyBufferToman"], ["safetyBuffer"]),
  }));
  const lock = getPeriodLock(data, periodKey);
  const selectedYear = Number(periodKey.split("-")[0]);
  const selectedMonth = Number(periodKey.split("-")[1]);
  const reserveTotal = n(reserve.fixedAmountToman) + n(reserve.greenBeanBudgetToman) + n(reserve.workshopBudgetToman) + n(reserve.safetyBufferToman);
  const periodEnded = Boolean(lock.bounds?.to && lock.bounds.to < todayInTehran());
  const years = Array.from({ length: 8 }, (_, index) => currentYear + 1 - index);

  const saveReserve = async (event: FormEvent) => {
    event.preventDefault();
    await perform("working-capital", () => onUpdateWorkingCapital(reserve), "ذخیره سرمایه در گردش به‌روزرسانی شد.");
  };

  const submitPeriod = async (event: FormEvent) => {
    event.preventDefault();
    const note = closeNote.trim();
    if (lock.locked && !note) return;
    const saved = await perform(
      `period:${periodKey}`,
      () => lock.locked ? onReopenPeriod(periodKey, note) : onClosePeriod(periodKey, note),
      lock.locked ? "دوره با ثبت دلیل بازگشایی شد." : "دوره با موفقیت بسته شد.",
    );
    if (saved) setCloseNote("");
  };

  return (
    <div className="fcc-section-stack">
      <div className="fcc-period-selector">
        <div><span>ماه مالی</span><strong>{monthNames[selectedMonth - 1]} {selectedYear}</strong></div>
        <div className="fcc-period-controls">
          <label><span>ماه</span><select value={selectedMonth} onChange={(event) => setPeriodKey(`${selectedYear}-${String(event.currentTarget.value).padStart(2, "0")}`)}>{monthNames.map((name, index) => <option value={index + 1} key={name}>{name}</option>)}</select></label>
          <label><span>سال</span><select value={selectedYear} onChange={(event) => setPeriodKey(`${event.currentTarget.value}-${String(selectedMonth).padStart(2, "0")}`)}>{years.map((year) => <option value={year} key={year}>{year}</option>)}</select></label>
        </div>
      </div>

      <div className="fcc-metrics">
        <Metric label="وضعیت دوره" value={lock.locked ? "بسته" : "باز"} hint={lock.locked ? "ثبت‌های مالی این ماه باید قفل باشند" : periodEnded ? "آماده بررسی و بستن" : "ماه هنوز پایان نیافته است"} tone={lock.locked ? "positive" : periodEnded ? "warning" : "neutral"} />
        <Metric label="شروع دوره" value={faDate(lock.bounds?.from)} hint={lock.bounds?.from || "—"} />
        <Metric label="پایان دوره" value={faDate(lock.bounds?.to)} hint={lock.bounds?.to || "—"} />
        <Metric label="ذخیره سرمایه در گردش" value={toman(reserveTotal)} hint="جمع چهار جزء سیاست نقدینگی" tone={reserveTotal > 0 ? "positive" : "warning"} />
      </div>

      <Panel title="ذخیره سرمایه در گردش" subtitle="این مبالغ از وجه قابل تقسیم کنار گذاشته می‌شوند؛ همه ورودی‌ها مستقیم به تومان هستند.">
        <form className="fcc-form-grid" onSubmit={saveReserve}>
          <MoneyInput label="ذخیره ثابت پایه" value={reserve.fixedAmountToman} onValueChange={(value) => setReserve({ ...reserve, fixedAmountToman: value ?? 0 })} />
          <MoneyInput label="بودجه خرید دان سبز" value={reserve.greenBeanBudgetToman} onValueChange={(value) => setReserve({ ...reserve, greenBeanBudgetToman: value ?? 0 })} />
          <MoneyInput label="بودجه خریدهای کارگاه" value={reserve.workshopBudgetToman} onValueChange={(value) => setReserve({ ...reserve, workshopBudgetToman: value ?? 0 })} />
          <MoneyInput label="حاشیه اطمینان نقدی" value={reserve.safetyBufferToman} onValueChange={(value) => setReserve({ ...reserve, safetyBufferToman: value ?? 0 })} />
          <div className="fcc-reserve-total fcc-field-wide"><span>جمع ذخیره پیشنهادی</span><strong dir="ltr">{toman(reserveTotal)}</strong></div>
          <div className="fcc-field-wide"><button className="fcc-button is-primary" type="submit" disabled={busyKey === "working-capital"}>{busyKey === "working-capital" ? "در حال ذخیره…" : "ذخیره سیاست نقدینگی"}</button></div>
        </form>
      </Panel>

      <Panel title={lock.locked ? "بازگشایی کنترل‌شده دوره" : "بستن ماه مالی"} subtitle={lock.locked ? "رویداد بستن حذف نمی‌شود؛ دلیل بازگشایی به تاریخچه افزوده خواهد شد." : "بعد از کنترل مانده حساب، بدهی‌ها و پرداخت سرمایه‌گذار، دوره را قفل کنید."}>
        {!periodEnded && !lock.locked && <div className="fcc-alert is-info"><b>این ماه هنوز تمام نشده است.</b><span>بستن ماه جاری تا پایان آخرین روز ماه غیرفعال است؛ ماه پایان‌یافته را انتخاب کنید.</span></div>}
        <form className="fcc-period-action" onSubmit={submitPeriod}>
          <NoteField label={lock.locked ? "دلیل اجباری بازگشایی" : "یادداشت بستن دوره"} value={closeNote} required={lock.locked} placeholder={lock.locked ? "مثلاً اصلاح فاکتور شماره…" : "نتیجه کنترل‌ها یا نکته مهم این ماه…"} onChange={setCloseNote} />
          <button className={`fcc-button ${lock.locked ? "is-danger" : "is-primary"}`} type="submit" disabled={busyKey === `period:${periodKey}` || (!periodEnded && !lock.locked)}>{busyKey === `period:${periodKey}` ? "در حال ثبت…" : lock.locked ? "بازگشایی با ثبت دلیل" : "بستن و قفل‌کردن دوره"}</button>
        </form>
      </Panel>

      <Panel title="تاریخچه تغییر وضعیت" subtitle="این تاریخچه عمداً قابل حذف و ویرایش نیست؛ اصلاح فقط با رویداد بازگشایی ثبت می‌شود.">
        <div className="fcc-timeline">
          {[...lock.history].reverse().map((event: Row) => {
            const closed = event.status === "closed";
            const snapshot = event.snapshot || null;
            return <article key={event.id || `${event.eventAt}-${event.index}`}><span className={closed ? "is-closed" : "is-opened"} /><div><b>{closed ? "دوره بسته شد" : "دوره بازگشایی شد"}</b><small>{event.eventAt ? new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(event.eventAt)) : "زمان ثبت نشده"}</small><p>{event.note || event.reason || "بدون توضیح"}</p>{snapshot && <dl className="fcc-close-snapshot"><div><dt>فروش</dt><dd>{toman(snapshot.revenueToman)}</dd></div><div><dt>سود خالص</dt><dd>{toman(snapshot.operatingProfitToman)}</dd></div><div><dt>تعهد سرمایه‌گذار</dt><dd>{toman(snapshot.investorObligationToman)}</dd></div><div><dt>سود قابل تقسیم</dt><dd>{toman(snapshot.ownersPoolToman)}</dd></div><div><dt>مانده حساب‌ها</dt><dd>{toman(snapshot.accountBalanceToman)}</dd></div><div><dt>بدهی تأمین‌کنندگان</dt><dd>{toman(snapshot.supplierPayableToman)}</dd></div></dl>}</div></article>;
          })}
          {!lock.history.length && <Empty>برای این ماه رویدادی ثبت نشده است.</Empty>}
        </div>
      </Panel>
    </div>
  );
}

const sectionCopy: Record<FinancialControlSection, { eyebrow: string; title: string; subtitle: string }> = {
  accounts: {
    eyebrow: "کنترل نقدینگی",
    title: "حساب‌ها و گردش واقعی پول",
    subtitle: "مانده حساب‌ها را دستی و قابل‌پیگیری نگه دارید؛ برنامه به بانک متصل نیست.",
  },
  suppliers: {
    eyebrow: "دفتر معین خرید",
    title: "بدهی تأمین‌کنندگان",
    subtitle: "صورتحساب، سررسید و پرداخت هر تأمین‌کننده را یک‌جا کنترل کنید.",
  },
  investors: {
    eyebrow: "تعهدات سرمایه",
    title: "سرمایه‌گذاران و سود قراردادها",
    subtitle: "وعده سرمایه را از مبلغ واقعاً دریافت‌شده جدا کنید تا سود اشتباه محاسبه نشود.",
  },
  periods: {
    eyebrow: "کنترل ماهانه",
    title: "بستن دوره و ذخیره سرمایه در گردش",
    subtitle: "اعداد تأییدشده را قفل کنید و پول لازم برای ادامه کارگاه را کنار بگذارید.",
  },
};

export default function FinancialControlCenter(props: FinancialControlCenterProps) {
  const [busyKey, setBusyKey] = useState("");
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const copy = sectionCopy[props.section];

  const perform: Perform = async (key, action, successMessage) => {
    setBusyKey(key);
    setNotice(null);
    try {
      await action();
      setNotice({ tone: "success", text: successMessage });
      return true;
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "ثبت تغییر انجام نشد؛ دوباره تلاش کنید.",
      });
      return false;
    } finally {
      setBusyKey("");
    }
  };

  return (
    <div className="financial-control-center" dir="rtl">
      <header className="fcc-hero">
        <div>
          <span>{copy.eyebrow}</span>
          <h2>{copy.title}</h2>
          <p>{copy.subtitle}</p>
        </div>
        <div className="fcc-live-mark"><i /><span>آخرین محاسبه</span><b>{faDate(todayInTehran())}</b></div>
      </header>

      {notice && (
        <div className={`fcc-notice is-${notice.tone}`} role="status">
          <span>{notice.tone === "success" ? "✓" : "!"}</span>
          <p>{notice.text}</p>
          <button type="button" aria-label="بستن پیام" onClick={() => setNotice(null)}>×</button>
        </div>
      )}

      {props.section === "accounts" && <AccountsSection {...props} perform={perform} busyKey={busyKey} />}
      {props.section === "suppliers" && <SuppliersSection {...props} perform={perform} busyKey={busyKey} />}
      {props.section === "investors" && <InvestorsSection {...props} perform={perform} busyKey={busyKey} />}
      {props.section === "periods" && <PeriodsSection {...props} perform={perform} busyKey={busyKey} />}
    </div>
  );
}
