import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the secure Bahar Coffee shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<html lang="fa" dir="rtl">/i);
  assert.match(html, /<title>داشبورد قهوه بحار<\/title>/i);
  assert.match(html, /مدیریت مالی، فروش و انبار قهوه بحار/);
  assert.match(html, /cloud-loading/);
  assert.match(html, /در حال بررسی ورود امن/);
});

test("keeps desktop persistence sandboxed and private data out of source", async () => {
  const [main, preload, desktopHtml, packageJson, gitignore, coffeeApp, invoiceModal, invoiceCss, analytics, financialControls, managementReports, paymentAccounts, payments, currency, priceMonitor] =
    await Promise.all([
      readFile(new URL("../desktop/main.mjs", import.meta.url), "utf8"),
      readFile(new URL("../desktop/preload.cjs", import.meta.url), "utf8"),
      readFile(new URL("../desktop/renderer/index.html", import.meta.url), "utf8"),
      readFile(new URL("../package.json", import.meta.url), "utf8"),
      readFile(new URL("../.gitignore", import.meta.url), "utf8"),
      readFile(new URL("../app/components/CoffeeApp.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/components/InvoiceModal.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/invoice.css", import.meta.url), "utf8"),
      readFile(new URL("../app/components/Analytics.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/components/FinancialControlCenter.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/components/ManagementReports.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/payment-accounts.mjs", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/payments.mjs", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/currency.mjs", import.meta.url), "utf8"),
      readFile(new URL("../desktop/price-monitor.mjs", import.meta.url), "utf8"),
    ]);

  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
  assert.match(main, /requestSingleInstanceLock/);
  assert.match(main, /preload\.cjs/);
  assert.match(main, /enqueueRecoveringOperation\(saveQueue,task\)/);
  assert.match(main, /queuedRestore=\(p\)=>enqueue\(\(\)=>store\.restoreBackup\(p\)\)/);
  assert.match(main, /restore:\s*\(_,\s*p\)\s*=>\s*queuedRestore\(p\)/);
  assert.match(preload, /contextBridge\.exposeInMainWorld/);
  assert.match(desktopHtml, /Content-Security-Policy/);
  assert.match(desktopHtml, /connect-src 'none'/);
  assert.match(packageJson, /Bahar-Coffee-Setup/);
  assert.match(packageJson, /Bahar-Coffee-Portable/);
  assert.match(packageJson, /desktop\/price-monitor\.mjs/);
  assert.match(packageJson, /desktop\/operation-queue\.mjs/);
  assert.match(gitignore, /\/release\//);
  assert.match(gitignore, /\*\.sqlite/);
  assert.match(main, /prices:sync/);
  assert.match(main, /syncPublicPriceSources/);
  assert.match(preload, /syncSupplierPrices/);
  assert.match(coffeeApp, /restoreInProgressRef\.current/);
  assert.match(coffeeApp, /await desktopSaveQueueRef\.current\.catch/);
  assert.match(coffeeApp, /تاریخ قیمت نمی‌تواند آینده باشد/);
  assert.match(coffeeApp, /قیمت فروش هر کیلو/);
  assert.match(coffeeApp, /قیمت هر کیلو \(تومان\)/);
  assert.match(coffeeApp, /Math\.round\(\+form\.price \* 1000\)/);
  assert.match(coffeeApp, /price = Math\.round\(priceThousand \* 1000\)/);
  assert.match(coffeeApp, /همه مبالغ به تومان/);
  assert.match(coffeeApp, /\* 1_000_000/);
  assert.match(currency, /formatTomanNumber/);
  assert.match(currency, /replace\(\/[,]\/g, "\."\)/);
  assert.match(invoiceModal, /getPaymentAccounts/);
  assert.match(invoiceModal, /یکی از حساب‌های زیر/);
  assert.match(invoiceModal, /invoice\.discountAmount/);
  assert.match(invoiceModal, /invoice\.invoiceNote/);
  assert.match(invoiceModal, /paymentAllocations/);
  assert.match(invoiceModal, /پرداخت‌های این فاکتور/);
  assert.match(invoiceModal, /toBlob/);
  assert.match(invoiceModal, /skipFonts:\s*true/);
  assert.match(invoiceModal, /downloadBlob/);
  assert.match(invoiceModal, /getInvoiceFilename/);
  assert.match(invoiceModal, /toFaDate\(String\(invoice\.date/);
  assert.match(invoiceModal, /replace\(\/\\\/\/g, "-"\)/);
  assert.doesNotMatch(invoiceModal, /toPng/);
  assert.match(invoiceCss, /size:\s*A5 portrait/);
  assert.match(invoiceCss, /invoice-sheet--capture/);
  assert.doesNotMatch(invoiceCss, /size:\s*A4/);
  assert.match(coffeeApp, /مبلغ نهایی قابل پرداخت پس از تخفیف/);
  assert.match(coffeeApp, /گردش حساب‌ها/);
  assert.match(coffeeApp, /paymentAccountId/);
  assert.match(coffeeApp, /trackingRef/);
  assert.match(coffeeApp, /کل بدهی فعلی مشتری/);
  assert.match(coffeeApp, /بدهی پس از ثبت/);
  assert.match(coffeeApp, /تأیید می‌کنم مبلغ مازاد به اعتبار مشتری اضافه شود/);
  assert.match(coffeeApp, /customerId:\s*customer\?\.id\s*\?\?\s*null/);
  assert.match(coffeeApp, /amountToman:\s*Math\.round\(receiptAmount \* 1_000_000\)/);
  assert.match(coffeeApp, /تاریخ دریافت نمی‌تواند آینده باشد/);
  assert.match(coffeeApp, /overpaymentConfirmationKey/);
  assert.match(coffeeApp, /receiptCustomerId/);
  assert.match(coffeeApp, /receiptPreviewId/);
  assert.match(coffeeApp, /یک دریافت کاملاً مشابه قبلاً ثبت شده است/);
  assert.match(coffeeApp, /rebaseWorkspaceState/);
  assert.match(coffeeApp, /cloudPendingRemoteRef/);
  assert.match(coffeeApp, /workspaceStatesEqual/);
  assert.doesNotMatch(coffeeApp, /remote\.updated_by\s*===/);
  assert.match(payments, /buildPaymentLedger/);
  assert.match(coffeeApp, /undoAction/);
  assert.match(coffeeApp, /تا ۳۰ ثانیه امکان بازگردانی دارید/);
  assert.match(coffeeApp, /investorMonthlyPayment/);
  assert.match(financialControls, /مبلغ واقعاً دریافت‌شده/);
  assert.match(financialControls, /سود ثابت ماهانه/);
  assert.match(financialControls, /قرارداد پایان یافته/);
  assert.match(managementReports, /تعهد سرمایه‌گذار/);
  assert.match(coffeeApp, /سود قابل تقسیم ماه/);
  assert.match(coffeeApp, /سود قابل اعتماد نیست/);
  assert.match(coffeeApp, /بهای دان مصرف‌شده با افت ۱۲٪/);
  assert.match(coffeeApp, /قابل محاسبه نیست/);
  assert.match(analytics, /تحلیل سود متوقف شد/);
  assert.doesNotMatch(coffeeApp, /سهم شریک \(%\)|کمیسیون شریک|ثبت پرداخت سهم ۵٪ شریک/);
  assert.doesNotMatch([coffeeApp, invoiceModal, analytics].join("\n"), /هزار تومان|میلیون تومان|م\.ت/);
  assert.match(coffeeApp, /aria-sort=/);
  assert.match(coffeeApp, /sortSupplierRows/);
  assert.match(coffeeApp, /signInWithPassword/);
  assert.match(coffeeApp, /bahar_workspaces/);
  assert.match(priceMonitor, /MAX_BYTES\s*=\s*2\s*\*\s*1024\s*\*\s*1024/);
  assert.match(priceMonitor, /URL_NOT_ALLOWED/);
  assert.match(priceMonitor, /redirect:\s*"manual"/);

  const source = [main, preload, desktopHtml, packageJson, coffeeApp, invoiceModal, paymentAccounts, payments].join("\n");
  assert.doesNotMatch(source, /\b\d{4}\s+\d{4}\s+\d{4}\s+\d{4}\b/);
  assert.doesNotMatch(source, /\b\d{16}\b/);
  assert.doesNotMatch(source, /\bIR\d{24}\b/);
  assert.doesNotMatch(source, /\b09\d{9}\b/);
});
