const latinDigits = (value) =>
  String(value || "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));

export const normalizeCardNumber = (value) =>
  latinDigits(value).replace(/\D/g, "").slice(0, 16);

export const normalizeIban = (value) => {
  const normalized = latinDigits(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (normalized === "I") return "I";
  return normalized.startsWith("IR")
    ? `IR${normalized.slice(2).replace(/\D/g, "").slice(0, 24)}`
    : normalized.replace(/\D/g, "").slice(0, 24);
};

export const formatCardNumber = (value) =>
  normalizeCardNumber(value).replace(/(.{4})(?=.)/g, "$1 ");

export const formatIban = (value) =>
  normalizeIban(value).replace(/(.{4})(?=.)/g, "$1 ");

export function isValidIranianCard(value) {
  const card = normalizeCardNumber(value);
  if (!/^\d{16}$/.test(card) || /^0{8}/.test(card)) return false;
  const sum = [...card].reduce((total, digit, index) => {
    const product = Number(digit) * (index % 2 === 0 ? 2 : 1);
    return total + (product > 9 ? product - 9 : product);
  }, 0);
  return sum % 10 === 0;
}

export function isValidIranianIban(value) {
  const iban = normalizeIban(value);
  if (!/^IR\d{24}$/.test(iban)) return false;
  const rearranged = `${iban.slice(4)}${iban.slice(0, 4)}`
    .replace(/I/g, "18")
    .replace(/R/g, "27");
  let remainder = 0;
  for (const digit of rearranged) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1;
}

const normalizeAccount = (account, index) => ({
  ...(account || {}),
  id: String(account?.id || `payment-account-${index + 1}`),
  bank: String(account?.bank || "").trim(),
  card: normalizeCardNumber(account?.card),
  iban: normalizeIban(account?.iban),
  accountHolder: String(account?.accountHolder || "").trim(),
  enabled: account?.enabled !== false,
  showOnInvoice: account?.showOnInvoice !== false,
});

/** Reads the new multi-account model and falls back to the legacy single account. */
export function getPaymentAccounts(settings = {}) {
  if (Array.isArray(settings.paymentAccounts)) {
    const accounts = settings.paymentAccounts.map(normalizeAccount),
      legacyKeys = ["bank", "card", "iban", "accountHolder"],
      hasLegacyField = (key) => Object.prototype.hasOwnProperty.call(settings, key),
      hasLegacyFields = legacyKeys.some(hasLegacyField);

    // Older desktop builds only know the legacy fields. Overlay them on the
    // primary account so an edit made there is not hidden by paymentAccounts.
    if (hasLegacyFields && accounts.length)
      accounts[0] = normalizeAccount({
        ...accounts[0],
        bank: hasLegacyField("bank") ? settings.bank : accounts[0].bank,
        card: hasLegacyField("card") ? settings.card : accounts[0].card,
        iban: hasLegacyField("iban") ? settings.iban : accounts[0].iban,
        accountHolder: hasLegacyField("accountHolder")
          ? settings.accountHolder
          : accounts[0].accountHolder,
      }, 0);
    if (hasLegacyFields && !accounts.length &&
      legacyKeys.some((key) => settings[key]))
      return [normalizeAccount({
        id: "legacy-primary",
        bank: settings.bank,
        card: settings.card,
        iban: settings.iban,
        accountHolder: settings.accountHolder,
      }, 0)];
    return accounts;
  }
  if (settings.bank || settings.card || settings.iban || settings.accountHolder)
    return [normalizeAccount({
      id: "legacy-primary",
      bank: settings.bank,
      card: settings.card,
      iban: settings.iban,
      accountHolder: settings.accountHolder,
    }, 0)];
  return [];
}

/** Keeps legacy fields mirrored to account one for older desktop builds. */
export function withPaymentAccounts(settings = {}, accounts = []) {
  const normalized = accounts.map(normalizeAccount), first = normalized[0] || {};
  return {
    ...settings,
    paymentAccounts: normalized,
    bank: first.bank || "",
    card: first.card || "",
    iban: first.iban || "",
    accountHolder: first.accountHolder || "",
  };
}
