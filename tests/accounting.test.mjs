import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCustomerLedger,
  calculateInvestorObligation,
  calculateInvestorSettlement,
  calculatePartnerBalances,
  EXPENSE_CATEGORIES,
  getExpenseEffect,
  normalizeCustomerName,
  summarizeExpenses,
  previousJalaaliMonthBounds,
} from "../app/lib/accounting.mjs";

const close = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("normalizes Persian and Arabic customer-name variants consistently", () => {
  assert.equal(
    normalizeCustomerName("  علی‌ کاظمی  "),
    normalizeCustomerName("علي كاظمي"),
  );
});

test("keeps one customer's credit separate from another customer's debt", () => {
  const ledger = buildCustomerLedger({
    sales: [
      { id: "a", date: "2026-07-01", customer: "A", total: 100 },
      { id: "b", date: "2026-07-01", customer: "B", total: 100 },
    ],
    receipts: [
      { id: "r1", date: "2026-07-02", customer: "A", amount: 200, method: "بانک" },
    ],
    checks: [],
  });

  close(ledger.totals.receivables, 100);
  close(ledger.totals.credit, 100);
  close(ledger.byCustomer["name:a"].debt, 0);
  close(ledger.byCustomer["name:a"].credit, 100);
  close(ledger.byCustomer["name:b"].debt, 100);
});

test("allocates partial receipts FIFO across only the same customer's invoices", () => {
  const ledger = buildCustomerLedger({
    sales: [
      { id: 2, date: "2026-07-02", customerId: "a", customer: "A", total: 50 },
      { id: 1, date: "2026-07-01", customerId: "a", customer: "A", total: 100 },
      { id: 3, date: "2026-07-01", customerId: "b", customer: "B", total: 70 },
    ],
    receipts: [
      { id: 1, date: "2026-07-03", customerId: "a", customer: "A", amount: 120, method: "نقدی" },
    ],
    checks: [],
  });
  const a = ledger.byCustomer["id:a"];

  assert.equal(a.invoices[0].saleId, 1);
  assert.equal(a.invoices[0].status, "paid");
  assert.equal(a.invoices[0].paidAt, "2026-07-03");
  close(a.invoices[0].allocations[0].amount, 100);
  close(a.invoices[1].paid, 20);
  assert.equal(a.invoices[1].status, "partial");
  close(a.debt, 30);
  close(ledger.byCustomer["id:b"].debt, 70);
});

test("applies a partial receipt to a legacy invoice missing customerId", () => {
  const ledger = buildCustomerLedger({
    customers: [{ id: "c1", name: "A" }],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "A", total: 100 },
    ],
    receipts: [
      {
        id: "r1",
        date: "2026-07-02",
        customerId: "c1",
        customer: "A",
        amount: 50,
        method: "بانک",
      },
    ],
    checks: [],
  });
  const invoice = ledger.invoices.find((row) => row.saleId === "s1");

  close(invoice.paid, 50);
  close(invoice.open, 50);
  close(ledger.totals.receivables, 50);
  close(ledger.totals.credit, 0);
  assert.equal(ledger.customers.length, 1);
  assert.equal(ledger.customers[0].customerId, "c1");
});

test("reconciles a legacy invoice when Persian and Arabic name letters differ", () => {
  const ledger = buildCustomerLedger({
    customers: [{ id: "c1", name: "علی کاظمی" }],
    sales: [{ id: "s1", date: "2026-07-01", customer: "علي كاظمي", total: 100 }],
    receipts: [{
      id: "r1",
      date: "2026-07-02",
      customerId: "c1",
      customer: "علی کاظمی",
      amount: 50,
      method: "بانک",
    }],
    checks: [],
  });

  close(ledger.totals.receivables, 50);
  close(ledger.totals.credit, 0);
  assert.equal(ledger.customers.length, 1);
});

test("ignores invalid and future rows when learning customer aliases", () => {
  const ledger = buildCustomerLedger({
    customers: [{ id: "c1", name: "A" }],
    sales: [{ id: "s1", date: "2026-07-01", customer: "A", total: 100 }],
    receipts: [
      { id: "valid", date: "2026-07-02", customerId: "c1", customer: "A", amount: 100 },
      { id: "invalid", date: "", customerId: "c2", customer: "A", amount: 100 },
      { id: "future", date: "2026-08-01", customerId: "c3", customer: "A", amount: 100 },
    ],
    checks: [],
  }, { asOf: "2026-07-15" });

  close(ledger.totals.receivables, 0);
  close(ledger.totals.credit, 0);
  assert.equal(ledger.customers.length, 1);
  assert.equal(ledger.customers[0].customerId, "c1");
});

test("uses a unique historical name alias to reconcile an id-backed customer", () => {
  const ledger = buildCustomerLedger({
    customers: [{ id: "c1", name: "نام جدید" }],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "نام قدیم", total: 100 },
    ],
    receipts: [
      {
        id: "r1",
        date: "2026-07-02",
        customerId: "c1",
        customer: "نام قدیم",
        amount: 50,
        method: "بانک",
      },
    ],
    checks: [],
  });

  close(ledger.invoices[0].open, 50);
  close(ledger.totals.credit, 0);
  assert.equal(ledger.customers.length, 1);
  assert.equal(ledger.customers[0].customer, "نام جدید");
});

test("honors a linked invoice across legacy name and customerId records", () => {
  const ledger = buildCustomerLedger({
    customers: [{ id: "c1", name: "A" }],
    sales: [
      { id: "old", date: "2026-07-01", customer: "A", total: 100 },
      { id: "target", date: "2026-07-02", customer: "A", total: 100 },
    ],
    receipts: [
      {
        id: "r1",
        date: "2026-07-03",
        customerId: "c1",
        customer: "A",
        saleId: "target",
        amount: 100,
        method: "بانک",
      },
    ],
    checks: [],
  });

  close(ledger.invoices.find((row) => row.saleId === "old").open, 100);
  close(ledger.invoices.find((row) => row.saleId === "target").open, 0);
  close(ledger.totals.receivables, 100);
  close(ledger.totals.credit, 0);
});

test("keeps only true surplus as customer credit after overpayment", () => {
  const ledger = buildCustomerLedger({
    customers: [{ id: "c1", name: "A" }],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "A", total: 100 },
    ],
    receipts: [
      {
        id: "r1",
        date: "2026-07-02",
        customerId: "c1",
        customer: "A",
        amount: 150,
        method: "بانک",
      },
    ],
    checks: [],
  });

  close(ledger.invoices[0].paid, 100);
  close(ledger.invoices[0].open, 0);
  close(ledger.totals.receivables, 0);
  close(ledger.totals.credit, 50);
  assert.equal(ledger.customers.length, 1);
});

test("does not merge an ambiguous duplicate customer name", () => {
  const ledger = buildCustomerLedger({
    customers: [
      { id: "c1", name: "A" },
      { id: "c2", name: "A" },
    ],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "A", total: 100 },
    ],
    receipts: [
      { id: "r1", date: "2026-07-02", customerId: "c1", customer: "A", amount: 50, method: "بانک" },
    ],
    checks: [],
  });

  close(ledger.totals.receivables, 100);
  close(ledger.totals.credit, 50);
  assert.equal(ledger.customers.length, 2);
});

test("allocates a linked receipt to its invoice first and carries only surplus to older debt", () => {
  const ledger = buildCustomerLedger({
    sales: [
      { id: "old", date: "2026-07-01", customerId: "a", customer: "A", total: 100 },
      { id: "target", date: "2026-07-02", customerId: "a", customer: "A", total: 100 },
    ],
    receipts: [{
      id: "r-target", date: "2026-07-03", customerId: "a", customer: "A",
      saleId: "target", amount: 120, method: "کارت به کارت",
      paymentAccountId: "account-2", trackingRef: "ref-42", note: "تسویه فاکتور دوم",
    }],
    checks: [],
  });
  const oldInvoice = ledger.invoices.find((invoice) => invoice.saleId === "old"),
    targetInvoice = ledger.invoices.find((invoice) => invoice.saleId === "target");

  close(targetInvoice.paid, 100);
  close(oldInvoice.paid, 20);
  assert.equal(targetInvoice.allocations[0].paymentAccountId, "account-2");
  assert.equal(targetInvoice.allocations[0].trackingRef, "ref-42");
  assert.equal(targetInvoice.allocations[0].note, "تسویه فاکتور دوم");
});

test("pending checks cover debt without paying it and cleared checks pay exactly once", () => {
  const base = {
    sales: [{ id: 1, date: "2026-07-01", customer: "A", total: 100 }],
    receipts: [
      { id: "check-copy", date: "2026-07-02", customer: "A", amount: 60, method: "چک" },
    ],
  };
  const pending = buildCustomerLedger({
    ...base,
    checks: [
      { id: "c1", receivedDate: "2026-07-02", due: "2026-07-20", customer: "A", amount: 60, status: "نزد ما" },
    ],
  });
  close(pending.totals.receivables, 100);
  close(pending.totals.pendingChecks, 60);
  close(pending.totals.pendingCoverage, 60);
  close(pending.totals.uncoveredReceivables, 40);

  const cleared = buildCustomerLedger({
    ...base,
    checks: [
      { id: "c1", receivedDate: "2026-07-02", clearedDate: "2026-07-04", customer: "A", amount: 60, status: "وصول‌شده" },
      { id: "c1", receivedDate: "2026-07-02", clearedDate: "2026-07-04", customer: "A", amount: 60, status: "وصول‌شده" },
    ],
  });
  close(cleared.totals.receivables, 40);
  close(cleared.totals.pendingChecks, 0);
  assert.equal(cleared.clearedEvents.length, 1);
});

test("never applies an undated receipt or cleared check to customer debt", () => {
  const ledger = buildCustomerLedger({
    sales: [{ id: "s1", date: "2026-07-01", customer: "A", total: 100 }],
    receipts: [
      { id: "r1", date: "", customer: "A", amount: 60, method: "بانک" },
      { id: "r2", date: "2026-02-31", customer: "A", amount: 100, method: "بانک" },
    ],
    checks: [{ id: "c1", customer: "A", amount: 40, status: "وصول‌شده" }],
  });

  close(ledger.totals.receivables, 100);
  close(ledger.totals.credit, 0);
  assert.equal(ledger.clearedEvents.length, 0);
});

test("reports invoice aging from dueDate and leaves legacy invoices in no-due-date", () => {
  const ledger = buildCustomerLedger(
    {
      sales: [
        { id: 1, date: "2026-06-01", dueDate: "2026-07-01", customer: "A", total: 10 },
        { id: 2, date: "2026-06-01", dueDate: "2026-06-30", customer: "A", total: 20 },
        { id: 3, date: "2026-07-01", customer: "A", total: 30 },
      ],
      receipts: [],
      checks: [],
    },
    { asOf: "2026-07-31" },
  );

  close(ledger.totals.aging.overdue1To30, 10);
  close(ledger.totals.aging.overdue31To60, 20);
  close(ledger.totals.aging.noDueDate, 30);
  close(ledger.totals.overdueReceivables, 30);
});

test("classifies all shared costs, owner draws and inventory correctly", () => {
  const linked = new Set(["p1"]);
  close(
    getExpenseEffect({ amount: 5, category: EXPENSE_CATEGORIES.WORKSHOP }).businessExpense,
    5,
  );
  assert.deepEqual(
    getExpenseEffect({ amount: 4, category: EXPENSE_CATEGORIES.WITHDRAWAL_KAVEH }).owner,
    "kaveh",
  );
  const home = getExpenseEffect({ amount: 6, category: EXPENSE_CATEGORIES.HOME_PURCHASE });
  close(home.businessExpense, 6);
  close(home.ownerDeduction, 0);
  const inventory = getExpenseEffect(
    { amount: 20, category: EXPENSE_CATEGORIES.GREEN_BEAN_PURCHASE, purchaseId: "p1" },
    { linkedPurchaseIds: linked },
  );
  close(inventory.businessExpense, 0);
  close(inventory.inventoryPurchase, 0);
  assert.equal(inventory.duplicateInventoryEntry, true);
});

test("summarizes day, Saturday-based week and Solar-Hijri month without double-counting green purchases", () => {
  const summary = summarizeExpenses(
    {
      expenses: [
        { id: 1, date: "2026-07-13", amount: 2, category: "workshop" },
        { id: 2, date: "2026-07-12", amount: 3, category: "repairs" },
        { id: 3, date: "2026-07-01", amount: 4, category: "withdrawal_kaveh" },
        { id: 4, date: "2026-07-13", amount: 20, category: "green_bean_purchase", purchaseId: "p1" },
      ],
      purchases: [{ id: "p1", date: "2026-07-13", total: 20 }],
    },
    { asOf: "2026-07-13" },
  );

  close(summary.day.businessExpenses, 2);
  close(summary.day.inventoryPurchases, 20);
  close(summary.day.totalCashOutflow, 22);
  close(summary.day.duplicateInventoryEntriesExcluded, 20);
  close(summary.week.businessExpenses, 5);
  close(summary.month.kavehDeductions, 4);
});

test("partner balances deduct business costs before split and personal draws after split", () => {
  const balances = calculatePartnerBalances({
    sales: [{ id: 1, date: "2026-07-01", total: 100, cogsTotal: 40 }],
    purchases: [{ id: "p1", date: "2026-07-01", total: 20 }],
    expenses: [
      { date: "2026-07-01", amount: 10, category: "workshop" },
      { date: "2026-07-01", amount: 5, category: "repairs" },
      { date: "2026-07-01", amount: 2, category: "shipping" },
      { date: "2026-07-01", amount: 4, category: "withdrawal_kaveh" },
      { date: "2026-07-01", amount: 3, category: "withdrawal_tohid" },
      { date: "2026-07-01", amount: 6, category: "home_purchase", beneficiary: "kaveh" },
      { date: "2026-07-01", amount: 20, category: "green_bean_purchase", purchaseId: "p1" },
    ],
    settings: { partner: 0, split: 50 },
  });

  close(balances.businessExpenses, 23);
  close(balances.businessProfit, 37);
  close(balances.kavehEarned, 18.5);
  close(balances.tohidEarned, 18.5);
  close(balances.kavehDeductions, 4);
  close(balances.tohidDeductions, 3);
  close(balances.kavehBalance, 14.5);
  close(balances.tohidBalance, 15.5);
});

test("marks owner balances unreliable when an invoice has incomplete bean cost", () => {
  const balances = calculatePartnerBalances({
    sales: [{ id: "bad-cost", date: "2026-07-01", total: 78, cogsTotal: 10, cogsComplete: false, cogsMissingBeans: ["PB"] }],
    expenses: [], purchases: [], settings: { investorMonthlyPayment: 50, investorStartDate: "2026-06-22", split: 50 },
  }, { from: "2026-06-22", to: "2026-07-14" });

  assert.equal(balances.cogsComplete, false);
  assert.deepEqual(balances.cogsMissingBeans, ["PB"]);
});

test("calculates Solar-Hijri month boundaries", () => {
  const bounds = previousJalaaliMonthBounds("2026-07-13");
  assert.equal(bounds.periodKey, "1405-03");
  assert.equal(bounds.from, "2026-05-22");
  assert.equal(bounds.to, "2026-06-21");
  assert.equal(bounds.dueDate, "2026-06-22");

});

test("deducts a funded fixed investor payment before owner split and tracks this month's payment", () => {
  const data = {
    sales: [{ id: 1, date: "2026-07-01", total: 200, cogsTotal: 80 }],
    expenses: [
      { date: "2026-07-02", amount: 20, category: "workshop" },
      { date: "2026-07-03", amount: 10, category: "withdrawal_kaveh" },
      { date: "2026-07-04", amount: 5, category: "withdrawal_tohid" },
    ],
    purchases: [],
    investors: [{
      id: "investor", name: "Investor", status: "received",
      receivedDate: "2026-06-22", receivedAmount: 1000,
      returnType: "fixed", monthlyFixedAmount: 50,
    }],
    investorPayments: [
      { id: "fixed", investorId: "investor", periodKey: "1405-04", date: "2026-07-05", amount: 20 },
    ],
    settings: { split: 50 },
  };
  const balances = calculatePartnerBalances(data, { from: "2026-06-22", to: "2026-07-13" }),
    settlement = calculateInvestorSettlement(data, { asOf: "2026-07-13" }),
    obligation = calculateInvestorObligation(data, { from: "2026-06-22", to: "2026-07-13" });

  close(balances.businessProfit, 100);
  close(balances.investorObligation, 50);
  close(balances.ownersPool, 50);
  close(balances.kavehEarned, 25);
  close(balances.tohidEarned, 25);
  close(balances.kavehBalance, 15);
  close(balances.tohidBalance, 20);
  assert.equal(obligation.months, 1);
  close(settlement.amountDue, 50);
  close(settlement.amountPaid, 20);
  close(settlement.remaining, 30);
  assert.equal(settlement.status, "partial");
});

test("a promised or pending investment creates no obligation before actual funding", () => {
  const data = {
    sales: [{ id: "sale", date: "2026-07-01", total: 100, cogsTotal: 40 }],
    expenses: [], purchases: [],
    investors: [{
      id: "promise", name: "Promise", status: "pending",
      expectedAmount: 1000, receivedAmount: 0,
      returnType: "fixed", monthlyFixedAmount: 50,
    }],
    settings: { split: 50 },
  };
  const obligation = calculateInvestorObligation(data, {
      from: "2026-06-22", to: "2026-07-13",
    }),
    settlement = calculateInvestorSettlement(data, { asOf: "2026-07-13" }),
    balances = calculatePartnerBalances(data, {
      from: "2026-06-22", to: "2026-07-13",
    });

  close(obligation.amount, 0);
  close(obligation.monthlyAmount, 0);
  close(settlement.amountDue, 0);
  assert.equal(settlement.status, "not_due");
  close(balances.investorObligation, 0);
  close(balances.ownersPool, 60);
});

test("aggregates funded fixed and percentage investors while excluding pending cases", () => {
  const data = {
    sales: [{ id: "sale", date: "2026-07-01", total: 200, cogsTotal: 80 }],
    expenses: [{ date: "2026-07-02", amount: 20, category: "workshop" }],
    purchases: [],
    investors: [
      {
        id: "percent", name: "Percent", status: "received",
        receivedDate: "2026-06-22", receivedAmount: 1000,
        returnType: "percent", monthlyRatePercent: 5,
      },
      {
        id: "fixed", name: "Fixed", status: "received",
        receivedDate: "2026-06-22", receivedAmount: 200,
        returnType: "fixed", monthlyFixedAmount: 12,
      },
      {
        id: "pending", name: "Pending", status: "pending",
        expectedAmount: 500, returnType: "fixed", monthlyFixedAmount: 99,
      },
    ],
    investorPayments: [
      { id: "p1", investorId: "percent", periodKey: "1405-04", date: "2026-07-05", amount: 30 },
      { id: "p2", investorId: "fixed", periodKey: "1405-04", date: "2026-07-05", amount: 12 },
    ],
    settings: { split: 50 },
  };
  const obligation = calculateInvestorObligation(data, {
      from: "2026-06-22", to: "2026-07-13",
    }),
    settlement = calculateInvestorSettlement(data, { asOf: "2026-07-13" }),
    balances = calculatePartnerBalances(data, {
      from: "2026-06-22", to: "2026-07-13",
    });

  close(obligation.amount, 62);
  close(obligation.monthlyAmount, 62);
  assert.equal(obligation.months, 1);
  assert.equal(obligation.obligations.length, 2);
  close(settlement.amountDue, 62);
  close(settlement.amountPaid, 42);
  close(settlement.remaining, 20);
  assert.equal(settlement.investorName, "3 سرمایه‌گذار");
  close(balances.investorObligation, 62);
  close(balances.ownersPool, 38);
  close(balances.kavehEarned, 19);
  close(balances.tohidEarned, 19);
});

test("keeps explicit funded legacy settings and legacy settlement rows readable", () => {
  const data = {
    settings: {
      investorName: "Legacy", investorPrincipal: 1000,
      investorMonthlyPayment: 50, investorStartDate: "2026-06-22",
      investorStatus: "received", investorReceivedAmount: 1000,
    },
    investorPayments: [],
    partnerSettlements: [{
      id: "legacy-payment", paymentType: "investor_monthly_fixed",
      periodKey: "1405-04", paymentDate: "2026-07-05", amount: 20,
    }],
  };
  const settlement = calculateInvestorSettlement(data, { asOf: "2026-07-13" });

  close(settlement.principal, 1000);
  close(settlement.amountDue, 50);
  close(settlement.amountPaid, 20);
  close(settlement.remaining, 30);
  assert.equal(settlement.payments.length, 1);
});
