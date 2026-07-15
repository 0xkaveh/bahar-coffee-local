import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPaymentLedger,
  CASH_DESTINATION_ID,
  UNASSIGNED_DESTINATION_ID,
} from "../app/lib/payments.mjs";
import { buildCustomerLedger } from "../app/lib/accounting.mjs";
import { calculateFinancials } from "../app/lib/finance.mjs";

const close = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

const settings = {
  paymentAccounts: [
    { id: "bank-a", bank: "بانک نمونه", accountHolder: "شریک اول", card: "1111222233334444", enabled: true },
    { id: "bank-b", bank: "بانک دوم", accountHolder: "شریک دوم", card: "", enabled: true },
  ],
};

test("builds a destination-aware receipt and cleared-check ledger", () => {
  const ledger = buildPaymentLedger({
    settings,
    receipts: [
      { id: "r1", date: "2026-07-01", customer: "A", saleId: "s1", amount: 10, method: "کارت به کارت", paymentAccountId: "bank-a", trackingRef: "ref-1" },
      { id: "r2", date: "2026-07-02", customer: "B", amount: 3, method: "نقدی" },
      { id: "legacy", date: "2026-07-03", customer: "C", amount: 2, method: "بانک" },
    ],
    checks: [
      { id: "c1", receivedDate: "2026-06-20", clearedDate: "2026-07-04", customer: "A", amount: 5, status: "وصول‌شده", paymentAccountId: "bank-b", checkNumber: "ch-1" },
      { id: "pending", receivedDate: "2026-07-04", customer: "A", amount: 9, status: "نزد ما" },
    ],
  });

  close(ledger.total, 20);
  close(ledger.totalBank, 15);
  close(ledger.totalCash, 3);
  close(ledger.totalUnassigned, 2);
  close(ledger.totalsByDestination["bank-a"].amount, 10);
  close(ledger.totalsByDestination["bank-b"].amount, 5);
  close(ledger.totalsByDestination[CASH_DESTINATION_ID].amount, 3);
  close(ledger.totalsByDestination[UNASSIGNED_DESTINATION_ID].amount, 2);
  assert.equal(ledger.rows.find((row) => row.id === "c1").trackingRef, "ch-1");
  assert.equal(ledger.rows.some((row) => row.id === "pending"), false);
});

test("filters ledger totals by inclusive date range", () => {
  const ledger = buildPaymentLedger({
    settings,
    receipts: [
      { id: "before", date: "2026-06-30", amount: 1, method: "نقدی" },
      { id: "inside", date: "2026-07-01", amount: 2, method: "نقدی" },
      { id: "after", date: "2026-07-02", amount: 4, method: "نقدی" },
    ],
    checks: [],
  }, { from: "2026-07-01", to: "2026-07-01" });

  assert.deepEqual(ledger.rows.map((row) => row.id), ["inside"]);
  close(ledger.total, 2);
});

test("excludes invalid-date payments consistently from cash and customer debt", () => {
  const data = {
    settings,
    customers: [{ id: "c1", name: "A" }],
    sales: [{ id: "s1", date: "2026-07-01", customer: "A", total: 100 }],
    receipts: [
      { id: "valid", date: "2026-07-02", customerId: "c1", customer: "A", amount: 50, method: "نقدی" },
      { id: "missing", date: "", customerId: "c1", customer: "A", amount: 100, method: "نقدی" },
      { id: "impossible", date: "2026-02-31", customerId: "c1", customer: "A", amount: 100, method: "نقدی" },
    ],
    checks: [],
  };
  const payments = buildPaymentLedger(data, { from: "2026-07-01", to: "2026-07-31" }),
    customers = buildCustomerLedger(data, { asOf: "2026-07-31" });

  close(payments.total, 50);
  close(customers.totals.receivables, 50);
  assert.equal(payments.anomalies.length, 2);
  assert.deepEqual(payments.anomalies.map((row) => row.id), ["missing", "impossible"]);
});

test("deduplicates payment ids consistently across cash and customer ledgers", () => {
  const data = {
    settings,
    customers: [{ id: "c1", name: "A" }],
    sales: [{ id: "s1", date: "2026-07-01", customerId: "c1", customer: "A", total: 100 }],
    receipts: [
      { id: "same", date: "2026-07-02", customerId: "c1", customer: "A", amount: 30, method: "نقدی" },
      { id: "same", date: "2026-07-03", customerId: "c1", customer: "A", amount: 30, method: "نقدی" },
    ],
    checks: [],
  };
  const payments = buildPaymentLedger(data, { to: "2026-07-31" }),
    customers = buildCustomerLedger(data, { asOf: "2026-07-31" });

  close(payments.total, 30);
  close(customers.clearedEvents.reduce((sum, row) => sum + row.amount, 0), 30);
  close(customers.totals.receivables, 70);
  assert.equal(payments.rows.length, 1);
  assert.ok(payments.anomalies.some((row) => row.reason === "duplicate-id"));
});

test("does not treat a future cleared check as current cash or settled debt", () => {
  const data = {
    settings: { ...settings, split: 50 },
    customers: [{ id: "c1", name: "A" }],
    sales: [{
      id: "s1", date: "2026-07-01", customerId: "c1", customer: "A",
      total: 100, cogsTotal: 40, cogsComplete: true,
    }],
    receipts: [], expenses: [], purchases: [],
    checks: [{
      id: "future-check", receivedDate: "2026-07-10", clearedDate: "2026-07-20",
      customerId: "c1", customer: "A", amount: 100, status: "وصول‌شده",
      paymentAccountId: "bank-a",
    }],
  };
  const payments = buildPaymentLedger(data, { to: "2026-07-15" }),
    financials = calculateFinancials(data, { to: "2026-07-15" });

  close(payments.total, 0);
  close(financials.clearedCash, 0);
  close(financials.receivables, 100);
  close(financials.distributable, 0);
});
