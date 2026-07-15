import test from "node:test";
import assert from "node:assert/strict";
import {
  assertPeriodEditable,
  buildManualAccountLedger,
  buildSupplierPayables,
  calculateInvestorMonthlyReturn,
  calculateInvestorPortfolio,
  calculateLiquidityPosition,
  createPeriodCloseEvent,
  createPeriodReopenEvent,
  getPeriodLock,
  isPeriodLocked,
  jalaaliPeriodBounds,
  jalaaliPeriodKey,
} from "../app/lib/management-reporting.mjs";

const close = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("manual account ledger honors toman fields, opening dates and debit/credit rows", () => {
  const ledger = buildManualAccountLedger({
    settings: {
      paymentAccounts: [{
        id: "bank", bank: "ملی", openingDate: "2026-07-01",
        openingBalance: 999, openingBalanceToman: 100_000_000,
      }],
    },
    accountTransactions: [
      { id: "old", accountId: "bank", date: "2026-06-30", direction: "credit", amount: 99 },
      { id: "in", accountId: "bank", date: "2026-07-02", type: "واریز", amountToman: 30_000_000 },
      { id: "out", accountId: "bank", date: "2026-07-03", direction: "پرداخت", amount: 10 },
      { id: "future", accountId: "bank", date: "2026-07-20", direction: "credit", amount: 50 },
    ],
  }, { asOf: "2026-07-10" });

  assert.equal(ledger.complete, true);
  close(ledger.accounts[0].openingBalance, 100);
  close(ledger.accounts[0].inflow, 30);
  close(ledger.accounts[0].outflow, 10);
  close(ledger.accounts[0].balance, 120);
  close(ledger.totals.knownBalance, 120);
  assert.deepEqual(ledger.rows.map((row) => row.id), ["in", "out"]);
});

test("an account without opening balance or a transaction without account stays incomplete", () => {
  const ledger = buildManualAccountLedger({
    manualAccounts: [{ id: "known", openingBalance: 20 }, { id: "unknown" }],
    accountTransactions: [
      { id: "orphan", accountId: "missing", date: "2026-07-01", amount: 4 },
    ],
  }, { asOf: "2026-07-10" });

  assert.equal(ledger.complete, false);
  assert.equal(ledger.accounts[1].balance, null);
  assert.equal(ledger.unknownAccountRows.length, 1);
  close(ledger.totals.knownBalance, 20);
});

test("an invalid-dated account transaction blocks reconciliation without changing balance", () => {
  const ledger = buildManualAccountLedger({
    settings: {
      paymentAccounts: [{
        id: "bank", openingDate: "2026-07-01", openingBalanceToman: 100_000_000,
      }],
    },
    accountTransactions: [{
      id: "undated", accountId: "bank", date: "", direction: "debit",
      amountToman: 20_000_000,
    }],
  }, { asOf: "2026-07-31" });

  assert.equal(ledger.complete, false);
  assert.equal(ledger.invalidDateRows.length, 1);
  assert.equal(ledger.totals.invalidDateTransactions, 1);
  close(ledger.accounts[0].balance, 100);
  close(ledger.totals.knownBalance, 100);
  assert.equal(ledger.rows.length, 0);
});

test("a balance confirmed after the report cutoff is not backdated into history", () => {
  const ledger = buildManualAccountLedger({
    manualAccounts: [{
      id: "bank", openingDate: "2026-07-20", openingBalanceToman: 80_000_000,
    }],
  }, { asOf: "2026-07-10" });

  assert.equal(ledger.complete, false);
  assert.equal(ledger.accounts[0].openingKnown, false);
  assert.equal(ledger.accounts[0].balance, null);
});

test("supplier payments allocate to the linked bill first and never cross suppliers", () => {
  const ledger = buildSupplierPayables({
    supplierBills: [
      { id: "a-old", supplierId: "a", supplier: "A", date: "2026-06-01", dueDate: "2026-06-30", total: 60 },
      { id: "a-new", supplierId: "a", supplier: "A", date: "2026-07-01", dueDate: "2026-08-01", totalToman: 40_000_000 },
      { id: "b", supplierId: "b", supplier: "B", date: "2026-07-01", total: 50 },
    ],
    supplierPayments: [
      { id: "pay-a", supplierId: "a", billId: "a-new", date: "2026-07-05", amount: 70 },
    ],
  }, { asOf: "2026-07-10" });

  const old = ledger.bills.find((bill) => bill.id === "a-old"),
    recent = ledger.bills.find((bill) => bill.id === "a-new"),
    b = ledger.bills.find((bill) => bill.id === "b");
  close(recent.open, 0);
  close(old.open, 30);
  close(b.open, 50);
  close(ledger.totals.confirmedPayable, 80);
  close(ledger.totals.overdue, 30);
  close(ledger.payments[0].allocated, 70);
  assert.equal(ledger.complete, true);
});

test("legacy purchases with unknown settlement are potential, not confirmed, supplier debt", () => {
  const ledger = buildSupplierPayables({
    purchases: [
      { id: "legacy", supplier: "قدیمی", date: "2026-07-01", total: 25 },
      { id: "tracked", supplier: "ثبت‌شده", date: "2026-07-01", total: 30, payableTracked: true },
      { id: "paid", supplier: "نقدی", date: "2026-07-01", total: 10, paymentStatus: "پرداخت شده" },
    ],
  }, { asOf: "2026-07-10" });

  close(ledger.totals.confirmedPayable, 30);
  close(ledger.totals.unverifiedPotentialPayable, 25);
  close(ledger.totals.worstCasePayable, 55);
  assert.equal(ledger.totals.unverifiedBills, 1);
  assert.equal(ledger.complete, false);
});

test("a purchase without supplier is still surfaced for manual review", () => {
  const ledger = buildSupplierPayables({
    purchases: [{ id: "unknown", date: "2026-07-01", totalToman: 12_000_000 }],
  }, { asOf: "2026-07-10" });

  close(ledger.totals.unverifiedPotentialPayable, 12);
  assert.equal(ledger.totals.unverifiedBills, 1);
  assert.equal(ledger.bills[0].supplier, "تأمین‌کننده نامشخص");
  assert.equal(ledger.complete, false);
});

test("investor case calculator creates no cost before money is received", () => {
  const pending = calculateInvestorMonthlyReturn({
      status: "pending", principal: 1000, receivedAmount: 1000,
      returnType: "percent", monthlyRatePercent: 5,
    }),
    undated = calculateInvestorMonthlyReturn({
      status: "received", receivedAmount: 1000,
      returnType: "fixed", monthlyFixedAmount: 50,
    }),
    percentage = calculateInvestorMonthlyReturn({
      status: "received", receivedAmountToman: 1_000_000_000,
      receivedDate: "2026-07-01",
      returnType: "percent", monthlyRatePercent: 5,
    }),
    fixed = calculateInvestorMonthlyReturn({
      status: "received", receivedAmount: 1000,
      receivedDate: "2026-07-01",
      returnType: "fixed", monthlyFixedAmountToman: 50_000_000,
    }),
    closed = calculateInvestorMonthlyReturn({
      status: "closed", receivedAmount: 1000,
      receivedDate: "2026-07-01",
      returnType: "fixed", monthlyFixedAmountToman: 50_000_000,
    });

  close(pending.monthlyObligation, 0);
  assert.equal(pending.active, false);
  close(undated.monthlyObligation, 0);
  assert.equal(undated.funded, false);
  close(percentage.monthlyObligation, 50);
  close(fixed.monthlyObligation, 50);
  assert.equal(closed.funded, true);
  assert.equal(closed.active, false);
  close(closed.contractMonthlyReturn, 50);
  close(closed.monthlyObligation, 0);
});

test("received status never substitutes promised capital for an actual received amount", () => {
  const portfolio = calculateInvestorPortfolio({
    investors: [{
      id: "not-funded", status: "received", receivedDate: "2026-07-01",
      receivedAmountToman: 0, committedAmountToman: 1_000_000_000,
      returnType: "fixed", monthlyFixedAmountToman: 50_000_000,
    }],
  }, { to: "2026-07-31" });

  close(portfolio.totals.committedAmount, 1000);
  close(portfolio.totals.receivedAmount, 0);
  close(portfolio.totals.amountDue, 0);
  assert.equal(portfolio.investors[0].active, false);
});

test("impossible Gregorian dates cannot activate an investor obligation", () => {
  const portfolio = calculateInvestorPortfolio({
    investors: [{
      id: "bad-date", status: "received", receivedDate: "2026-02-31",
      receivedAmountToman: 1_000_000_000,
      returnType: "fixed", monthlyFixedAmountToman: 50_000_000,
    }],
  }, { to: "2026-07-31" });

  close(portfolio.totals.receivedAmount, 0);
  close(portfolio.totals.amountDue, 0);
  assert.equal(portfolio.investors[0].active, false);
  assert.equal(jalaaliPeriodKey("2026-02-31"), null);
});

test("portfolio handles multiple investors, fixed or percentage terms and separate payments", () => {
  const portfolio = calculateInvestorPortfolio({
    investors: [
      {
        id: "percent", name: "درصدی", status: "received",
        returnType: "percent", monthlyRatePercent: 5,
        funding: [{ id: "f1", date: "2026-06-22", amount: 1000, status: "received" }],
      },
      {
        id: "fixed", name: "ثابت", status: "received",
        returnType: "fixed", monthlyFixedAmount: 12,
        receivedDate: "2026-07-01", receivedAmount: 200,
      },
      {
        id: "promise", name: "هنوز واریز نکرده", status: "pending",
        principal: 1000, returnType: "fixed", monthlyFixedAmount: 50,
      },
    ],
    investorPayments: [
      { id: "p1", investorId: "percent", periodKey: "1405-04", date: "2026-07-02", amount: 30 },
      { id: "p2", investorId: "fixed", periodKey: "1405-04", date: "2026-07-02", amount: 12 },
    ],
  }, { to: "2026-07-25" });

  const percentage = portfolio.investors.find((row) => row.id === "percent"),
    fixed = portfolio.investors.find((row) => row.id === "fixed"),
    pending = portfolio.investors.find((row) => row.id === "promise");
  close(percentage.amountDue, 100);
  close(percentage.amountPaid, 30);
  close(percentage.outstanding, 70);
  close(fixed.amountDue, 24);
  close(fixed.amountPaid, 12);
  close(pending.amountDue, 0);
  close(portfolio.totals.receivedAmount, 1200);
  close(portfolio.totals.outstanding, 82);
  assert.equal(portfolio.totals.pendingInvestors, 1);
});

test("a closed funded contract keeps historical obligations but stops after its end date", () => {
  const portfolio = calculateInvestorPortfolio({
    investors: [{
      id: "closed", status: "closed", receivedDate: "2026-06-22",
      receivedAmountToman: 1_000_000_000, closedDate: "2026-07-22",
      expectedAmountToman: 1_000_000_000,
      returnType: "fixed", monthlyFixedAmountToman: 50_000_000,
    }],
  }, { to: "2026-09-30" });

  close(portfolio.totals.committedAmount, 1000);
  close(portfolio.totals.receivedAmount, 1000);
  close(portfolio.totals.amountDue, 50);
  assert.equal(portfolio.investors[0].obligations.length, 1);
});

test("legacy investor settings remain pending unless actual receipt is explicitly recorded", () => {
  const promised = calculateInvestorPortfolio({
    settings: {
      investorName: "سرمایه‌گذار", investorPrincipal: 1000,
      investorMonthlyPayment: 50, investorStartDate: "2026-06-22",
    },
  }, { to: "2026-07-15" });
  close(promised.totals.amountDue, 0);
  close(promised.totals.receivedAmount, 0);

  const received = calculateInvestorPortfolio({
    settings: {
      investorName: "سرمایه‌گذار", investorPrincipal: 1000,
      investorMonthlyPayment: 50, investorStartDate: "2026-06-22",
      investorStatus: "received", investorReceivedAmount: 1000,
    },
    partnerSettlements: [
      { id: "old-percent-model", periodKey: "1405-04", paymentDate: "2026-07-01", amount: 50, rate: 5 },
      { id: "valid", paymentType: "investor_monthly_fixed", periodKey: "1405-04", paymentDate: "2026-07-02", amount: 20 },
    ],
  }, { to: "2026-07-15" });
  close(received.totals.amountDue, 50);
  close(received.totals.amountPaid, 20);
  close(received.totals.outstanding, 30);
});

test("a period investor report allocates old payments to old obligations before reporting the month", () => {
  const portfolio = calculateInvestorPortfolio({
    investors: [{
      id: "i", status: "received", receivedDate: "2026-06-22",
      receivedAmount: 1000, returnType: "fixed", monthlyFixedAmount: 50,
    }],
    investorPayments: [{ investorId: "i", date: "2026-07-01", amount: 50 }],
  }, { from: "2026-07-23", to: "2026-07-25" });

  close(portfolio.totals.amountDue, 100);
  close(portfolio.totals.outstanding, 50);
  close(portfolio.totals.periodAmountDue, 50);
  close(portfolio.totals.periodAmountPaid, 0);
  close(portfolio.totals.periodOutstanding, 50);
});

test("liquidity protects supplier debt, investor return and working capital before owner cash", () => {
  const result = calculateLiquidityPosition({
    manualAccounts: [{ id: "bank", openingBalance: 200 }],
    supplierBills: [{
      id: "bill", supplier: "A", date: "2026-07-01",
      dueDate: "2026-07-20", total: 30,
    }],
    investors: [{
      id: "investor", status: "received", receivedDate: "2026-07-01",
      receivedAmount: 1000, returnType: "fixed", monthlyFixedAmount: 50,
    }],
    settings: {
      workingCapitalReserve: {
        greenBeanBudget: 30, workshopBudget: 10, safetyBuffer: 20,
      },
    },
  }, { asOf: "2026-07-15", distributableProfit: 40 });

  close(result.knownCash, 200);
  close(result.reserve.workingCapitalReserve, 60);
  close(result.reserve.dueSupplierPayables, 30);
  close(result.reserve.investorOutstanding, 50);
  close(result.reserve.requiredCash, 140);
  close(result.liquidityAvailable, 60);
  close(result.safeDistributableCash, 40);
  assert.equal(result.complete, true);
  assert.equal(result.withdrawalBlocked, false);
});

test("liquidity refuses a safe-withdrawal number when source balances are incomplete", () => {
  const result = calculateLiquidityPosition({
    manualAccounts: [{ id: "bank" }],
    purchases: [{ id: "old", supplier: "A", date: "2026-07-01", total: 30 }],
  }, { asOf: "2026-07-15", distributableProfit: 100 });

  assert.equal(result.complete, false);
  assert.equal(result.safeDistributableCash, null);
  assert.equal(result.withdrawalBlocked, true);
  assert.deepEqual(result.blockers.slice(0, 2), [
    "account_balances_incomplete",
    "supplier_payables_unverified",
  ]);
});

test("Solar-Hijri period close is append-only, locks edits and can be audited on reopen", () => {
  assert.equal(jalaaliPeriodKey("2026-07-01"), "1405-04");
  assert.deepEqual(jalaaliPeriodBounds("1405-04"), {
    periodKey: "1405-04",
    from: "2026-06-22",
    to: "2026-07-22",
  });
  assert.throws(
    () => createPeriodCloseEvent({}, {
      periodKey: "1405-04", closedAt: "2026-07-20T12:00:00Z", closedBy: "kaveh",
    }),
    /PERIOD_NOT_ENDED/,
  );
  assert.throws(
    () => createPeriodCloseEvent({}, {
      periodKey: "1405-04", closedAt: "2026-07-22T19:00:00Z", closedBy: "kaveh",
    }),
    /PERIOD_NOT_ENDED/,
  );

  assert.doesNotThrow(() => createPeriodCloseEvent({}, {
    periodKey: "1405-04", closedAt: "2026-07-22T21:00:00Z", closedBy: "kaveh",
  }));

  const closeEvent = createPeriodCloseEvent({}, {
      periodKey: "1405-04", closedAt: "2026-07-23T12:00:00Z",
      closedBy: "kaveh", note: "تأیید نهایی", snapshot: { profit: 40 },
    }),
    closedData = { periodClosures: [closeEvent] };
  assert.equal(isPeriodLocked(closedData, "2026-07-01"), true);
  assert.throws(
    () => assertPeriodEditable(closedData, "2026-07-01"),
    (error) => error.code === "PERIOD_LOCKED" && error.periodKey === "1405-04",
  );

  const reopenEvent = createPeriodReopenEvent(closedData, {
      periodKey: "1405-04", reopenedAt: "2026-07-24T10:00:00Z",
      reopenedBy: "tohid", reason: "اصلاح فاکتور ثبت‌نشده",
    }),
    reopenedData = { periodClosures: [closeEvent, reopenEvent] },
    lock = getPeriodLock(reopenedData, "1405-04");
  assert.equal(lock.locked, false);
  assert.equal(lock.history.length, 2);
  assert.equal(lock.latest.reason, "اصلاح فاکتور ثبت‌نشده");
  assert.equal(assertPeriodEditable(reopenedData, "2026-07-01"), true);
});

test("legacy period lock rows are still understood", () => {
  assert.equal(isPeriodLocked({
    periodLocks: [{ periodKey: "1405-04", closed: true, closedAt: "2026-07-23" }],
  }, "1405-04"), true);
});
