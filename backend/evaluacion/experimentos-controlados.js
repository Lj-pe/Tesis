const pool = require('../src/config/database');
const demandaPolicy = require('../src/services/demandaPolicy.service');
const { calcularMetricas } = require('./metricas');
const {
  POLICIES,
  SEGMENT_WINDOW_DAYS,
  buildDailyPanel,
  classifySegment,
  forecastProduct,
  getRidgeTrainingOrigins,
  parseIsoDate,
} = demandaPolicy;
const {
  adidaForecast,
} = require('../src/services/prediccion/models/adidaWeighted.model');
const {
  movingAverage,
} = require('../src/services/prediccion/models/movingAverage.model');
const {
  fitRidge,
  predictRidge,
  ridgeFeatures,
  targetUnits,
} = require('../src/services/prediccion/models/ridge.model');

const FIRST_COMMERCIAL_DATE = '2025-10-01';
const DEVELOPMENT_ORIGIN_END = '2026-07-27';
const FEATURE_SETS = ['recent_sales_28d', 'historical_unit_price', 'historical_presentation'];
const WINDOWS = {
  7: [30, 60, 90],
  14: [90, 120, 150],
  30: [150, 180, 210],
};
const SEGMENT_BY_MODEL = {
  ridge_history: 'frequent',
  adida_weighted: 'intermittent',
  moving_average: 'low',
};

function addDays(date, days) {
  const result = parseIsoDate(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function yesterdayInLima() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      timeZone: 'America/Lima',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date())
      .filter(({ type }) => ['year', 'month', 'day'].includes(type))
      .map(({ type, value }) => [type, value])
  );
  return addDays(`${parts.year}-${parts.month}-${parts.day}`, -1);
}

async function loadReadOnlyDataset(lastDate) {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    transactionStarted = true;

    const [databaseRows] = await connection.query('SELECT DATABASE() AS database_name');
    const [products] = await connection.query(
      `SELECT p.id AS id_producto, p.categoria_id, p.codigo AS codigo_sku,
              p.nombre, p.marca, p.presentacion, p.activo,
              e.unidades_disponibles AS stock_actual
       FROM productos p
       LEFT JOIN vista_existencias e ON e.producto_id = p.id
       ORDER BY p.id`
    );
    const [sales] = await connection.query(
      `SELECT dv.producto_id AS product_id,
              DATE_FORMAT(v.fecha_comercial, '%Y-%m-%d') AS commercial_date,
              SUM(dv.cantidad) AS units
       FROM ventas v
       INNER JOIN detalle_ventas dv ON dv.venta_id = v.id
       WHERE v.estado = 'realizada'
         AND v.fecha_comercial >= ?
         AND v.fecha_comercial < DATE_ADD(?, INTERVAL 1 DAY)
       GROUP BY dv.producto_id, DATE(v.fecha_comercial)
       ORDER BY dv.producto_id, DATE(v.fecha_comercial)`,
      [FIRST_COMMERCIAL_DATE, lastDate]
    );
    const [saleEvents] = await connection.query(
      `SELECT dv.id AS detail_id, v.id AS sale_id,
              dv.producto_id AS product_id,
              DATE_FORMAT(v.fecha_comercial, '%Y-%m-%d') AS commercial_date,
              dv.cantidad AS units,
              dv.precio_unitario AS unit_price,
              dv.presentacion_producto AS presentation
       FROM ventas v
       INNER JOIN detalle_ventas dv ON dv.venta_id = v.id
       WHERE v.estado = 'realizada'
         AND v.fecha_comercial >= ?
         AND v.fecha_comercial < DATE_ADD(?, INTERVAL 1 DAY)
       ORDER BY dv.producto_id, v.fecha_comercial, v.id, dv.id`,
      [FIRST_COMMERCIAL_DATE, lastDate]
    );
    const [movements] = await connection.query(
      `SELECT id AS movement_id, producto_id AS product_id, tipo,
              variacion_unidades AS delta_units,
              DATE_FORMAT(fecha_comercial, '%Y-%m-%d') AS commercial_date,
              DATE_FORMAT(ocurrido_en, '%Y-%m-%d %H:%i:%s') AS occurred_at
       FROM movimientos_inventario
       WHERE fecha_comercial >= ?
         AND fecha_comercial < DATE_ADD(?, INTERVAL 1 DAY)
       ORDER BY producto_id, fecha_comercial, ocurrido_en, id`,
      [FIRST_COMMERCIAL_DATE, lastDate]
    );
    const [historyTables] = await connection.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = DATABASE()
         AND (
           LOWER(table_name) LIKE '%historial%'
           OR LOWER(table_name) LIKE '%history%'
           OR LOWER(table_name) LIKE '%auditoria%'
           OR LOWER(table_name) LIKE '%version%'
         )
       ORDER BY table_name`
    );

    await connection.commit();
    transactionStarted = false;
    return {
      database: databaseRows[0]?.database_name,
      products,
      sales,
      saleEvents,
      movements,
      historyTables: historyTables.map(({ table_name: name }) => name),
    };
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('No se pudo cerrar el snapshot de evaluación:', rollbackError);
      }
    }
    throw error;
  } finally {
    connection.release();
  }
}

function indexSaleEvents(saleEvents) {
  const indexed = new Map();
  for (const event of saleEvents) {
    const productId = Number(event.product_id);
    if (!indexed.has(productId)) indexed.set(productId, []);
    indexed.get(productId).push({
      ...event,
      product_id: productId,
      unit_price: event.unit_price === null ? null : Number(event.unit_price),
      units: Number(event.units),
    });
  }
  return indexed;
}

function targetForOrigin(panelReal, productId, origin, horizon) {
  const series = panelReal.products.get(Number(productId));
  if (!series) throw new Error(`No existe la serie real del producto ${productId}.`);
  let demand = 0;
  for (let day = 1; day <= horizon; day += 1) {
    const targetDate = addDays(origin, day);
    const index = panelReal.dateIndex.get(targetDate);
    if (index === undefined) {
      return { available: false, reason: 'objetivo_fuera_del_historial' };
    }
    if (series.statuses[index] !== 'observed_available' || series.values[index] === null) {
      return { available: false, reason: 'objetivo_censurado' };
    }
    demand += Number(series.values[index]);
  }
  return { available: true, demand };
}

function createContexts(dataset, finalDate, horizon) {
  const panelReal = buildDailyPanel(dataset, finalDate);
  const activeProducts = dataset.products.filter((product) => Number(product.activo) === 1);
  const allOrigins = require('./backtesting').generarOrigenes(finalDate, horizon);
  const longestWindow = Math.max(...WINDOWS[horizon]);
  const origins = allOrigins.filter((origin) =>
    (panelReal.dateIndex.get(origin) + 1) >= longestWindow
  );
  const contexts = [];

  for (const origin of origins) {
    const dataAtOrigin = {
      products: dataset.products,
      sales: dataset.sales.filter(({ commercial_date: date }) => date <= origin),
      movements: dataset.movements.filter(({ commercial_date: date }) => date <= origin),
    };
    const panel = buildDailyPanel(dataAtOrigin, origin);
    const records = activeProducts.map((product) => {
      const productId = Number(product.id_producto);
      const series = panel.products.get(productId);
      if (!series) throw new Error(`Falta el producto ${productId} en ${origin}.`);
      const segment = classifySegment(series.values.slice(-SEGMENT_WINDOW_DAYS));
      const model = segment === 'unknown' ? null : POLICIES[horizon][segment]?.model || null;
      const target = targetForOrigin(panelReal, productId, origin, horizon);
      return {
        id: `${origin}|${productId}`,
        productId,
        origin,
        segment,
        model,
        targetAvailable: target.available,
        targetDemand: target.available ? target.demand : null,
        targetReason: target.available ? null : target.reason,
      };
    });
    contexts.push({ origin, panel, records });
  }

  return {
    allOrigins: allOrigins.length,
    commonOrigins: origins.length,
    excludedEarlyOrigins: allOrigins.length - origins.length,
    contexts,
  };
}

function lastEventAtOrBefore(events, origin, predicate = () => true) {
  if (!events) return null;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].commercial_date <= origin && predicate(events[index])) {
      return events[index];
    }
  }
  return null;
}

function addFeatureSet(features, featureSet, series, originIndex, origin, productId, eventsByProduct) {
  if (featureSet === 'none') return features;

  if (featureSet === 'recent_sales_28d') {
    const recent = series.values.slice(Math.max(0, originIndex - 27), originIndex + 1);
    const observed = recent.filter((value) => value !== null).map(Number);
    const positive = observed.filter((value) => value > 0);
    features.recent_28d_observed_fraction = observed.length / 28;
    features.recent_28d_mean_observed = observed.length
      ? observed.reduce((sum, value) => sum + value, 0) / observed.length
      : 0;
    features.recent_28d_positive_fraction = observed.length
      ? positive.length / observed.length
      : 0;
    return features;
  }

  const events = eventsByProduct.get(productId);
  if (featureSet === 'historical_unit_price') {
    const lastPricedSale = lastEventAtOrBefore(
      events,
      origin,
      ({ unit_price }) => Number.isFinite(unit_price) && unit_price > 0
    );
    features.historical_price_known = lastPricedSale ? 1 : 0;
    features.last_observed_unit_price = lastPricedSale ? lastPricedSale.unit_price : 0;
    return features;
  }

  if (featureSet === 'historical_presentation') {
    const lastPresentation = lastEventAtOrBefore(
      events,
      origin,
      ({ presentation }) => typeof presentation === 'string' && presentation.trim().length > 0
    );
    features.historical_presentation_known = lastPresentation ? 1 : 0;
    if (lastPresentation) {
      features[`historical_presentation=${encodeURIComponent(lastPresentation.presentation)}`] = 1;
    }
    return features;
  }

  throw new RangeError(`Conjunto de variables no reconocido: ${featureSet}.`);
}

function trainRidgeAtOrigin(panel, horizon, windowDays, alpha, featureSet, eventsByProduct, originDate) {
  const features = [];
  const targets = [];
  const firstOrigin = parseIsoDate('2025-12-01');
  const lastDate = parseIsoDate(panel.dates[panel.dates.length - 1]);
  const trainingOrigins = getRidgeTrainingOrigins(horizon, originDate).map(parseIsoDate);

  for (const trainingOrigin of trainingOrigins) {
    if (trainingOrigin < firstOrigin || trainingOrigin > addDays(lastDate.toISOString().slice(0, 10), -horizon)) {
      continue;
    }
    const trainingDate = trainingOrigin.toISOString().slice(0, 10);
    const originIndex = panel.dateIndex.get(trainingDate);
    if (originIndex === undefined || originIndex < SEGMENT_WINDOW_DAYS - 1) continue;

    for (const [productId, series] of panel.products) {
      if (classifySegment(series.values.slice(
        originIndex - SEGMENT_WINDOW_DAYS + 1,
        originIndex + 1
      )) !== 'frequent') {
        continue;
      }
      const target = targetUnits(series.values, originIndex, horizon);
      if (target === null) continue;
      const rowFeatures = ridgeFeatures(
        series.values,
        productId,
        originIndex,
        horizon,
        panel.dates,
        windowDays
      );
      if (!rowFeatures) continue;
      features.push(addFeatureSet(
        rowFeatures,
        featureSet,
        series,
        originIndex,
        trainingDate,
        productId,
        eventsByProduct
      ));
      targets.push(target);
    }
  }

  if (!targets.length) return null;
  return fitRidge(features, targets, alpha);
}

function createWindowConfigs(horizon, model) {
  const segment = SEGMENT_BY_MODEL[model];
  const policy = POLICIES[horizon][segment];
  const baselineLookback = model === 'adida_weighted'
    ? 'all'
    : (model === 'moving_average' && policy.strategy === 'weighted_full_history')
      ? 'all'
      : policy.windowDays;
  const configs = [{
    id: `baseline-${baselineLookback}`,
    label: `baseline (${baselineLookback === 'all' ? 'historial completo' : `${baselineLookback} días`})`,
    model,
    lookbackDays: baselineLookback,
    baseline: true,
  }];
  for (const days of WINDOWS[horizon]) {
    const existing = configs.find((config) => config.lookbackDays === days);
    if (existing) {
      existing.candidateWindowDays = days;
    } else {
      configs.push({
        id: `window-${days}`,
        label: `${days} días`,
        model,
        lookbackDays: days,
        candidateWindowDays: days,
        baseline: false,
      });
    }
  }
  return configs;
}

function createFeatureConfigs(horizon) {
  const baselineWindowDays = POLICIES[horizon].frequent.windowDays;
  return [
    { id: 'feature-none', label: 'baseline sin variables adicionales', featureSet: 'none', baseline: true },
    ...FEATURE_SETS.map((featureSet) => ({
      id: `feature-${featureSet}`,
      label: featureSet,
      featureSet,
      baseline: false,
    })),
  ].map((config) => ({
    ...config,
    model: 'ridge_history',
    lookbackDays: baselineWindowDays,
  }));
}

function predictContext(context, horizon, config, eventsByProduct) {
  const segment = SEGMENT_BY_MODEL[config.model];
  const records = context.records.filter((record) => record.model === config.model);
  const predictions = new Map();
  if (!records.length) return predictions;

  if (config.model === 'ridge_history') {
    const windowDays = Number(config.lookbackDays);
    const alpha = POLICIES[horizon].frequent.alpha;
    const featureSet = config.featureSet || 'none';
    const model = trainRidgeAtOrigin(
      context.panel,
      horizon,
      windowDays,
      alpha,
      featureSet,
      eventsByProduct,
      context.origin
    );
    for (const record of records) {
      if (!model) {
        predictions.set(record.id, { available: false, reason: 'ridge_sin_ejemplos_de_entrenamiento' });
        continue;
      }
      const series = context.panel.products.get(record.productId);
      const originIndex = context.panel.dates.length - 1;
      const rowFeatures = ridgeFeatures(
        series.values,
        record.productId,
        originIndex,
        horizon,
        context.panel.dates,
        windowDays
      );
      if (!rowFeatures) {
        predictions.set(record.id, { available: false, reason: 'ridge_requires_complete_observed_history' });
        continue;
      }
      const features = addFeatureSet(
        rowFeatures,
        featureSet,
        series,
        originIndex,
        context.origin,
        record.productId,
        eventsByProduct
      );
      predictions.set(record.id, {
        available: true,
        demand: predictRidge(model, features),
      });
    }
    return predictions;
  }

  const policy = POLICIES[horizon][segment];
  for (const record of records) {
    const series = context.panel.products.get(record.productId);
    const values = series.values;
    const originIndex = values.length - 1;
    let demand;

    if (config.model === 'adida_weighted') {
      const history = config.lookbackDays === 'all'
        ? values
        : values.slice(-Number(config.lookbackDays));
      demand = adidaForecast(
        history,
        history.length - 1,
        horizon,
        policy.alpha,
        policy.halfLifeDays
      );
    } else {
      const history = config.lookbackDays === 'all'
        ? values
        : values.slice(-Number(config.lookbackDays));
      const averagingWindow = policy.strategy === 'weighted_full_history'
        ? policy.windowDays
        : Number(config.lookbackDays);
      demand = movingAverage(
        history,
        history.length - 1,
        averagingWindow,
        policy.strategy
      ) * horizon;
    }

    if (demand === null || !Number.isFinite(demand) || demand < 0) {
      predictions.set(record.id, {
        available: false,
        reason: 'historial_no_disponible_o_pronostico_invalido',
      });
    } else {
      predictions.set(record.id, { available: true, demand });
    }
  }
  return predictions;
}

function runConfigs(contexts, horizon, configs, eventsByProduct) {
  const results = new Map(configs.map((config) => [config.id, new Map()]));
  for (const config of configs) {
    const byRecord = results.get(config.id);
    for (const context of contexts) {
      const predictions = predictContext(context, horizon, config, eventsByProduct);
      if (config.baseline && (config.featureSet === undefined || config.featureSet === 'none')) {
        for (const record of context.records.filter((row) => row.model === config.model)) {
          assertProductionBaselineMatches(
            context,
            horizon,
            config,
            record,
            predictions.get(record.id) || { available: false }
          );
        }
      }
      for (const [recordId, prediction] of predictions) {
        byRecord.set(recordId, prediction);
      }
    }
  }
  return results;
}

function recordsInSplit(contexts, model, split) {
  const contextList = contexts.filter(({ origin }) =>
    split === 'development'
      ? origin <= DEVELOPMENT_ORIGIN_END
      : origin > DEVELOPMENT_ORIGIN_END
  );
  return contextList.flatMap((context) =>
    context.records.filter((record) => record.model === model)
  );
}

function rounded(value) {
  return value === null || value === undefined ? null : Number(value.toFixed(4));
}

function metricsFor(rows, attempts) {
  const metrics = calcularMetricas(rows, attempts);
  return {
    validPredictions: metrics.evaluacionesValidas,
    coveragePercent: rounded(metrics.coberturaPorcentaje),
    mae: rounded(metrics.mae),
    wapePercent: rounded(metrics.wapePorcentaje),
    bias: rounded(metrics.sesgoPromedio),
  };
}

function commonRecordIds(records, configIds, predictionResults) {
  return records
    .filter((record) => record.targetAvailable)
    .filter((record) => configIds.every((configId) =>
      predictionResults.get(configId).get(record.id)?.available
    ))
    .map(({ id }) => id);
}

function assertProductionBaselineMatches(context, horizon, config, record, prediction) {
  if (!config.baseline || (config.featureSet && config.featureSet !== 'none')) return;
  let productionPrediction;
  try {
    const result = forecastProduct(context.panel, record.productId, horizon);
    productionPrediction = result?.available
      ? { available: true, demand: result.demand }
      : { available: false };
  } catch (error) {
    if (
      !(error instanceof Error)
      || error.message !== `No hay ejemplos de entrenamiento Ridge para H${horizon}.`
    ) {
      throw error;
    }
    productionPrediction = { available: false };
  }
  if (productionPrediction.available !== prediction.available) {
    throw new Error(
      `El baseline experimental no coincide con producción para ${record.id}, H${horizon}.`
    );
  }
  if (
    prediction.available
    && Math.abs(productionPrediction.demand - prediction.demand) > 1e-9
  ) {
    throw new Error(
      `El baseline experimental difiere de producción para ${record.id}, H${horizon}.`
    );
  }
}

function summarizeConfig(config, records, predictions, pairedIds) {
  const scored = records
    .filter((record) => record.targetAvailable)
    .map((record) => ({ record, prediction: predictions.get(record.id) }))
    .filter(({ prediction }) => prediction?.available);
  const evaluations = scored.map(({ record, prediction }) => ({
    pronostico: prediction.demand,
    real: record.targetDemand,
  }));
  const pairedRows = records
    .filter((record) => pairedIds.has(record.id))
    .map((record) => ({
      pronostico: predictions.get(record.id).demand,
      real: record.targetDemand,
    }));
  const unavailable = records.filter((record) =>
    !predictions.get(record.id)?.available
  ).length;
  const objectivesNotEvaluable = records.filter((record) => !record.targetAvailable).length;
  return {
    id: config.id,
    configuration: config.label,
    isBaseline: config.baseline,
    lookbackDays: config.lookbackDays,
    ...(config.candidateWindowDays ? { candidateWindowDays: config.candidateWindowDays } : {}),
    ...(config.featureSet ? { featureSet: config.featureSet } : {}),
    attempts: records.length,
    predictionsUnavailable: unavailable,
    objectivesNotEvaluable,
    ownValidCohort: metricsFor(evaluations, records.length),
    pairedValidCount: pairedRows.length,
    pairedMetrics: pairedRows.length ? metricsFor(pairedRows, pairedRows.length) : null,
  };
}

function compareConfigs(contexts, model, configs, predictionResults, split) {
  const records = recordsInSplit(contexts, model, split);
  const ids = configs.map(({ id }) => id);
  const pairedIds = new Set(commonRecordIds(records, ids, predictionResults));
  const configurations = configs.map((config) =>
    summarizeConfig(config, records, predictionResults.get(config.id), pairedIds)
  );
  return {
    attempts: records.length,
    pairedValidTargets: pairedIds.size,
    configurations,
  };
}

function chooseDevelopmentBest(comparison) {
  const options = comparison.configurations
    .filter(({ pairedMetrics }) => pairedMetrics && pairedMetrics.wapePercent !== null);
  options.sort((left, right) =>
    left.pairedMetrics.wapePercent - right.pairedMetrics.wapePercent
    || left.pairedMetrics.mae - right.pairedMetrics.mae
    || Number(right.isBaseline) - Number(left.isBaseline)
  );
  return options.length
    ? { configuration: options[0].configuration, id: options[0].id }
    : null;
}

function summarizeWindowFamily(contexts, horizon, model, eventsByProduct) {
  const configs = createWindowConfigs(horizon, model);
  const predictionResults = runConfigs(contexts, horizon, configs, eventsByProduct);
  const development = compareConfigs(
    contexts,
    model,
    configs,
    predictionResults,
    'development'
  );
  const holdout = compareConfigs(
    contexts,
    model,
    configs,
    predictionResults,
    'holdout'
  );
  return {
    model,
    windowDevelopmentEnd: DEVELOPMENT_ORIGIN_END,
    development,
    finalHoldout: holdout,
    selectedOnDevelopment: chooseDevelopmentBest(development),
  };
}

function summarizeFeatureFamily(contexts, horizon, eventsByProduct) {
  const configs = createFeatureConfigs(horizon);
  const predictionResults = runConfigs(contexts, horizon, configs, eventsByProduct);
  const development = compareConfigs(
    contexts,
    'ridge_history',
    configs,
    predictionResults,
    'development'
  );
  const holdout = compareConfigs(
    contexts,
    'ridge_history',
    configs,
    predictionResults,
    'holdout'
  );
  return {
    model: 'ridge_history',
    baselineWindowDays: POLICIES[horizon].frequent.windowDays,
    development,
    finalHoldout: holdout,
    selectedOnDevelopment: chooseDevelopmentBest(development),
  };
}

function summarizeFeatureData(dataset, eventsByProduct) {
  const eventCount = dataset.saleEvents.length;
  const pricedEvents = dataset.saleEvents.filter((event) =>
    Number.isFinite(Number(event.unit_price)) && Number(event.unit_price) > 0
  );
  const withPresentation = dataset.saleEvents.filter((event) =>
    typeof event.presentation === 'string' && event.presentation.trim().length > 0
  );
  const productsWithPriceChanges = [...eventsByProduct.values()].filter((events) => {
    const prices = new Set(events
      .map(({ unit_price }) => unit_price)
      .filter((price) => Number.isFinite(price) && price > 0));
    return prices.size > 1;
  }).length;
  const productsWithPresentationChanges = [...eventsByProduct.values()].filter((events) => {
    const presentations = new Set(events
      .map(({ presentation }) => presentation)
      .filter((presentation) => typeof presentation === 'string' && presentation.trim()));
    return presentations.size > 1;
  }).length;
  return {
    saleDetailRows: eventCount,
    saleDetailsWithHistoricalPrice: pricedEvents.length,
    saleDetailsWithPresentationSnapshot: withPresentation.length,
    productsWithMoreThanOneObservedPrice: productsWithPriceChanges,
    productsWithMoreThanOneObservedPresentation: productsWithPresentationChanges,
    categoryAndBrand: 'Solo se obtienen del catálogo actual; sin historial temporal verificable, se excluyen.',
  };
}

function baselineConfiguration() {
  return Object.fromEntries(Object.entries(POLICIES).map(([horizon, segments]) => [
    `H${horizon}`,
    Object.fromEntries(Object.entries(segments).map(([segment, config]) => [
      segment,
      { ...config },
    ])),
  ]));
}

async function ejecutarExperimentos() {
  const yesterday = yesterdayInLima();
  const finalDate = process.argv[2] || yesterday;
  parseIsoDate(finalDate);
  if (finalDate > yesterday) {
    throw new RangeError('La fecha final no puede ser posterior a ayer en Lima.');
  }

  const dataset = await loadReadOnlyDataset(finalDate);
  if (dataset.database !== 'minimarket_tesis') {
    throw new Error(`Base de datos inesperada: ${dataset.database || 'desconocida'}. Se esperaba minimarket_tesis.`);
  }
  if (!dataset.products.length) throw new Error('No hay productos para evaluar.');
  const eventsByProduct = indexSaleEvents(dataset.saleEvents);
  const activeProducts = dataset.products.filter((product) => Number(product.activo) === 1);
  if (!activeProducts.length) throw new Error('No hay productos activos para evaluar.');

  const byHorizon = [];
  for (const horizon of [7, 14, 30]) {
    const { contexts, allOrigins, commonOrigins, excludedEarlyOrigins } =
      createContexts(dataset, finalDate, horizon);
    const windows = Object.keys(SEGMENT_BY_MODEL).map((model) =>
      summarizeWindowFamily(contexts, horizon, model, eventsByProduct)
    );
    byHorizon.push({
      horizonDays: horizon,
      generatedOrigins: allOrigins,
      commonOriginsWithMaximumWindowAvailable: commonOrigins,
      excludedEarlyOrigins,
      windowExperiments: windows,
      additionalVariableExperiments: summarizeFeatureFamily(
        contexts,
        horizon,
        eventsByProduct
      ),
    });
  }

  console.log(JSON.stringify({
    database: dataset.database,
    finalDate,
    activeProducts: activeProducts.length,
    readOnly: true,
    developmentOriginsThrough: DEVELOPMENT_ORIGIN_END,
    finalHoldoutOriginsAfter: DEVELOPMENT_ORIGIN_END,
    baselineConfiguration: baselineConfiguration(),
    additionalVariableData: summarizeFeatureData(dataset, eventsByProduct),
    temporalHistoryTableCandidates: dataset.historyTables,
    selectionRule: 'Menor WAPE emparejado en desarrollo; el holdout final no se usa para seleccionar.',
    cohortRule: 'Mismos productos, orígenes y objetivos por horizonte/modelo; métricas emparejadas solo en objetivos evaluables con pronóstico disponible en todas las configuraciones de la familia.',
    results: byHorizon,
  }, null, 2));
}

if (require.main === module) {
  ejecutarExperimentos()
    .catch((error) => {
      console.error('No se completó la experimentación:', error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}

module.exports = {
  addFeatureSet,
  createContexts,
  createFeatureConfigs,
  createWindowConfigs,
  loadReadOnlyDataset,
  summarizeFeatureData,
  ejecutarExperimentos,
};
