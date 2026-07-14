const latinDigits = (value) =>
  String(value ?? "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));

/** Parses a whole-toman amount. Dots, commas and Persian separators are grouping marks. */
export const parseTomanInput = (value) => {
  const localized = latinDigits(value),
    sign = /[-−]/.test(localized) ? -1 : 1,
    digits = localized.replace(/[٬,\.\s]/g, "").replace(/[^\d]/g, "");
  if (!digits) return null;
  const number = Number(digits) * sign;
  return Number.isFinite(number) ? number : null;
};

/** Formats whole toman with dots, matching 78.000.000. */
export const formatTomanNumber = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return new Intl.NumberFormat("en-US", {
    useGrouping: true,
    maximumFractionDigits: 0,
  }).format(Math.round(number)).replace(/,/g, ".");
};

export const tomanLabel = (value) => `${formatTomanNumber(value)} تومان`;
export const millionTomanLabel = (value) => tomanLabel((Number(value) || 0) * 1_000_000);
