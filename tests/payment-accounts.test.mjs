import assert from "node:assert/strict";
import test from "node:test";
import {
  formatCardNumber,
  formatIban,
  getPaymentAccounts,
  isValidIranianCard,
  isValidIranianIban,
  normalizeCardNumber,
  normalizeIban,
  withPaymentAccounts,
} from "../app/lib/payment-accounts.mjs";

const makeValidCard = (firstFifteen) => {
  for (let digit = 0; digit <= 9; digit += 1) {
    const candidate = `${firstFifteen}${digit}`;
    if (isValidIranianCard(candidate)) return candidate;
  }
  throw new Error("could not generate card fixture");
};

const mod97 = (digits) => [...digits].reduce((remainder, digit) => (remainder * 10 + Number(digit)) % 97, 0);
const makeValidIban = (bban) => `IR${String(98 - mod97(`${bban}182700`)).padStart(2, "0")}${bban}`;

test("normalizes Persian digits and formats payment identifiers for invoices", () => {
  const card = makeValidCard("123456789012345"),
    iban = makeValidIban("9990000000000000000001"),
    toPersianDigits = (value) => value.replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
  assert.equal(normalizeCardNumber(toPersianDigits(card)), card);
  assert.equal(formatCardNumber(card), card.match(/.{1,4}/g).join(" "));
  assert.equal(normalizeIban(`IR${toPersianDigits(iban.slice(2))}`), iban);
  assert.equal(formatIban(iban), iban.match(/.{1,4}/g).join(" "));
  assert.equal(isValidIranianCard(card), true);
  assert.equal(isValidIranianIban(iban), true);
});

test("migrates one legacy account and mirrors account one for old builds", () => {
  const legacy = { bank: "بانک نمونه", card: ["1111", "2222", "3333", "4444"].join(" "), iban: "", accountHolder: "نمونه" },
    migrated = getPaymentAccounts(legacy);
  assert.equal(migrated.length, 1);
  const next = withPaymentAccounts(legacy, [...migrated, { id: "second", bank: "بانک دوم", card: "", iban: "", accountHolder: "شریک" }]);
  assert.equal(next.paymentAccounts.length, 2);
  assert.equal(next.card, "1111222233334444");
  assert.equal(getPaymentAccounts(next).length, 2);
});

test("reconciles primary-account edits made by an older desktop build", () => {
  const original = withPaymentAccounts({}, [
      { id: "primary", bank: "old bank", card: "", iban: "", accountHolder: "old holder" },
      { id: "second", bank: "second bank", card: "", iban: "", accountHolder: "second holder" },
    ]),
    editedByOldBuild = {
      ...original,
      bank: "updated bank",
      accountHolder: "updated holder",
    },
    accounts = getPaymentAccounts(editedByOldBuild);
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0].bank, "updated bank");
  assert.equal(accounts[0].accountHolder, "updated holder");
  assert.equal(accounts[1].bank, "second bank");
});

test("keeps account-array values when no legacy fields exist", () => {
  const accounts = getPaymentAccounts({
    paymentAccounts: [{ id: "primary", bank: "array bank", card: "", iban: "", accountHolder: "array holder" }],
  });
  assert.equal(accounts[0].bank, "array bank");
  assert.equal(accounts[0].accountHolder, "array holder");
});

test("preserves manual balance metadata while normalizing payment accounts", () => {
  const settings = withPaymentAccounts({}, [{
    id: "primary", bank: "ملی", card: "", iban: "", accountHolder: "توحید",
    title: "حساب اصلی", openingDate: "2026-07-15", openingBalanceToman: 78_000_000,
  }]), account = getPaymentAccounts(settings)[0];

  assert.equal(account.title, "حساب اصلی");
  assert.equal(account.openingDate, "2026-07-15");
  assert.equal(account.openingBalanceToman, 78_000_000);
});

test("rejects malformed card and IBAN checksums", () => {
  const card = makeValidCard("123456789012345"), iban = makeValidIban("9990000000000000000001");
  assert.equal(isValidIranianCard(`${card.slice(0, -1)}${(Number(card.at(-1)) + 1) % 10}`), false);
  assert.equal(isValidIranianIban(`${iban.slice(0, -1)}${(Number(iban.at(-1)) + 1) % 10}`), false);
});
