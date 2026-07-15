import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  calculateFinancials,
  estimateCogsPerKgDetailed,
  estimateFallbackCogsPerKg,
  getEffectiveProductPrice,
  getLatestGreenBeanPrice,
  getSaleItems,
  getProductPriceComparison,
  priceDeltaPercent,
  reconstructProductStock,
  snapshotLegacySales,
  suggestProductPrice,
  upsertDailyProductPrice,
} from "../app/lib/finance.mjs";
import {
  CURRENT_SCHEMA_VERSION,
  DesktopDatabase,
  isValidState,
  normalizeStateCollections,
} from "../desktop/db.mjs";

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("suggests a weighted product price from fresh bean costs with 12 percent loss and 25 percent profit", () => {
  const data = {
    purchases: [
      { id: "v", bean: "روبوستا ویتنام", date: "2026-07-13", kg: 120, unitPriceToman: 1_015_000 },
      { id: "pb", bean: "PB", date: "2026-07-13", kg: 60, unitPriceToman: 1_270_000 },
      { id: "ch", bean: "Cherry", date: "2026-07-13", kg: 60, unitPriceToman: 1_460_000 },
    ],
    supplierQuotes: [
      { id: "bad", bean: "PB", stage: "green", observedAt: "2026-07-14", priceTomanPerKg: 3_000_000, outlier: true },
    ],
  };
  const recommendation = suggestProductPrice(data, [
    { bean: "روبوستا ویتنام", pct: 70 },
    { bean: "PB", pct: 20 },
    { bean: "Cherry", pct: 10 },
  ], { asOf: "2026-07-13" });

  assert.equal(getLatestGreenBeanPrice(data, "PB", { asOf: "2026-07-13" }).source, "purchase");
  close(recommendation.weightedGreenToman, 1_110_500);
  close(recommendation.roastAdjustedToman, 1_243_760);
  close(recommendation.rawSuggestedToman, 1_554_700);
  assert.equal(recommendation.suggestedToman, 1_555_000);
  assert.equal(recommendation.complete, true);
});

test("normalizes multi-product invoices and deducts each line from the correct stock", () => {
  const data = {
    products: [
      { name: "A", price: 1_000_000, formula: [] },
      { name: "B", price: 2_000_000, formula: [] },
    ],
    purchases: [],
    mixes: [
      { id: "m1", date: "2026-07-01", product: "A", kg: 20 },
      { id: "m2", date: "2026-07-01", product: "B", kg: 30 },
    ],
    sales: [{
      id: "s1", date: "2026-07-02", customer: "C", shippingPayer: "با مشتری", shippingCost: 1,
      items: [
        { product: "A", roastLevel: "مدیوم", kg: 3, pricePerKg: 1_000_000, productTotal: 3, cogsTotal: 1 },
        { product: "B", roastLevel: "دارک", kg: 4, pricePerKg: 2_000_000, productTotal: 8, cogsTotal: 3 },
      ],
    }],
  };
  const [sale] = snapshotLegacySales(data);
  assert.equal(getSaleItems(sale).length, 2);
  close(sale.kg, 7);
  close(sale.productTotal, 11);
  close(sale.total, 12);
  close(sale.cogsTotal, 4);
  close(reconstructProductStock({ ...data, sales: [sale] }, "A").currentKg, 17);
  close(reconstructProductStock({ ...data, sales: [sale] }, "B").currentKg, 26);
});

test("preserves invoice discounts as final revenue while retaining list-price lines", () => {
  const data = {
    products: [], purchases: [], mixes: [], receipts: [], checks: [], expenses: [],
    settings: { partner: 5, split: 50 },
    sales: [{
      id: "discounted", date: "2026-07-14", customer: "C",
      shippingPayer: "با مشتری", shippingCost: 1,
      listTotal: 12, discountAmount: 2, total: 10,
      invoiceNote: "تخفیف همکاری",
      items: [
        { product: "A", kg: 3, pricePerKg: 1_000_000, productTotal: 3, cogsTotal: 1 },
        { product: "B", kg: 4, pricePerKg: 2_000_000, productTotal: 8, cogsTotal: 3 },
      ],
    }],
  };
  const [sale] = snapshotLegacySales(data), items = getSaleItems(sale);
  close(sale.productTotal, 11);
  close(sale.listTotal, 12);
  close(sale.discountAmount, 2);
  close(sale.total, 10);
  close(items.reduce((sum, item) => sum + item.netProductTotal, 0), 9);
  assert.equal(sale.invoiceNote, "تخفیف همکاری");
  close(calculateFinancials({ ...data, sales: [sale] }).revenue, 10);
});

test("reconciles the agreed Bahar Coffee scenario", () => {
  const data = {
    products: [], purchases: [],
    sales: [
      { id: 1, date: "2026-07-01", customer: "A", total: 70, cogsTotal: 40 },
      { id: 2, date: "2026-07-02", customer: "A", total: 70, cogsTotal: 40 },
      { id: 3, date: "2026-07-03", customer: "A", total: 70, cogsTotal: 40 },
    ],
    receipts: [
      { id: 1, date: "2026-07-02", customer: "A", amount: 140, method: "بانک" },
      { id: 2, date: "2026-07-03", customer: "A", amount: 10, method: "نقدی" },
    ],
    checks: [{ id: 1, receivedDate: "2026-07-03", customer: "A", amount: 30, status: "نزد ما" }],
    expenses: [{ id: 1, date: "2026-07-03", amount: 32 }],
    investors: [{
      id: "investor", status: "received", receivedDate: "2026-07-01",
      receivedAmount: 1000, returnType: "fixed", monthlyFixedAmount: 50,
    }],
    settings: { split: 50 },
  };
  const result = calculateFinancials(data);
  assert.deepEqual(result.settledSaleIds, [1, 2]);
  close(result.revenue, 210); close(result.cogs, 120); close(result.operatingProfit, 58);
  close(result.clearedCash, 150); close(result.receivables, 60); close(result.pendingChecks, 30);
  close(result.distributableBeforeInvestor, 28); close(result.investorObligation, 50);
  close(result.distributable, 0); close(result.ownerShare, 0); close(result.brotherShare, 0);
});

test("does not reduce distributable profit for an investor who has not funded yet", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [],
    sales: [{ id: "sale", date: "2026-07-01", customer: "A", total: 100, cogsTotal: 40 }],
    receipts: [{ id: "receipt", date: "2026-07-02", customer: "A", amount: 100, method: "بانک" }],
    investors: [{
      id: "pending", status: "pending", expectedAmount: 1000,
      receivedAmount: 0, returnType: "fixed", monthlyFixedAmount: 50,
    }],
    settings: { split: 50 },
  }, { from: "2026-06-22", to: "2026-07-14" });

  close(result.investorObligation, 0);
  close(result.distributableBeforeInvestor, 60);
  close(result.distributable, 60);
  close(result.ownerShare, 30);
  close(result.brotherShare, 30);
});

test("does not double count a check receipt and its cleared check", () => {
  const result = calculateFinancials({
    products: [], purchases: [],
    sales: [{ id: 1, date: "2026-01-01", customer: "A", total: 30, cogsTotal: 10 }],
    receipts: [{ id: 1, date: "2026-01-01", customer: "A", amount: 30, method: "چک" }],
    checks: [{ id: 1, receivedDate: "2026-01-01", customer: "A", amount: 30, status: "وصول‌شده" }],
    expenses: [], settings: { partner: 5, split: 50 },
  });
  close(result.clearedCash, 30);
  assert.deepEqual(result.settledSaleIds, [1]);
});

test("does not let one customer's credit hide another customer's receivable", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [],
    sales: [
      { id: 1, date: "2026-01-01", customer: "A", total: 100, cogsTotal: 0 },
      { id: 2, date: "2026-01-01", customer: "B", total: 100, cogsTotal: 0 },
    ],
    receipts: [
      { id: 1, date: "2026-01-02", customer: "A", amount: 200, method: "بانک" },
    ],
    settings: { partner: 0, split: 50 },
  });
  close(result.receivables, 100);
  close(result.customerCredit, 100);
  close(result.customerLedger.byCustomer["name:b"].debt, 100);
});

test("does not settle two invoices that share a corrupted duplicate sale id", () => {
  const data = {
    products: [], purchases: [], expenses: [], checks: [],
    settings: { split: 50 },
    sales: [
      { id: "same", date: "2026-07-01", customer: "A", total: 100, cogsTotal: 40, cogsComplete: true },
      { id: "same", date: "2026-07-02", customer: "A", total: 100, cogsTotal: 40, cogsComplete: true },
    ],
    receipts: [{ id: "r1", date: "2026-07-03", customer: "A", amount: 100, method: "نقدی" }],
  };
  const report = calculateFinancials(data, { to: "2026-07-31" });

  close(report.receivables, 100);
  close(report.settledRevenue, 100);
  close(report.settledCogs, 40);
  close(report.distributable, 60);
  assert.ok(report.customerLedger.anomalies.some(
    (row) => row.source === "sale" && row.reason === "duplicate-id",
  ));
});

test("reports a partial receipt against a legacy name-only invoice consistently", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [],
    customers: [{ id: "c1", name: "A" }],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "A", total: 100, cogsTotal: 40 },
    ],
    receipts: [
      { id: "r1", date: "2026-07-02", customerId: "c1", customer: "A", amount: 50, method: "بانک" },
    ],
    settings: { partner: 0, split: 50 },
  });

  close(result.clearedCash, 50);
  close(result.receivables, 50);
  close(result.customerCredit, 0);
  assert.deepEqual(result.settledSaleIds, []);
});

test("uses amountToman receipts consistently in cash and customer debt", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [], customers: [],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "A", total: 100, cogsTotal: 40 },
    ],
    receipts: [
      { id: "r1", date: "2026-07-02", customer: "A", amountToman: 50_000_000, method: "بانک" },
    ],
    settings: { partner: 0, split: 50 },
  });

  close(result.clearedCash, 50);
  close(result.receivables, 50);
});

test("uses totalToman invoices consistently in revenue and customer debt", () => {
  const result = calculateFinancials({
    products: [], purchases: [], receipts: [], checks: [], expenses: [], customers: [],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "A", totalToman: 100_000_000, cogsTotal: 40 },
    ],
    settings: { partner: 0, split: 50 },
  });

  close(result.revenue, 100);
  close(result.receivables, 100);
  close(result.operatingProfit, 60);
});

test("an invalid-date receipt cannot settle an invoice or unlock profit", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [], customers: [],
    sales: [
      { id: "s1", date: "2026-07-01", customer: "A", total: 100, cogsTotal: 40 },
    ],
    receipts: [
      { id: "r1", date: "", customer: "A", amount: 100, method: "بانک" },
    ],
    settings: { partner: 0, split: 50 },
  });

  close(result.clearedCash, 0);
  close(result.receivables, 100);
  close(result.distributable, 0);
  assert.deepEqual(result.settledSaleIds, []);
});

test("honors a receipt's linked invoice before FIFO allocation", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [],
    sales: [
      { id: "old", date: "2026-01-01", customer: "A", total: 100, cogsTotal: 30 },
      { id: "target", date: "2026-01-02", customer: "A", total: 100, cogsTotal: 40 },
    ],
    receipts: [{ id: "r1", date: "2026-01-03", customer: "A", saleId: "target", amount: 100, method: "بانک" }],
    settings: { partner: 0, split: 50 },
  });

  assert.deepEqual(result.settledSaleIds, ["target"]);
  close(result.customerLedger.invoices.find((invoice) => invoice.saleId === "old").open, 100);
  close(result.customerLedger.invoices.find((invoice) => invoice.saleId === "target").open, 0);
});

test("does not apply a period receipt for old debt to a newer period invoice", () => {
  const data = {
    products: [], purchases: [], checks: [], expenses: [],
    sales: [
      { id: "jan", date: "2026-01-10", customer: "A", total: 100, cogsTotal: 50 },
      { id: "feb", date: "2026-02-10", customer: "A", total: 100, cogsTotal: 50 },
    ],
    receipts: [
      { id: "feb-payment", date: "2026-02-15", customer: "A", amount: 100, method: "بانک" },
    ],
    settings: { partner: 0, split: 50 },
  };
  const february = calculateFinancials(data, {
    from: "2026-02-01",
    to: "2026-02-28",
  });
  assert.deepEqual(february.settledSaleIds, []);
  close(february.distributable, 0);
  close(february.receivables, 100);
});

test("excludes owner draws and green inventory purchases from operating expenses", () => {
  const result = calculateFinancials({
    products: [],
    purchases: [{ id: "p1", date: "2026-01-01", total: 20 }],
    sales: [{ id: 1, date: "2026-01-01", customer: "A", total: 100, cogsTotal: 40 }],
    receipts: [{ id: 1, date: "2026-01-02", customer: "A", amount: 100, method: "بانک" }],
    checks: [],
    expenses: [
      { date: "2026-01-01", amount: 10, category: "workshop" },
      { date: "2026-01-01", amount: 5, category: "withdrawal_kaveh" },
      { date: "2026-01-01", amount: 20, category: "green_bean_purchase", purchaseId: "p1" },
    ],
    settings: { partner: 0, split: 50 },
  });
  close(result.expenses, 10);
  close(result.operatingProfit, 50);
  close(result.partnerBalances.kavehDeductions, 5);
});

test("partial payment does not make an invoice distributable", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [],
    sales: [{ id: 1, date: "2026-01-01", customer: "A", total: 100, cogsTotal: 60 }],
    receipts: [{ id: 1, date: "2026-01-02", customer: "A", amount: 99, method: "بانک" }],
    settings: { partner: 5, split: 50 },
  });
  close(result.distributable, 0);
  assert.deepEqual(result.settledSaleIds, []);
});

test("allocates receipts only to the same customer in date/id order", () => {
  const result = calculateFinancials({
    products: [], purchases: [], checks: [], expenses: [],
    sales: [
      { id: 2, date: "2026-01-01", customer: "A", total: 20, cogsTotal: 5 },
      { id: 1, date: "2026-01-01", customer: "A", total: 10, cogsTotal: 2 },
      { id: 3, date: "2026-01-01", customer: "B", total: 10, cogsTotal: 2 },
    ],
    receipts: [{ id: 1, date: "2026-01-02", customer: "A", amount: 15, method: "نقدی" }],
    settings: { partner: 0, split: 50 },
  });
  assert.deepEqual(result.settledSaleIds, [1]);
});

test("uses snapshot COGS and applies the requested 12 percent roast-loss cost factor", () => {
  const base = {
    products: [{ name: "Mix", formula: [{ bean: "Brazil", pct: 100 }] }],
    purchases: [{ bean: "Brazil", kg: 100, total: 26.4 }],
    receipts: [], checks: [], expenses: [], settings: { partner: 5, split: 50 },
  };
  close(estimateFallbackCogsPerKg(base, "Mix"), 0.29568);
  const fallback = calculateFinancials({ ...base, sales: [{ id: 1, date: "2026-01-01", product: "Mix", kg: 10, total: 7 }] });
  close(fallback.cogs, 2.9568);
  const snapshot = calculateFinancials({ ...base, sales: [{ id: 1, date: "2026-01-01", product: "Mix", kg: 10, total: 7, cogsTotal: 4 }] });
  close(snapshot.cogs, 4);
});

test("never treats a missing bean purchase as zero cost", () => {
  const estimate = estimateCogsPerKgDetailed({
    products: [{ name: "Mix", formula: [{ bean: "A", pct: 70 }, { bean: "B", pct: 30 }] }],
    purchases: [{ bean: "A", kg: 100, total: 100 }],
  }, "Mix");

  assert.equal(estimate.complete, false);
  assert.deepEqual(estimate.missingBeans, ["B"]);
  close(estimate.costPerKg, 0);
});

test("repairs an untrusted legacy COGS snapshot from actual purchases and formula", () => {
  const [sale] = snapshotLegacySales({
    products: [{ name: "Mix", formula: [{ bean: "A", pct: 100 }] }],
    purchases: [{ bean: "A", date: "2026-01-01", kg: 100, total: 100 }],
    sales: [{ id: "legacy", date: "2026-01-02", product: "Mix", kg: 10, total: 20, cogsTotal: 1 }],
  });

  close(sale.cogsTotal, 11.2);
  assert.equal(sale.cogsComplete, true);
  assert.equal(sale.items[0].cogsVersion, 2);
});

test("a 78 million sale cannot create fake distributable profit after bean cost and fixed payment", () => {
  const data = {
    products: [{ name: "Mix", formula: [{ bean: "A", pct: 100 }] }],
    purchases: [{ bean: "A", date: "2026-07-01", kg: 100, total: 100 }],
    sales: [{ id: "s78", date: "2026-07-02", customer: "A", product: "Mix", kg: 55.714285714285715, total: 78 }],
    receipts: [], checks: [], expenses: [],
    investors: [{
      id: "investor", status: "received", receivedDate: "2026-06-22",
      receivedAmount: 1000, returnType: "fixed", monthlyFixedAmount: 50,
    }],
    settings: { split: 50 },
  };
  data.sales = snapshotLegacySales(data);
  const result = calculateFinancials(data, { from: "2026-06-22", to: "2026-07-14" });

  close(result.cogs, 62.4);
  close(result.partnerBalances.businessProfit, 15.6);
  close(result.partnerBalances.investorObligation, 50);
  close(result.partnerBalances.ownersPool, -34.4);
});

test("snapshots legacy invoice price and COGS once and remains idempotent", () => {
  const original = {
      products: [{ name: "Mix", price: 900_000, formula: [{ bean: "Brazil", pct: 100 }] }],
      purchases: [{ bean: "Brazil", kg: 100, total: 26.4 }],
      sales: [{ id: 1, product: "Mix", kg: 10, total: 7 }],
    },
    first = snapshotLegacySales(original);
  assert.equal(first[0].pricePerKg, 700_000);
  close(first[0].cogsTotal, 2.9568);
  assert.equal(original.sales[0].pricePerKg, undefined);

  const second = snapshotLegacySales({
    products: [{ ...original.products[0], price: 1_500_000 }],
    purchases: [{ bean: "Brazil", kg: 100, total: 52.8 }],
    sales: first,
  });
  assert.equal(second[0].pricePerKg, 700_000);
  close(second[0].cogsTotal, 2.9568);
});

test("applies the report date range to sales, receipts, checks and expenses", () => {
  const result = calculateFinancials({
    products: [], purchases: [], settings: { partner: 5, split: 50 },
    sales: [
      { id: 1, date: "2026-01-01", customer: "A", total: 10, cogsTotal: 4 },
      { id: 2, date: "2026-02-01", customer: "A", total: 20, cogsTotal: 8 },
    ],
    receipts: [{ id: 1, date: "2026-02-02", customer: "A", amount: 20, method: "بانک" }],
    checks: [{ id: 1, receivedDate: "2026-01-02", customer: "A", amount: 3, status: "نزد ما" }],
    expenses: [{ date: "2026-02-02", amount: 2 }],
  }, { from: "2026-02-01", to: "2026-02-28" });
  close(result.revenue, 20); close(result.clearedCash, 20); close(result.expenses, 2);
  close(result.pendingChecks, 0); close(result.distributable, 0);
  close(result.receivables, 10);
});

test("reconstructs stock against the latest production and flags ten percent inclusively", () => {
  const product = { id: "p1", name: "Mix" };
  const data = {
    products: [product],
    mixes: [
      { id: 1, date: "2026-07-01", product: "Mix", kg: 100 },
      { id: 2, date: "2026-07-05", product: "Mix", kg: 50 },
    ],
    sales: [
      { id: 1, date: "2026-07-03", product: "Mix", kg: 90 },
      { id: 2, date: "2026-07-06", product: "Mix", kg: 54 },
    ],
  };
  const low = reconstructProductStock(data, product);
  close(low.currentKg, 6);
  close(low.stockAfterLatestProductionKg, 60);
  close(low.referenceKg, 60);
  close(low.remainingPercent, 10);
  assert.equal(low.status, "low");
  assert.equal(low.needsRestock, true);

  const out = reconstructProductStock(
    { ...data, sales: [...data.sales, { id: 3, date: "2026-07-07", product: "Mix", kg: 6 }] },
    product,
  );
  assert.equal(out.currentKg, 0);
  assert.equal(out.status, "out");
});

test("uses an explicit stock target when configured", () => {
  const product = { id: "p1", name: "Mix", stockTargetKg: 200 };
  const result = reconstructProductStock(
    {
      products: [product],
      mixes: [{ date: "2026-07-01", product: "Mix", kg: 100 }],
      sales: [{ date: "2026-07-02", product: "Mix", kg: 80 }],
    },
    product,
  );
  close(result.referenceKg, 200);
  close(result.remainingPercent, 10);
  assert.equal(result.referenceKind, "target");
  assert.equal(result.status, "low");
});

test("uses D-1 and D-7 carry-forward price baselines and ignores future records", () => {
  const product = { id: "p1", name: "Mix" },
    history = [
      { id: 1, productId: "p1", date: "2026-07-01", priceToman: 100_000 },
      { id: 2, productId: "p1", date: "2026-07-05", priceToman: 110_000 },
      { id: 3, productId: "p1", date: "2026-07-10", priceToman: 120_000 },
      { id: 4, productId: "p1", date: "2026-07-12", priceToman: 121_000 },
      { id: 5, productId: "p1", date: "2026-07-13", priceToman: 999_000 },
    ],
    comparison = getProductPriceComparison(history, product, 121_000, "2026-07-12");
  assert.equal(comparison.latest.date, "2026-07-12");
  assert.equal(comparison.previous.priceToman, 120_000);
  assert.equal(comparison.weekAgo.priceToman, 110_000);
  close(comparison.previousDeltaPercent, 100 / 120);
  close(comparison.weekDeltaPercent, 10);
  assert.equal(priceDeltaPercent(100, 0), null);

  const carried = getProductPriceComparison(
    history.filter((row) => !["2026-07-10", "2026-07-12"].includes(row.date)),
    product,
    110_000,
    "2026-07-12",
  );
  assert.equal(carried.latest.date, "2026-07-05");
  assert.equal(carried.previous.priceToman, 110_000);
  assert.equal(carried.weekAgo.priceToman, 110_000);
  close(carried.previousDeltaPercent, 0);
  close(carried.weekDeltaPercent, 0);

  const effective = getEffectiveProductPrice(
    history,
    product,
    999_000,
    "2026-07-12",
  );
  assert.equal(effective.price, 121_000);
  assert.equal(effective.record.date, "2026-07-12");
  const migratedEffective = getEffectiveProductPrice(
    history.filter((row) => !["2026-07-10", "2026-07-12"].includes(row.date)),
    product,
    999_000,
    "2026-07-12",
  );
  assert.equal(migratedEffective.price, 110_000);
  assert.equal(migratedEffective.record.date, "2026-07-05");

  const baseline = getProductPriceComparison(
    [{ productId: "p1", date: "2026-07-12", priceToman: 121_000 }],
    product,
    121_000,
    "2026-07-12",
  );
  assert.equal(baseline.previous, null);
  assert.equal(baseline.weekAgo, null);
  assert.equal(baseline.previousDeltaPercent, null);
});

test("replaces a same-day price while preserving older days", () => {
  const old = [
      { id: "old", productId: "p1", date: "2026-07-11", priceToman: 100 },
      { id: "today", productId: "p1", date: "2026-07-12", priceToman: 110 },
      { id: "duplicate", productId: "p1", date: "2026-07-12", priceToman: 115 },
    ],
    next = upsertDailyProductPrice(old, {
      id: "new-id",
      productId: "p1",
      date: "2026-07-12",
      priceToman: 120,
    });
  assert.equal(next.length, 2);
  assert.equal(next.find((row) => row.date === "2026-07-12").id, "today");
  assert.equal(next.find((row) => row.date === "2026-07-12").priceToman, 120);
  assert.equal(old[1].priceToman, 110);
  assert.equal(old.length, 3);
});

test("normalizes schema-v1 state into optional price collections without invalidating it", () => {
  const legacy = {
    purchases: [], roasts: [], products: [], mixes: [], customers: [],
    sales: [], receipts: [], checks: [], expenses: [], settings: {},
  };
  assert.equal(CURRENT_SCHEMA_VERSION, 3);
  assert.equal(isValidState(legacy), true);
  const normalized = normalizeStateCollections(legacy);
  assert.deepEqual(normalized.priceHistory, []);
  assert.deepEqual(normalized.supplierSources, []);
  assert.deepEqual(normalized.supplierQuotes, []);
  assert.equal(isValidState({ ...legacy, priceHistory: {} }), false);
});

test("loads and restores a schema-v1 SQLite backup, then saves it as schema v3", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bahar-coffee-v1-")),
    database = new DesktopDatabase(directory),
    legacy = {
      purchases: [], roasts: [], products: [], mixes: [], customers: [],
      sales: [], receipts: [], checks: [], expenses: [], settings: {},
    },
    json = JSON.stringify(legacy),
    digest = crypto.createHash("sha256").update(json).digest("hex");
  try {
    database.db
      .prepare("INSERT OR REPLACE INTO app_state VALUES(1,1,1,?,?,?)")
      .run(json, digest, new Date().toISOString());
    const loaded = database.loadState();
    assert.deepEqual(loaded.state.priceHistory, []);

    const saved = database.saveState(loaded.state, loaded.revision);
    assert.equal(saved.revision, 2);
    assert.equal(
      database.db.prepare("SELECT schema_version FROM app_state WHERE id=1").get()
        .schema_version,
      CURRENT_SCHEMA_VERSION,
    );
    assert.equal(
      database.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='priceHistory'")
        .get().name,
      "priceHistory",
    );

    const rawV1Path = path.join(database.backupDir, "raw-schema-v1.sqlite"),
      rawV1 = new DatabaseSync(rawV1Path);
    rawV1.exec(
      "CREATE TABLE app_state(id INTEGER PRIMARY KEY,schema_version INTEGER NOT NULL,revision INTEGER NOT NULL,state_json TEXT NOT NULL,hash TEXT NOT NULL,updated_at TEXT NOT NULL)",
    );
    rawV1
      .prepare("INSERT INTO app_state VALUES(1,1,1,?,?,?)")
      .run(json, digest, new Date().toISOString());
    rawV1.close();

    const restored = await database.restoreBackup(rawV1Path);
    assert.equal(restored.revision, 1);
    assert.deepEqual(restored.state.supplierSources, []);
    assert.deepEqual(restored.state.supplierQuotes, []);
    assert.equal(
      database.db
        .prepare(`SELECT version FROM migration_history WHERE version=${CURRENT_SCHEMA_VERSION}`)
        .get(),
      undefined,
    );
    const preRestore = database
      .listBackups()
      .find((row) => row.kind === "pre-restore");
    assert.ok(preRestore);
    const restoredCurrent = await database.restoreBackup(preRestore.path);
    assert.equal(restoredCurrent.revision, 2);
    assert.equal(
      database.db
        .prepare(`SELECT version FROM migration_history WHERE version=${CURRENT_SCHEMA_VERSION}`)
        .get().version,
      CURRENT_SCHEMA_VERSION,
    );
    database.db.prepare("UPDATE app_state SET schema_version=99 WHERE id=1").run();
    assert.throws(() => database.loadState(), /UNSUPPORTED_SCHEMA/);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
