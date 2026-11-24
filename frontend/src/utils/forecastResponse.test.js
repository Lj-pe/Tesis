import assert from "node:assert/strict";
import test from "node:test";
import {
  getForecastDateRangeError,
  hasValidInventoryProjection,
  hasValidForecastHistoryWindow,
  isValidForecastDemand,
  isValidSuggestedReplenishment,
} from "./forecastResponse.js";

function createResponse(overrides = {}) {
  return {
    prediction: { demand: 0 },
    last_complete_week: null,
    history_window: {
      firstDate: "2026-05-17",
      lastDate: "2026-11-17",
      require_complete_periods: true,
    },
    cutoff_date: "2026-11-17",
    horizon_days: 7,
    target_range: {
      firstDate: "2026-11-18",
      lastDate: "2026-11-24",
    },
    history: [],
    daily_history: [],
    ...overrides,
  };
}

test("acepta rangos del servidor inclusivos para horizontes de 7, 14 y 30 días", () => {
  const cases = [
    [7, "2026-11-24"],
    [14, "2026-12-01"],
    [30, "2026-12-17"],
  ];

  for (const [horizon, lastDate] of cases) {
    assert.equal(getForecastDateRangeError(createResponse({
      horizon_days: horizon,
      target_range: { firstDate: "2026-11-18", lastDate },
    }), horizon), null);
  }
});

test("rechaza respuestas a las que les faltan fechas del corte o del rango", () => {
  assert.match(
    getForecastDateRangeError(createResponse({ cutoff_date: undefined }), 7),
    /no incluye todas las fechas/
  );
  assert.match(
    getForecastDateRangeError(createResponse({ target_range: { firstDate: "2026-11-18" } }), 7),
    /no incluye todas las fechas/
  );
});

test("rechaza fechas no ISO o fechas de calendario inválidas", () => {
  assert.match(
    getForecastDateRangeError(createResponse({
      target_range: { firstDate: "18/11/2026", lastDate: "2026-11-24" },
    }), 7),
    /fechas inválidas/
  );
  assert.match(
    getForecastDateRangeError(createResponse({
      cutoff_date: "2026-02-30",
    }), 7),
    /fechas inválidas/
  );
});

test("rechaza fechas incoherentes con el corte o el horizonte devuelto", () => {
  assert.match(
    getForecastDateRangeError(createResponse({
      target_range: { firstDate: "2026-11-17", lastDate: "2026-11-23" },
    }), 7),
    /no corresponde al horizonte/
  );
  assert.match(
    getForecastDateRangeError(createResponse({
      target_range: { firstDate: "2026-11-18", lastDate: "2026-11-25" },
    }), 7),
    /no corresponde al horizonte/
  );
  assert.match(
    getForecastDateRangeError(createResponse({ horizon_days: 14 }), 7),
    /no coincide con el solicitado/
  );
});

test("acepta demanda cero real y rechaza valores ausentes o inválidos", () => {
  assert.equal(isValidForecastDemand(0), true);
  for (const value of [null, undefined, "", "0", "no-numérico", NaN, Infinity, -1]) {
    assert.equal(isValidForecastDemand(value), false);
  }
});

test("permite reposición nula en modo sombra y rechaza valores faltantes o inválidos", () => {
  assert.equal(isValidSuggestedReplenishment(null), true);
  assert.equal(isValidSuggestedReplenishment(0), true);
  assert.equal(isValidSuggestedReplenishment(1), true);
  for (const value of [undefined, "", "0", "no-numérico", NaN, Infinity, -1, 1.5]) {
    assert.equal(isValidSuggestedReplenishment(value), false);
  }
});

test("valida la coherencia entre el stock proyectado, riesgo y reposición", () => {
  assert.equal(hasValidInventoryProjection({
    inventory: { stock_actual: 10, stock_minimo: 5 },
    stock_projected: 4,
    risk: true,
    risk_unavailable_reason: null,
    suggested_replenishment: 2,
    replenishment_unavailable_reason: null,
  }), true);
  assert.equal(hasValidInventoryProjection({
    inventory: { stock_actual: 10, stock_minimo: 5 },
    stock_projected: 7,
    risk: false,
    risk_unavailable_reason: null,
    suggested_replenishment: 0,
    replenishment_unavailable_reason: null,
  }), true);
  assert.equal(hasValidInventoryProjection({
    inventory: null,
    stock_projected: null,
    risk: null,
    risk_unavailable_reason: "Falta el stock actual.",
    suggested_replenishment: null,
    replenishment_unavailable_reason: "Falta el stock actual.",
  }), true);
  assert.equal(hasValidInventoryProjection({
    inventory: { stock_actual: 10, stock_minimo: 5 },
    stock_projected: 4,
    risk: false,
    risk_unavailable_reason: null,
    suggested_replenishment: 0,
    replenishment_unavailable_reason: null,
  }), false);
});

test("requiere una ventana completa y válida en respuestas de todos los horizontes", () => {
  assert.equal(hasValidForecastHistoryWindow(createResponse()), true);
  for (const history_window of [
    null,
    undefined,
    {},
    { firstDate: "", lastDate: "2026-11-17", require_complete_periods: true },
    { firstDate: "2026-05-17", lastDate: null, require_complete_periods: true },
    { firstDate: "2026-02-30", lastDate: "2026-11-17", require_complete_periods: true },
    { firstDate: "2026-11-17", lastDate: "2026-05-17", require_complete_periods: true },
    { firstDate: "2026-05-17", lastDate: "2026-11-17", require_complete_periods: false },
  ]) {
    assert.equal(hasValidForecastHistoryWindow(createResponse({ history_window })), false);
  }
});
