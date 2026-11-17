import assert from "node:assert/strict";
import test from "node:test";
import { formatDate, getTodayInLima } from "./date.js";

test("formats date-only values and Date objects like the pages did", () => {
  assert.equal(formatDate("2026-03-04T12:30:00Z"), "04/03/2026");
  assert.equal(formatDate(new Date(2026, 2, 4)), "04/03/2026");
  assert.equal(formatDate("not-a-date"), "—");
  assert.equal(formatDate(null), "—");
});

test("returns the current calendar date in Lima as an ISO date", () => {
  assert.match(getTodayInLima(), /^\d{4}-\d{2}-\d{2}$/);
});
