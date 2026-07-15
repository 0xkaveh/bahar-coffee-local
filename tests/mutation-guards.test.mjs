import assert from "node:assert/strict";
import test from "node:test";
import {
  firstLockedPeriod,
  restoreInventoryError,
} from "../app/lib/mutation-guards.mjs";

test("finds a closed period across every accounting date affected by a mutation", () => {
  const data = {
    periodClosures: [{
      id: "close-1",
      periodKey: "1405-03",
      status: "closed",
      closedAt: "2026-06-22T10:00:00Z",
    }],
  };
  assert.equal(
    firstLockedPeriod(data, ["2026-07-01", "2026-06-20"])?.periodKey,
    "1405-03",
  );
  assert.equal(firstLockedPeriod(data, ["2026-07-01"]), null);
});

test("blocks restoring roast, production or sale when it would make stock negative", () => {
  assert.match(
    restoreInventoryError({ purchases: [{ bean: "A", kg: 10 }], roasts: [{ bean: "A", input: 8 }] }, "roasts", { bean: "A", input: 3 }),
    /دان سبز/,
  );
  assert.match(
    restoreInventoryError({
      products: [{ name: "Blend", formula: [{ bean: "A", pct: 100 }] }],
      roasts: [{ bean: "A", input: 10 }],
      mixes: [{ product: "Blend", kg: 8 }],
    }, "mixes", { product: "Blend", kg: 1 }),
    /رُست/,
  );
  assert.match(
    restoreInventoryError({
      mixes: [{ product: "Blend", kg: 10 }],
      sales: [{ product: "Blend", kg: 9, total: 1 }],
    }, "sales", { product: "Blend", kg: 2, total: 1 }),
    /فاکتور/,
  );
});

test("allows restore when enough physical stock remains", () => {
  assert.equal(
    restoreInventoryError({ purchases: [{ bean: "A", kg: 10 }], roasts: [{ bean: "A", input: 4 }] }, "roasts", { bean: "A", input: 6 }),
    "",
  );
  assert.equal(
    restoreInventoryError({ mixes: [{ product: "Blend", kg: 10 }], sales: [] }, "sales", { product: "Blend", kg: 10, total: 1 }),
    "",
  );
});
