const FIRST_COMMERCIAL_DATE = '2025-10-01';
const LABEL_START_DATE = '2025-10-02';
const SEGMENT_WINDOW_DAYS = 56;
const MODEL_VERSION = 'v6-no-category-shadow-2';
const RIDGE_DEVELOPMENT_ORIGIN_START = '2025-12-01';
const RIDGE_DEVELOPMENT_ORIGIN_END = '2026-07-27';
const RIDGE_HOLDOUT_ORIGIN_END = '2026-10-05';
const { adidaForecast } = require('./prediccion/models/adidaWeighted.model');
const { movingAverage } = require('./prediccion/models/movingAverage.model');
const {
  fitRidge,
  predictRidge,
  ridgeFeatures,
  targetUnits,
} = require('./prediccion/models/ridge.model');

const POLICIES = {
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
};

function parseIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TypeError('Las fechas comerciales deben usar YYYY-MM-DD.');
  }
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.toISOString().slice(0, 10) !== value) {
    throw new TypeError('La fecha comercial no es válida.');
  }
  return parsed;
}

function addDays(date, days) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function dateRange(firstDate, lastDate) {
  const first = parseIsoDate(firstDate);
  const last = parseIsoDate(lastDate);
  const dates = [];
  for (let cursor = first; cursor <= last; cursor = addDays(cursor, 1)) {
    dates.push(formatDate(cursor));
  }
  return dates;
}

function getRidgeTrainingOrigins(horizon, cutoffDate) {
  if (![7, 14, 30].includes(horizon)) {
    throw new RangeError('Horizonte permitido: 7, 14 o 30 días.');
  }
  parseIsoDate(cutoffDate);
  const firstPostHoldoutTargetStart = formatDate(
    addDays(parseIsoDate(RIDGE_HOLDOUT_ORIGIN_END), horizon + 1)
  );
  const origins = [
    ...dateRange(RIDGE_DEVELOPMENT_ORIGIN_START, RIDGE_DEVELOPMENT_ORIGIN_END),
    ...dateRange(firstPostHoldoutTargetStart, cutoffDate),
  ].filter((date) => parseIsoDate(date).getUTCDay() === 1);
  return origins.filter((date) =>
    formatDate(addDays(parseIsoDate(date), horizon)) < cutoffDate
  );
}

function buildDailyPanel(dataset, lastDate) {
  const dates = dateRange(LABEL_START_DATE, lastDate);
  const dateIndex = new Map(dates.map((day, index) => [day, index]));
  const products = new Map();
  for (const product of dataset.products) {
    const id = Number(product.id_producto);
    if (!Number.isSafeInteger(id) || id <= 0 || products.has(id)) {
      throw new TypeError('El catálogo contiene un identificador de producto inválido o duplicado.');
    }
    products.set(id, {
      product,
      values: Array(dates.length).fill(null),
      statuses: Array(dates.length).fill('unknown_initial_balance'),
    });
  }

  const sales = new Map();
  for (const sale of dataset.sales) {
    const id = Number(sale.product_id);
    const quantity = Number(sale.units);
    if (!products.has(id) || !Number.isFinite(quantity) || quantity <= 0) {
      throw new TypeError('La extracción contiene ventas inválidas o fuera del catálogo.');
    }
    const day = sale.commercial_date;
    if (day < LABEL_START_DATE || day > lastDate) continue;
    const key = `${id}|${day}`;
    sales.set(key, (sales.get(key) || 0) + quantity);
  }

  const movementsByProductDay = new Map();
  for (const movement of dataset.movements) {
    const id = Number(movement.product_id);
    const day = movement.commercial_date;
    if (!products.has(id) || day < FIRST_COMMERCIAL_DATE || day > lastDate) {
      throw new TypeError('La extracción contiene movimientos fuera del período o del catálogo.');
    }
    const key = `${id}|${day}`;
    const rows = movementsByProductDay.get(key) || [];
    rows.push(movement);
    movementsByProductDay.set(key, rows);
  }

  for (const [productId, series] of products) {
    let stock = 0;
    const initialMovements = movementsByProductDay.get(`${productId}|${FIRST_COMMERCIAL_DATE}`) || [];
    for (const movement of initialMovements) {
      stock += Number(movement.delta_units);
    }
    if (!Number.isFinite(stock) || stock < 0) {
      throw new TypeError(`El saldo inicial reconstruido de ${productId} no es válido.`);
    }

    for (let index = 0; index < dates.length; index += 1) {
      const day = dates[index];
      const openingStock = stock;
      const movements = movementsByProductDay.get(`${productId}|${day}`) || [];
      movements.sort((left, right) =>
        String(left.occurred_at).localeCompare(String(right.occurred_at))
        || Number(left.movement_id) - Number(right.movement_id)
      );
      let minimumStock = openingStock;
      for (const movement of movements) {
        const delta = Number(movement.delta_units);
        if (!Number.isFinite(delta)) {
          throw new TypeError('La extracción contiene una variación de inventario inválida.');
        }
        stock += delta;
        minimumStock = Math.min(minimumStock, stock);
      }
      if (!Number.isFinite(stock) || stock < 0) {
        throw new TypeError(`El saldo reconstruido de ${productId} en ${day} es negativo.`);
      }

      const key = `${productId}|${day}`;
      const hasSale = sales.has(key);
      if (openingStock > 0 && minimumStock > 0 && stock > 0) {
        series.statuses[index] = 'observed_available';
        series.values[index] = sales.get(key) || 0;
      } else {
        series.statuses[index] = hasSale
          ? 'censored_with_recorded_sales'
          : 'censored_or_unavailable';
      }
    }
  }

  return { dates, dateIndex, products };
}

function classifySegment(values) {
  if (values.length !== SEGMENT_WINDOW_DAYS || values.some((value) => value === null)) {
    return 'unknown';
  }
  const salePositions = [];
  let units = 0;
  values.forEach((value, index) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) {
      throw new TypeError('El historial para segmentación contiene valores inválidos.');
    }
    units += numeric;
    if (numeric > 0) salePositions.push(index);
  });

  const intervals = salePositions.slice(1).map(
    (position, index) => position - salePositions[index]
  );
  const meanInterval = intervals.length
    ? intervals.reduce((total, interval) => total + interval, 0) / intervals.length
    : null;
  const daysSinceSale = salePositions.length
    ? values.length - salePositions[salePositions.length - 1] - 1
    : null;
  if (
    salePositions.length >= 8
    && meanInterval !== null
    && meanInterval <= 7
    && daysSinceSale <= 14
  ) {
    return 'frequent';
  }
  return units <= 8 ? 'low' : 'intermittent';
}

function trainFrequentRidge(
  panel,
  dates,
  dateIndex,
  horizon,
  windowDays,
  alpha,
  referenceOrigins
) {
  const trainingFeatures = [];
  const trainingTargets = [];
  const firstOrigin = parseIsoDate(RIDGE_DEVELOPMENT_ORIGIN_START);
  const lastDate = parseIsoDate(dates[dates.length - 1]);
  const origins = referenceOrigins
    ? referenceOrigins.map(parseIsoDate)
    : getRidgeTrainingOrigins(horizon, formatDate(lastDate)).map(parseIsoDate);
  for (const origin of origins) {
    if (origin < firstOrigin || origin > addDays(lastDate, -horizon)) continue;
    const originIndex = dateIndex.get(formatDate(origin));
    if (originIndex === undefined || originIndex < SEGMENT_WINDOW_DAYS - 1) continue;
    for (const [productId, series] of panel.products) {
      const segment = classifySegment(
        series.values.slice(originIndex - SEGMENT_WINDOW_DAYS + 1, originIndex + 1)
      );
      if (segment !== 'frequent') continue;
      const target = targetUnits(series.values, originIndex, horizon);
      if (target === null) continue;
      const features = ridgeFeatures(
        series.values, productId, originIndex, horizon, dates, windowDays
      );
      if (features) {
        trainingFeatures.push(features);
        trainingTargets.push(target);
      }
    }
  }
  if (!trainingTargets.length) {
    throw new Error(`No hay ejemplos de entrenamiento Ridge para H${horizon}.`);
  }
  return fitRidge(trainingFeatures, trainingTargets, alpha);
}

function forecastProduct(panel, productId, horizon, options = {}) {
  const policy = POLICIES[horizon];
  if (!policy) throw new RangeError('Horizonte permitido: 7, 14 o 30 días.');
  const series = panel.products.get(Number(productId));
  if (!series) return null;
  const originIndex = panel.dates.length - 1;
  const segment = classifySegment(
    series.values.slice(originIndex - SEGMENT_WINDOW_DAYS + 1, originIndex + 1)
  );
  if (segment === 'unknown') {
    return {
      available: false,
      reason: 'insufficient_observable_history',
      segment,
      model: null,
      demand: null,
      observedDays: series.values.filter((value) => value !== null).length,
    };
  }

  const selected = policy[segment];
  let demand;
  const originDate = panel.dates[originIndex];
  if (selected.model === 'ridge_history') {
    const features = ridgeFeatures(
      series.values,
      Number(productId),
      originIndex,
      horizon,
      panel.dates,
      selected.windowDays
    );
    if (!features) {
      return {
        available: false,
        reason: 'ridge_requires_complete_observed_history',
        segment,
        model: selected.model,
        demand: null,
      };
    }
    const model = trainFrequentRidge(
      panel,
      panel.dates,
      panel.dateIndex,
      horizon,
      selected.windowDays,
      selected.alpha,
      options.ridgeTrainingOrigins
        || getRidgeTrainingOrigins(horizon, originDate)
    );
    demand = predictRidge(model, features);
  } else if (selected.model === 'adida_weighted') {
    demand = adidaForecast(
      series.values,
      originIndex,
      horizon,
      selected.alpha,
      selected.halfLifeDays
    );
    if (demand === null) {
      return {
        available: false,
        reason: 'intermittent_model_requires_complete_observed_history',
        segment,
        model: selected.model,
        demand: null,
      };
    }
  } else {
    const rate = movingAverage(
      series.values,
      originIndex,
      selected.windowDays,
      selected.strategy
    );
    demand = Math.max(0, rate * horizon);
  }

  if (!Number.isFinite(demand) || demand < 0) {
    throw new Error('El modelo produjo un pronóstico no válido.');
  }
  const lastDate = parseIsoDate(originDate);
  const targetStart = formatDate(addDays(lastDate, 1));
  const targetEnd = formatDate(addDays(lastDate, horizon));
  return {
    available: true,
    segment,
    model: selected.model,
    configuration: selected,
    demand,
    observedDays: series.values.filter((value) => value !== null).length,
    targetStart,
    targetEnd,
    cutoffDate: originDate,
  };
}

module.exports = {
  FIRST_COMMERCIAL_DATE,
  LABEL_START_DATE,
  MODEL_VERSION,
  POLICIES,
  SEGMENT_WINDOW_DAYS,
  buildDailyPanel,
  classifySegment,
  dateRange,
  forecastProduct,
  getRidgeTrainingOrigins,
  parseIsoDate,
};
