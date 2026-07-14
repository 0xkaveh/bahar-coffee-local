import assert from "node:assert/strict";
import test from "node:test";
import {
  formatTomanNumber,
  millionTomanLabel,
  parseTomanInput,
} from "../app/lib/currency.mjs";

test("formats full toman amounts with dot grouping", () => {
  assert.equal(formatTomanNumber(78_000_000), "78.000.000");
  assert.equal(millionTomanLabel(78), "78.000.000 تومان");
});

test("parses Latin, Persian and Arabic grouped toman amounts without changing scale", () => {
  assert.equal(parseTomanInput("78.000.000"), 78_000_000);
  assert.equal(parseTomanInput("۷۸٬۰۰۰٬۰۰۰"), 78_000_000);
  assert.equal(parseTomanInput("٧٨,٠٠٠,٠٠٠ تومان"), 78_000_000);
  assert.equal(parseTomanInput("−50.000"), -50_000);
});
