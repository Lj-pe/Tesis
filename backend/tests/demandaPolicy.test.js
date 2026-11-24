const {
  LABEL_START_DATE,
  POLICIES,
  buildDailyPanel,
  classifySegment,
  forecastProduct,
  getRidgeTrainingOrigins,
} = require('../src/services/demandaPolicy.service');
const { adidaForecast } = require('../src/services/prediccion/models/adidaWeighted.model');
const { movingAverage } = require('../src/services/prediccion/models/movingAverage.model');
const {
  fitRidge,
  predictRidge,
} = require('../src/services/prediccion/models/ridge.model');

const REFERENCE_CUTOFF_DATE = '2026-11-06';
const DYNAMIC_CUTOFF_DATE = '2026-11-17';

function makeMovements(initialStock, dailySales) {
  const movements = [{
    movement_id: 1,
    product_id: 1,
    delta_units: initialStock,
    commercial_date: '2025-10-01',
    occurred_at: '2025-10-01 08:00:00',
  }];
  for (const [index, units] of dailySales.entries()) {
    const date = new Date(Date.UTC(2025, 9, 2 + index)).toISOString().slice(0, 10);
    if (units > 0) {
      movements.push({
        movement_id: index + 2,
        product_id: 1,
        delta_units: -units,
        commercial_date: date,
        occurred_at: `${date} 12:00:00`,
      });
    }
  }
  return movements;
}

function makeDataset({ initialStock = 1000, dailySales = [] } = {}) {
  return {
    products: [{
      id_producto: 1,
      activo: 1,
      stock_actual: initialStock,
      nombre: 'Producto de prueba',
    }],
    sales: dailySales.flatMap((units, index) => {
      if (!units) return [];
      const date = new Date(Date.UTC(2025, 9, 2 + index)).toISOString().slice(0, 10);
      return [{ product_id: 1, commercial_date: date, units }];
    }),
    movements: makeMovements(initialStock, dailySales),
  };
}

describe('política de pronóstico minimarket', () => {
  test('solo respalda ceros cuando el saldo permanece positivo todo el día', () => {
    const panel = buildDailyPanel(makeDataset({
      initialStock: 10,
      dailySales: [2, 8, 0],
    }), REFERENCE_CUTOFF_DATE);
    const series = panel.products.get(1);

    expect(panel.dates[0]).toBe(LABEL_START_DATE);
    expect(series.values.slice(0, 3)).toEqual([2, null, null]);
    expect(series.statuses.slice(0, 3)).toEqual([
      'observed_available',
      'censored_with_recorded_sales',
      'censored_or_unavailable',
    ]);
  });

  test('conserva el corte histórico y el rango objetivo de referencia', () => {
    const panel = buildDailyPanel(makeDataset(), REFERENCE_CUTOFF_DATE);
    const forecast = forecastProduct(panel, 1, 7);

    expect(panel.dates.at(-1)).toBe(REFERENCE_CUTOFF_DATE);
    expect(forecast.cutoffDate).toBe(REFERENCE_CUTOFF_DATE);
    expect(forecast.targetStart).toBe('2026-11-07');
    expect(forecast.targetEnd).toBe('2026-11-13');
  });

  test('conserva el corte aunque el último día no tenga ventas ni movimientos', () => {
    const panel = buildDailyPanel(makeDataset({
      initialStock: 1000,
      dailySales: Array(401).fill(1),
    }), DYNAMIC_CUTOFF_DATE);
    const series = panel.products.get(1);
    const firstNoSaleDay = panel.dateIndex.get('2026-11-07');
    const lastIndex = panel.dateIndex.get(DYNAMIC_CUTOFF_DATE);

    expect(panel.dates[0]).toBe(LABEL_START_DATE);
    expect(panel.dates[lastIndex]).toBe(DYNAMIC_CUTOFF_DATE);
    expect(series.values[panel.dateIndex.get(REFERENCE_CUTOFF_DATE)]).toBe(1);
    expect(series.values.slice(firstNoSaleDay, lastIndex + 1)).toEqual(
      Array(11).fill(0)
    );
    expect(series.statuses.slice(firstNoSaleDay, lastIndex + 1))
      .toEqual(Array(11).fill('observed_available'));
  });

  test('conserva la política completa de modelos, parámetros y ventanas', () => {
    expect(POLICIES).toEqual({
      7: {
        frequent: { model: 'ridge_history', windowDays: 90, alpha: 100 },
        intermittent: { model: 'adida_weighted', halfLifeDays: 90, alpha: 0.3 },
        low: { model: 'moving_average', windowDays: 45, strategy: 'rolling' },
      },
      14: {
        frequent: { model: 'ridge_history', windowDays: 60, alpha: 100 },
        intermittent: { model: 'adida_weighted', halfLifeDays: 150, alpha: 0.3 },
        low: { model: 'moving_average', windowDays: 56, strategy: 'rolling' },
      },
      30: {
        frequent: { model: 'ridge_history', windowDays: 90, alpha: 100 },
        intermittent: { model: 'adida_weighted', halfLifeDays: 210, alpha: 0.3 },
        low: { model: 'moving_average', windowDays: 90, strategy: 'weighted_full_history' },
      },
    });
  });

  test('clasifica solo mediante los 56 días anteriores, con reglas de frecuencia y volumen', () => {
    const frequent = Array.from({ length: 56 }, (_, index) =>
      index % 7 === 0 ? 1 : 0
    );
    const intermittent = Array.from({ length: 56 }, (_, index) =>
      index % 10 === 0 ? 2 : 0
    );

    expect(classifySegment(frequent)).toBe('frequent');
    expect(classifySegment(intermittent)).toBe('intermittent');
    expect(classifySegment(Array(56).fill(0))).toBe('low');
    expect(classifySegment([null, ...Array(55).fill(0)])).toBe('unknown');
  });

  test('una ventana móvil representa días calendario y no días observables acumulados', () => {
    const values = Array(100).fill(null);
    values[50] = 100;
    values[60] = 1;
    values[99] = 3;

    expect(movingAverage(values, 99, 45, 'rolling')).toBe(2);
  });

  test('un producto frecuente se pronostica más allá del último día del panel', () => {
    const dailySales = Array(401).fill(1);
    const panel = buildDailyPanel(
      makeDataset({ initialStock: 1000, dailySales }),
      REFERENCE_CUTOFF_DATE
    );
    const forecast = forecastProduct(panel, 1, 7);

    expect(forecast.available).toBe(true);
    expect(forecast.segment).toBe('frequent');
    expect(forecast.model).toBe('ridge_history');
    expect(Number.isFinite(forecast.demand)).toBe(true);
  });

  test.each([
    [
      'Ridge para productos frecuentes',
      () => Array(401).fill(1),
      'frequent',
      'ridge_history',
      { 7: 7, 14: 14, 30: 30 },
    ],
    [
      'ADIDA ponderado para productos intermitentes',
      () => Array.from({ length: 401 }, (_, index) =>
        [350, 364, 378, 392].includes(index) ? 3 : 0
      ),
      'intermittent',
      'adida_weighted',
      { 7: 1.275, 14: 2.55, 30: 5.464285714285714 },
    ],
    [
      'media móvil para productos de bajo volumen',
      () => Array.from({ length: 401 }, (_, index) =>
        index % 20 === 0 ? 2 : 0
      ),
      'low',
      'moving_average',
      { 7: 0.9333333333333333, 14: 1.5, 30: 3.2455065560407084 },
    ],
  ])('protege selección y resultados numéricos: %s', (
    _name,
    createDailySales,
    expectedSegment,
    expectedModel,
    expectedDemand
  ) => {
    const panel = buildDailyPanel(makeDataset({
      initialStock: 1000,
      dailySales: createDailySales(),
    }), REFERENCE_CUTOFF_DATE);

    for (const horizon of [7, 14, 30]) {
      const forecast = forecastProduct(panel, 1, horizon);

      expect(forecast).toEqual(expect.objectContaining({
        available: true,
        segment: expectedSegment,
        model: expectedModel,
        cutoffDate: REFERENCE_CUTOFF_DATE,
      }));
      expect(forecast.demand).toBeCloseTo(expectedDemand[horizon], 12);
      expect(forecast.targetStart).toBe('2026-11-07');
      expect(forecast.targetEnd).toBe(
        new Date(Date.UTC(2026, 10, 6 + horizon)).toISOString().slice(0, 10)
      );
    }
  });

  test.each([7, 14, 30])(
    'mantiene orígenes de desarrollo y excluye HOLDOUT para Ridge H%i',
    (horizon) => {
      const origins = getRidgeTrainingOrigins(horizon, '2026-10-05');

      expect(origins).toHaveLength(35);
      expect(origins[0]).toBe('2025-12-01');
      expect(origins[34]).toBe('2026-07-27');
      expect(origins.every((origin) =>
        new Date(`${origin}T00:00:00Z`).getUTCDay() === 1
      )).toBe(true);
      expect(origins.every((origin) =>
        origin < '2026-09-07' || origin > '2026-10-05'
      )).toBe(true);
      expect(origins.every((origin) => {
        const targetEnd = new Date(`${origin}T00:00:00Z`);
        targetEnd.setUTCDate(targetEnd.getUTCDate() + horizon);
        return targetEnd.toISOString().slice(0, 10) < '2026-10-05';
      })).toBe(true);
    }
  );

  test.each([
    [7, ['2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09']],
    [14, ['2026-10-26', '2026-11-02']],
    [30, []],
  ])('incorpora entrenamiento posterior a HOLDOUT solo con etiquetas maduras para H%i', (
    horizon,
    expectedPostHoldoutOrigins
  ) => {
    const origins = getRidgeTrainingOrigins(horizon, DYNAMIC_CUTOFF_DATE);
    const postHoldoutOrigins = origins.filter((origin) => origin > '2026-07-27');
    const lastHoldoutTarget = new Date('2026-10-05T00:00:00Z');
    lastHoldoutTarget.setUTCDate(lastHoldoutTarget.getUTCDate() + horizon);

    expect(origins.slice(0, 35)).toEqual(getRidgeTrainingOrigins(horizon, '2026-10-05'));
    expect(postHoldoutOrigins).toEqual(expectedPostHoldoutOrigins);
    expect(postHoldoutOrigins.every((origin) => {
      const targetStart = new Date(`${origin}T00:00:00Z`);
      targetStart.setUTCDate(targetStart.getUTCDate() + 1);
      return targetStart > lastHoldoutTarget;
    })).toBe(true);
    expect(origins.every((origin) => {
      const targetEnd = new Date(`${origin}T00:00:00Z`);
      targetEnd.setUTCDate(targetEnd.getUTCDate() + horizon);
      return targetEnd.toISOString().slice(0, 10) < DYNAMIC_CUTOFF_DATE;
    })).toBe(true);
  });

  test('Ridge coincide con scikit-learn en un fixture numérico de referencia', () => {
    const features = [
      { a: 0, b: 1 },
      { a: 1, b: 0 },
      { a: 2, b: 1 },
      { a: 3, b: 0 },
    ];
    const model = fitRidge(features, [1, 2, 2, 4], 100);
    const prediction = predictRidge(model, { a: 1.5, b: 1 });

    expect(prediction).toBeCloseTo(2.24278574, 7);
  });

  test('ADIDA ponderado coincide con el fixture de referencia de Python v6', () => {
    const history = Array(140).fill(0);
    for (const [index, units] of [
      [3, 2],
      [20, 3],
      [40, 1],
      [41, 4],
      [88, 5],
      [102, 2],
      [120, 3],
      [139, 1],
    ]) {
      history[index] = units;
    }

    expect(adidaForecast(history, history.length - 1, 7, 0.3, 90))
      .toBeCloseTo(0.7647762229409446, 12);
  });
});
