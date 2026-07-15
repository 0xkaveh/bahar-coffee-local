import { getSaleItems } from "./finance.mjs";
import { getPeriodLock } from "./management-reporting.mjs";

const n = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

export function firstLockedPeriod(data = {}, dates = []) {
  for (const value of dates) {
    const date = String(value || "");
    if (!date) continue;
    const lock = getPeriodLock(data, date);
    if (lock.locked) return lock;
  }
  return null;
}

/**
 * Checks whether restoring a deleted operational record would make physical
 * inventory negative. Empty string means the restore is safe.
 */
export function restoreInventoryError(data = {}, collection = "", row = {}) {
  const epsilon = 1e-9;
  if (collection === "roasts") {
    const purchased = (data.purchases || [])
        .filter((item) => item.bean === row.bean)
        .reduce((sum, item) => sum + n(item.kg), 0),
      roastedInput = (data.roasts || [])
        .filter((item) => item.bean === row.bean)
        .reduce((sum, item) => sum + n(item.input), 0);
    if (purchased - roastedInput + epsilon < n(row.input))
      return "بازیابی این رُست موجودی دان سبز را منفی می‌کند؛ ابتدا خرید یا مصرف‌های بعدی را اصلاح کنید.";
  }

  if (collection === "mixes") {
    const product = (data.products || []).find((item) => item.name === row.product),
      formula = row.formulaSnapshot || product?.formula || [];
    for (const component of formula) {
      const produced = (data.roasts || [])
          .filter((item) => item.bean === component.bean)
          .reduce((sum, item) => sum + n(item.input) * 0.88, 0),
        consumed = (data.mixes || []).reduce((sum, mix) => {
          const mixProduct = (data.products || []).find((item) => item.name === mix.product),
            mixFormula = mix.formulaSnapshot || mixProduct?.formula || [],
            part = mixFormula.find((item) => item.bean === component.bean);
          return sum + n(mix.kg) * n(part?.pct) / 100;
        }, 0),
        required = n(row.kg) * n(component.pct) / 100;
      if (produced - consumed + epsilon < required)
        return `بازیابی این تولید موجودی رُست «${component.bean}» را منفی می‌کند؛ ابتدا تولید یا مصرف‌های بعدی را اصلاح کنید.`;
    }
  }

  if (collection === "sales") {
    const requiredByProduct = new Map();
    for (const item of getSaleItems(row))
      requiredByProduct.set(item.product, (requiredByProduct.get(item.product) || 0) + n(item.kg));
    for (const [productName, required] of requiredByProduct) {
      const produced = (data.mixes || [])
          .filter((item) => item.product === productName)
          .reduce((sum, item) => sum + n(item.kg), 0),
        sold = (data.sales || [])
          .flatMap((sale) => getSaleItems(sale))
          .filter((item) => item.product === productName)
          .reduce((sum, item) => sum + n(item.kg), 0);
      if (produced - sold + epsilon < required)
        return `بازیابی این فاکتور موجودی «${productName}» را منفی می‌کند؛ ابتدا تولید یا فروش‌های بعدی را اصلاح کنید.`;
    }
  }

  return "";
}
