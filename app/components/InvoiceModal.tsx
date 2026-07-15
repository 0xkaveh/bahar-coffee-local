"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toFaDate } from "./JalaliDateInput";
import { getSaleItems } from "../lib/finance.mjs";
import {
  formatCardNumber,
  formatIban,
  getPaymentAccounts,
  isValidIranianCard,
  isValidIranianIban,
} from "../lib/payment-accounts.mjs";
import { formatTomanNumber } from "../lib/currency.mjs";

type Row = Record<string, any>;

type InvoiceModalProps = {
  invoice: Row;
  settings: Row;
  products?: Row[];
  paidAmount?: number;
  remainingAmount?: number;
  previousBalance?: number;
  totalPayable?: number;
  paymentAllocations?: Row[];
  onClose: () => void;
};

const moneyThousand = (value: number) =>
  formatTomanNumber((Number(value) || 0) * 1_000_000);
const kilograms = (value: number) =>
  new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 }).format(
    Number(value) || 0,
  );
const thousandToman = (value: number) =>
  formatTomanNumber(Number(value) || 0);

const stableHash = (value: string) => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, "0").slice(-6);
};

export const getInvoiceNumber = (invoice: Row) => {
  const date = String(invoice.date || "0000-00-00").replace(/-/g, "");
  const identity = String(
    invoice.invoiceNumber ||
      invoice.id ||
      `${invoice.date}|${invoice.customer}|${invoice.product}|${invoice.total}`,
  );
  return invoice.invoiceNumber || `BH-${date}-${stableHash(identity)}`;
};

const safeFilenamePart = (
  value: unknown,
  fallback: string,
  maxLength = 70,
) => {
  const safe = String(value || "")
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/g, "")
    .trim();
  return (safe || fallback).slice(0, maxLength).trim();
};

export const getInvoiceFilename = (invoice: Row, invoiceNumber: string) => {
  const customer = safeFilenamePart(invoice.customer, "مشتری"),
    jalaliDate = safeFilenamePart(
      toFaDate(String(invoice.date || "")).replace(/\//g, "-"),
      safeFilenamePart(invoice.date, "بدون تاریخ", 20),
      20,
    ),
    number = safeFilenamePart(invoiceNumber, "فاکتور", 60);
  return `${customer} - ${jalaliDate} - ${number}.png`;
};

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const waitForPaint = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

const inlineLoadedImages = async (root: HTMLElement) => {
  const restores: Array<() => void> = [];

  for (const image of root.querySelectorAll<HTMLImageElement>("img")) {
    if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0)
      continue;

    try {
      const rect = image.getBoundingClientRect(),
        width = Math.max(1, Math.round(rect.width * 2)),
        height = Math.max(1, Math.round(rect.height * 2)),
        canvas = document.createElement("canvas"),
        context = canvas.getContext("2d");
      if (!context) continue;

      canvas.width = width;
      canvas.height = height;
      const scale = Math.min(
          width / image.naturalWidth,
          height / image.naturalHeight,
        ),
        drawWidth = image.naturalWidth * scale,
        drawHeight = image.naturalHeight * scale;
      context.drawImage(
        image,
        (width - drawWidth) / 2,
        (height - drawHeight) / 2,
        drawWidth,
        drawHeight,
      );

      const originalSrc = image.getAttribute("src"),
        originalSrcset = image.getAttribute("srcset");
      image.removeAttribute("srcset");
      image.setAttribute("src", canvas.toDataURL("image/png"));
      restores.push(() => {
        if (originalSrc == null) image.removeAttribute("src");
        else image.setAttribute("src", originalSrc);
        if (originalSrcset == null) image.removeAttribute("srcset");
        else image.setAttribute("srcset", originalSrcset);
      });
      await image.decode?.().catch(() => undefined);
    } catch (error) {
      console.warn("[invoice-image] Could not inline an image", error);
    }
  }

  return () => {
    for (const restore of restores.reverse()) restore();
  };
};

export default function InvoiceModal({
  invoice,
  settings,
  products = [],
  paidAmount,
  remainingAmount,
  previousBalance = 0,
  totalPayable,
  paymentAllocations = [],
  onClose,
}: InvoiceModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const invoiceNumber = useMemo(() => getInvoiceNumber(invoice), [invoice]);
  const total = Math.max(Number(invoice.total) || 0, 0);
  const paid = Math.min(
    Math.max(
      Number(
        paidAmount ??
          invoice.paidAmount ??
          invoice.allocatedAmount ??
          invoice._allocated ??
          0,
      ) || 0,
      0,
    ),
    total,
  );
  const remaining = Math.max(
    Number(remainingAmount ?? invoice.remainingAmount ?? total - paid) || 0,
    0,
  );
  const status =
    remaining <= 0.000001
      ? "تسویه‌شده"
      : paid > 0
        ? "پرداخت بخشی"
        : "پرداخت‌نشده";
  const statusClass =
    remaining <= 0.000001 ? "paid" : paid > 0 ? "partial" : "unpaid";
  const items = getSaleItems(invoice).map((item: Row) => {
    const pricePerKg = Number(item.pricePerKg) || Number(products.find((product) => product.name === item.product)?.price) || 0,
      productTotal = Number(item.productTotal) || Number(item.kg) * pricePerKg / 1e6;
    return { ...item, pricePerKg, productTotal };
  });
  const productTotal = Math.max(items.reduce((sum: number, item: Row) => sum + Number(item.productTotal || 0), 0), 0),
    customerShipping = invoice.shippingPayer === "با مشتری" ? Math.max(Number(invoice.shippingCost) || 0, 0) : 0,
    listTotal = Math.max(Number(invoice.listTotal) || productTotal + customerShipping, 0),
    discountAmount = Math.max(Number(invoice.discountAmount) || listTotal - total, 0),
    prior = Math.max(Number(previousBalance) || 0, 0),
    payable = Math.max(Number(totalPayable ?? prior + remaining) || 0, 0),
    paymentAccounts = getPaymentAccounts(settings)
      .map((account: Row) => ({
        ...account,
        card: isValidIranianCard(account.card) ? account.card : "",
        iban: isValidIranianIban(account.iban) ? account.iban : "",
      }))
      .filter((account: Row) =>
        account.enabled !== false && account.showOnInvoice !== false && (account.card || account.iban),
      );
  const filename = getInvoiceFilename(invoice, invoiceNumber);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [onClose]);

  const createPng = async () => {
    const sheet = sheetRef.current;
    if (!sheet) throw new Error("INVOICE_NOT_READY");

    sheet.classList.add("invoice-sheet--capture");
    await waitForPaint();
    const restoreImages = await inlineLoadedImages(sheet);

    try {
      const { toBlob } = await import("html-to-image"),
        width = Math.ceil(sheet.getBoundingClientRect().width),
        height = Math.ceil(
          Math.max(sheet.scrollHeight, sheet.getBoundingClientRect().height),
        ),
        options = {
          width,
          height,
          canvasWidth: width,
          canvasHeight: height,
          cacheBust: false,
          skipFonts: true,
          backgroundColor: "#ffffff",
          filter: (node: HTMLElement) =>
            !(node instanceof HTMLImageElement) ||
            node.currentSrc.startsWith("data:") ||
            node.src.startsWith("data:"),
        };

      let lastError: unknown;
      for (const pixelRatio of [2, 1.5]) {
        try {
          const blob = await toBlob(sheet, { ...options, pixelRatio });
          if (blob) return blob;
          lastError = new Error("EMPTY_INVOICE_IMAGE");
        } catch (error) {
          lastError = error;
          console.warn(
            `[invoice-image] Capture at ${pixelRatio}x failed; retrying`,
            error,
          );
        }
      }
      throw lastError || new Error("INVOICE_IMAGE_FAILED");
    } finally {
      restoreImages();
      sheet.classList.remove("invoice-sheet--capture");
    }
  };

  const downloadPng = async () => {
    setBusy(true);
    setMessage("");
    try {
      downloadBlob(await createPng(), filename);
      setMessage("تصویر فاکتور دانلود شد.");
    } catch (error) {
      console.error("[invoice-image] Download failed", error);
      setMessage("ساخت تصویر فاکتور ناموفق بود؛ دوباره تلاش کنید.");
    } finally {
      setBusy(false);
    }
  };

  const sharePng = async () => {
    setBusy(true);
    setMessage("");
    try {
      const blob = await createPng();
      const file = new File([blob], filename, { type: "image/png" });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `فاکتور ${invoiceNumber}`,
          text: `${settings.businessFa || "قهوه بحار"} — ${invoice.customer || "مشتری"}`,
        });
        setMessage("فاکتور برای اشتراک آماده شد.");
      } else {
        downloadBlob(blob, filename);
        setMessage("اشتراک مستقیم پشتیبانی نمی‌شود؛ تصویر دانلود شد.");
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError")
        setMessage("اشتراک لغو شد.");
      else {
        console.error("[invoice-image] Share failed", error);
        setMessage("اشتراک مستقیم ناموفق بود؛ از گزینه دانلود تصویر استفاده کنید.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="invoice-modal"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="invoice-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invoice-title"
        ref={dialogRef}
      >
        <div className="invoice-actions no-print">
          <button ref={closeRef} type="button" onClick={onClose}>
            بستن
          </button>
          <span className="invoice-action-spacer" />
          <button type="button" disabled={busy} onClick={() => window.print()}>
            چاپ / PDF
          </button>
          <button type="button" disabled={busy} onClick={downloadPng}>
            {busy ? "در حال ساخت…" : "دانلود تصویر"}
          </button>
          <button className="primary" type="button" disabled={busy} onClick={sharePng}>
            اشتراک
          </button>
        </div>
        {message && (
          <p className="invoice-action-message no-print" aria-live="polite">
            {message}
          </p>
        )}
        <article className="invoice-sheet" ref={sheetRef}>
          <header className="invoice-brand">
            <div>
              <img src="./bahar-coffee-logo.png" alt="نشان قهوه بحار" />
              <div>
                <h2 id="invoice-title">{settings.businessFa || "قهوه بحار"}</h2>
                <b dir="ltr">{settings.businessEn || "BAHAR COFFEE"}</b>
              </div>
            </div>
            <div className="invoice-identity">
              <span>فاکتور فروش</span>
              <strong dir="ltr">{invoiceNumber}</strong>
              <small>{toFaDate(invoice.date)}</small>
            </div>
          </header>

          <section className="invoice-parties" aria-label="اطلاعات فروشنده و مشتری">
            <div>
              <span>فروشنده</span>
              <strong>{settings.businessFa || "قهوه بحار"}</strong>
              {settings.address && <p>{settings.address}</p>}
              {(settings.phone1 || settings.phone2) && (
                <p dir="ltr">{[settings.phone1, settings.phone2].filter(Boolean).join(" · ")}</p>
              )}
            </div>
            <div>
              <span>خریدار</span>
              <strong>{invoice.customer || "—"}</strong>
              {invoice.address && <p>{invoice.address}</p>}
              {invoice.roastLevel && <p>درجه رُست: {invoice.roastLevel}</p>}
            </div>
          </section>

          <div className="invoice-status-line">
            <span className={`invoice-status ${statusClass}`}>{status}</span>
            <span>تاریخ صدور: {toFaDate(invoice.date)}</span>
          </div>

          <div className="invoice-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>شرح</th>
                  <th>وزن</th>
                  <th>قیمت هر کیلو</th>
                  <th>مبلغ</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item: Row, index: number) => (
                  <tr key={item.id ?? `${item.product}-${index}`}>
                    <td>
                      <strong>{item.product || "—"}</strong>
                      {item.roastLevel && <small>رُست {item.roastLevel}</small>}
                    </td>
                    <td>{kilograms(item.kg)} کیلوگرم</td>
                    <td>{thousandToman(item.pricePerKg)} تومان</td>
                    <td>{moneyThousand(item.productTotal)} تومان</td>
                  </tr>
                ))}
                {Number(invoice.shippingCost) > 0 && (
                  <tr>
                    <td>
                      <strong>هزینه ارسال</strong>
                      <small>{invoice.shippingPayer || "پرداخت‌کننده مشخص نشده"}</small>
                    </td>
                    <td>—</td>
                    <td>—</td>
                    <td>
                      {invoice.shippingPayer === "با مشتری"
                        ? `${moneyThousand(invoice.shippingCost)} تومان`
                        : "با فروشنده"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <section className="invoice-summary" aria-label="جمع‌بندی فاکتور">
            <div>
              <span>جمع کالا</span>
              <b>{moneyThousand(productTotal)} تومان</b>
            </div>
            {invoice.shippingPayer === "با مشتری" && Number(invoice.shippingCost) > 0 && (
              <div>
                <span>ارسال</span>
                <b>{moneyThousand(invoice.shippingCost)} تومان</b>
              </div>
            )}
            {discountAmount > 0 && (
              <div className="invoice-discount">
                <span>تخفیف</span>
                <b>− {moneyThousand(discountAmount)} تومان</b>
              </div>
            )}
            <div className="invoice-total">
              <span>جمع نهایی</span>
              <strong>{moneyThousand(total)} تومان</strong>
            </div>
            <div>
              <span>پرداخت‌شده</span>
              <b>{moneyThousand(paid)} تومان</b>
            </div>
            <div className={remaining > 0 ? "invoice-remaining" : ""}>
              <span>مانده همین فاکتور</span>
              <b>{moneyThousand(remaining)} تومان</b>
            </div>
            <div>
              <span>مانده قبلی / سایر فاکتورها</span>
              <b>{moneyThousand(prior)} تومان</b>
            </div>
            <div className="invoice-payable">
              <span>کل مبلغ قابل پرداخت مشتری</span>
              <strong>{moneyThousand(payable)} تومان</strong>
            </div>
          </section>

          {paymentAllocations.length > 0 && (
            <section className="invoice-payments" aria-label="سابقه پرداخت‌های این فاکتور">
              <header>
                <span>پرداخت‌های این فاکتور</span>
                <strong>{moneyThousand(paymentAllocations.reduce((sum: number, row: Row) => sum + Number(row.amount || 0), 0))} تومان</strong>
              </header>
              <div className="invoice-payment-rows">
                {paymentAllocations.map((payment: Row, index: number) => (
                  <div key={`${payment.eventId || payment.date}-${index}`}>
                    <span>{toFaDate(payment.date)}</span>
                    <b>{payment.method || (payment.source === "check" ? "چک وصول‌شده" : "دریافت")}</b>
                    <span>{payment.paymentAccountLabel || "تعیین‌نشده"}</span>
                    <span dir="ltr">{payment.trackingRef || "—"}</span>
                    <strong>{moneyThousand(payment.amount)} تومان</strong>
                    {payment.note && <small>{payment.note}</small>}
                  </div>
                ))}
              </div>
            </section>
          )}

          {String(invoice.invoiceNote || "").trim() && (
            <section className="invoice-note" aria-label="یادداشت فاکتور">
              <span>یادداشت فاکتور</span>
              <p>{String(invoice.invoiceNote).trim()}</p>
            </section>
          )}

          {paymentAccounts.length > 0 && (
            <section className="invoice-bank" aria-label="اطلاعات پرداخت">
              <header>
                <span>اطلاعات پرداخت</span>
                <strong>یکی از حساب‌های زیر</strong>
              </header>
              <div className="invoice-bank-accounts">
                {paymentAccounts.map((account: Row, index: number) => (
                  <article className="invoice-bank-account" key={account.id || index}>
                    <div><strong>{account.bank || "حساب بانکی"}</strong>{account.accountHolder && <small>به نام {account.accountHolder}</small>}</div>
                    {account.card && <p><span>کارت</span><b dir="ltr">{formatCardNumber(account.card)}</b></p>}
                    {account.iban && <p><span>شبا</span><b dir="ltr">{formatIban(account.iban)}</b></p>}
                  </article>
                ))}
              </div>
            </section>
          )}

          <footer className="invoice-footer">
            <p>{settings.thanks || "از خرید شما سپاسگزاریم"}</p>
            <small>این فاکتور به‌صورت الکترونیکی صادر شده است.</small>
          </footer>
        </article>
      </div>
    </div>
  );
}
