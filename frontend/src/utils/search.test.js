import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeLocalizedSearchTerm,
  normalizeSearchTerm,
} from "./search.js";

test("normalizes the ordinary search term by trimming and lowercasing", () => {
  assert.equal(normalizeSearchTerm("  Producto ABC  "), "producto abc");
});

test("preserves locale-aware lowercasing for prediction search", () => {
  const value = "  IÑAKI  ";
  assert.equal(normalizeLocalizedSearchTerm(value), value.trim().toLocaleLowerCase());
});
