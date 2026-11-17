import assert from "node:assert/strict";
import test from "node:test";
import { formatCurrency, toCents } from "./money.js";

test("converts decimal strings to cents using BigInt", () => {
  assert.equal(toCents("12"), 1200n);
  assert.equal(toCents("12.3"), 1230n);
  assert.equal(toCents("12.34"), 1234n);
  assert.equal(toCents("12.345"), 0n);
  assert.equal(toCents(null), 0n);
});

test("formats PEN with the existing whole-unit grouping and two cent digits", () => {
  assert.equal(formatCurrency(123456n), "S/ 1,234.56");
  assert.equal(formatCurrency(0n), "S/ 0.00");
  assert.equal(formatCurrency(-1n), "S/ 0.-1");
});
