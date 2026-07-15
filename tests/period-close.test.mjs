import assert from "node:assert/strict";
import test from "node:test";
import { preparePeriodClose } from "../app/lib/period-close.mjs";

test("prepares a fixed immutable month snapshot only from complete source data", () => {
  const result = preparePeriodClose({
    purchases: [{
      id: "paid", date: "2026-07-01", supplier: "A", bean: "A",
      kg: 10, totalToman: 10_000_000, paymentStatus: "paid", payableTracked: true,
    }],
    sales: [], receipts: [], checks: [], expenses: [],
    investors: [{
      id: "promise", name: "هنوز واریز نکرده", status: "pending",
      expectedAmountToman: 1_000_000_000, returnType: "fixed",
      monthlyFixedAmountToman: 50_000_000,
    }],
    settings: {
      split: 50,
      paymentAccounts: [{
        id: "bank", bank: "ملی", openingDate: "2026-06-22",
        openingBalanceToman: 100_000_000,
      }],
      workingCapitalReserve: {
        fixedAmountToman: 0, greenBeanBudgetToman: 20_000_000,
        workshopBudgetToman: 5_000_000, safetyBufferToman: 5_000_000,
      },
    },
  }, { periodKey: "1405-04" });

  assert.equal(result.ready, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.snapshot.accountBalanceToman, 100_000_000);
  assert.equal(result.snapshot.investorObligationToman, 0);
  assert.equal(result.snapshot.workingCapitalReserveToman, 30_000_000);
  assert.equal(result.snapshot.workingCapitalReserve.greenBeanBudgetToman, 20_000_000);
  assert.equal(result.bounds.from, "2026-06-22");
  assert.equal(result.bounds.to, "2026-07-22");
});

test("blocks closing when balances, purchase settlement, destinations or reserve are incomplete", () => {
  const result = preparePeriodClose({
    purchases: [{ id: "unknown", date: "2026-07-01", totalToman: 12_000_000 }],
    receipts: [{
      id: "receipt", date: "2026-07-02", customer: "A",
      amountToman: 5_000_000, method: "کارت‌به‌کارت",
    }],
    sales: [], checks: [], expenses: [], investors: [],
    settings: { paymentAccounts: [{ id: "bank", bank: "ملی" }] },
  }, { periodKey: "1405-04" });

  assert.equal(result.ready, false);
  assert.deepEqual(result.blockers.map((row) => row.code), [
    "account_balances_incomplete",
    "supplier_settlement_unverified",
    "receipts_unassigned",
    "working_capital_missing",
  ]);
});

test("requires every working-capital component to be explicitly recorded, including zero", () => {
  const result = preparePeriodClose({
    sales: [], purchases: [], receipts: [], checks: [], expenses: [], investors: [],
    settings: {
      paymentAccounts: [{
        id: "bank", bank: "ملی", openingDate: "2026-06-22",
        openingBalanceToman: 0,
      }],
      workingCapitalReserve: {},
    },
  }, { periodKey: "1405-04" });

  assert.equal(result.ready, false);
  assert.equal(result.snapshot.workingCapitalReserveToman, null);
  assert.ok(result.blockers.some((row) => row.code === "working_capital_missing"));
});

test("blocks closing a month while a receipt needs date or id repair", () => {
  const result = preparePeriodClose({
    sales: [], purchases: [], checks: [], expenses: [], investors: [],
    receipts: [{ id: "broken", date: "", customer: "A", amount: 10, method: "نقدی" }],
    settings: {
      paymentAccounts: [{
        id: "bank", bank: "ملی", openingDate: "2026-06-22", openingBalanceToman: 0,
      }],
      workingCapitalReserve: {
        fixedAmountToman: 0, greenBeanBudgetToman: 0,
        workshopBudgetToman: 0, safetyBufferToman: 0,
      },
    },
  }, { periodKey: "1405-04" });

  assert.equal(result.ready, false);
  assert.ok(result.blockers.some((row) => row.code === "receipts_need_repair"));
});

test("does not close a received investor case without actual dated funding", () => {
  const result = preparePeriodClose({
    sales: [], purchases: [], receipts: [], checks: [], expenses: [],
    investors: [{
      id: "invalid-funded", status: "received", receivedAmountToman: 1_000_000_000,
      returnType: "fixed", monthlyFixedAmountToman: 50_000_000,
    }],
    settings: {
      paymentAccounts: [{
        id: "bank", bank: "ملی", openingDate: "2026-06-22",
        openingBalanceToman: 0,
      }],
      workingCapitalReserve: {
        fixedAmountToman: 0, greenBeanBudgetToman: 0,
        workshopBudgetToman: 0, safetyBufferToman: 0,
      },
    },
  }, { periodKey: "1405-04" });

  assert.equal(result.ready, false);
  assert.ok(result.blockers.some((row) => row.code === "investor_terms_incomplete"));
});

test("blocks unreconciled investor payments instead of silently treating them as settled", () => {
  const result = preparePeriodClose({
    sales: [], purchases: [], receipts: [], checks: [], expenses: [],
    investors: [{ id: "promise", status: "pending" }],
    investorPayments: [{
      id: "orphan-payment", investorId: "promise", periodKey: "1405-04",
      date: "2026-07-01", amountToman: 10_000_000,
    }],
    settings: {
      paymentAccounts: [{
        id: "bank", bank: "ملی", openingDate: "2026-06-22",
        openingBalanceToman: 100_000_000,
      }],
      workingCapitalReserve: {
        fixedAmountToman: 0, greenBeanBudgetToman: 0,
        workshopBudgetToman: 0, safetyBufferToman: 0,
      },
    },
  }, { periodKey: "1405-04" });

  assert.equal(result.ready, false);
  assert.equal(result.snapshot.investorUnallocatedPaymentsToman, 10_000_000);
  assert.ok(result.blockers.some((row) => row.code === "investor_payments_unallocated"));
});

test("freezes the profit bridge in direct toman and deducts investor return before owner withdrawals", () => {
  const result = preparePeriodClose({
    sales: [{
      id: "sale", date: "2026-07-01", customer: "A",
      total: 100, cogsTotal: 40, cogsComplete: true,
    }],
    receipts: [{
      id: "cash", date: "2026-07-02", customer: "A",
      amount: 100, method: "نقدی",
    }],
    checks: [], purchases: [],
    expenses: [
      { id: "workshop", date: "2026-07-03", amount: 10, category: "workshop" },
      { id: "kaveh", date: "2026-07-04", amount: 5, category: "withdrawal_kaveh" },
      { id: "tohid", date: "2026-07-05", amount: 3, category: "withdrawal_tohid" },
    ],
    investors: [{
      id: "funded", status: "received", receivedDate: "2026-06-22",
      receivedAmountToman: 1_000_000_000, returnType: "fixed",
      monthlyFixedAmountToman: 50_000_000,
    }],
    settings: {
      split: 50,
      paymentAccounts: [{
        id: "bank", bank: "ملی", openingDate: "2026-06-22",
        openingBalanceToman: 200_000_000,
      }],
      workingCapitalReserve: {
        fixedAmountToman: 0, greenBeanBudgetToman: 0,
        workshopBudgetToman: 0, safetyBufferToman: 0,
      },
    },
  }, { periodKey: "1405-04" });

  assert.equal(result.ready, true);
  assert.equal(result.snapshot.revenueToman, 100_000_000);
  assert.equal(result.snapshot.cogsToman, 40_000_000);
  assert.equal(result.snapshot.expensesToman, 10_000_000);
  assert.equal(result.snapshot.operatingProfitToman, 50_000_000);
  assert.equal(result.snapshot.investorObligationToman, 50_000_000);
  assert.equal(result.snapshot.ownersPoolToman, 0);
  assert.equal(result.snapshot.kavehBalanceToman, -5_000_000);
  assert.equal(result.snapshot.tohidBalanceToman, -3_000_000);
  assert.equal(result.snapshot.receivablesToman, 0);
  assert.deepEqual(result.warnings.map((row) => row.code), ["investor_outstanding"]);
});
