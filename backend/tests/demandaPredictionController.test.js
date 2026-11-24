const { createDemandaPrediccionController } = require(
  '../src/controllers/demandaPrediccion.controller'
);
const { createDemandaModel } = require('../src/models/demanda.model');

const REFERENCE_NOW = new Date('2026-11-07T17:00:00.000Z');

function createController(model, now = REFERENCE_NOW) {
  return createDemandaPrediccionController(model, () => new Date(now));
}

function createResponse() {
  const res = {
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  return res;
}

function createDataset(dailyUnits = 1) {
  const products = [{
    id_producto: 9,
    categoria_id: 3,
    codigo_sku: 'SKU-9',
    nombre: 'Producto frecuente',
    marca: 'Marca de prueba',
    presentacion: 'Botella de 500 ml',
    activo: 1,
    stock_actual: 500,
    stock_minimo: 5,
  }];
  const sales = [];
  const movements = [{
    movement_id: 1,
    product_id: 9,
    delta_units: 1000,
    commercial_date: '2025-10-01',
    occurred_at: '2025-10-01 08:00:00',
  }];
  for (let index = 0; index < 401; index += 1) {
    const date = new Date(Date.UTC(2025, 9, 2 + index)).toISOString().slice(0, 10);
    if (dailyUnits > 0) {
      sales.push({ product_id: 9, commercial_date: date, units: dailyUnits });
      movements.push({
        movement_id: index + 2,
        product_id: 9,
        delta_units: -dailyUnits,
        commercial_date: date,
        occurred_at: `${date} 12:00:00`,
      });
    }
  }
  return { products, sales, movements };
}

describe('controlador de predicción de demanda sombra', () => {
  test.each([7, 14, 30])('devuelve H%i con corte y rango objetivo explícitos', async (horizon) => {
    const dataset = createDataset();
    dataset.products[0].stock_actual = 10;
    const model = {
      getForecastDataset: jest.fn().mockResolvedValue(dataset),
    };
    const controller = createController(model);
    const res = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: String(horizon) } },
      res
    );

    expect(model.getForecastDataset).toHaveBeenNthCalledWith(1, '2026-11-06', 9);
    expect(model.getForecastDataset).toHaveBeenNthCalledWith(2, '2026-11-06');
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.product).toEqual({
      id_producto: 9,
      categoria_id: 3,
      codigo_sku: 'SKU-9',
      nombre: 'Producto frecuente',
      marca: 'Marca de prueba',
      presentacion: 'Botella de 500 ml',
    });
    expect(body.cutoff_date).toBe('2026-11-06');
    expect(body.target_range.firstDate).toBe('2026-11-07');
    expect(body.target_range.lastDate).toBe(
      new Date(Date.UTC(2026, 10, 6 + horizon)).toISOString().slice(0, 10)
    );
    expect(body.history_window).toEqual(expect.objectContaining({
      lastDate: '2026-11-06',
      require_complete_periods: true,
    }));
    expect(body).not.toHaveProperty('monthly_history');
    expect(body.last_complete_week).toBe('2026-10-26');
    expect(body.prediction).toEqual(expect.objectContaining({
      segment: 'frequent',
      selected_method: 'ridge_history',
      model_version: expect.any(String),
      mode: 'shadow',
    }));
    expect(body.observability).toEqual(expect.objectContaining({
      observed_days: 401,
      unknown_days: 0,
      censored_days: 0,
      zero_days: 0,
      status: 'historical_cutoff_only',
    }));
    const projectedStock = 10 - body.prediction.demand;
    expect(body.prediction.demand).toBeCloseTo(horizon, 12);
    expect(body.inventory).toEqual({ stock_actual: 10, stock_minimo: 5 });
    expect(body.stock_projected).toBe(projectedStock);
    expect(body.risk).toBe(projectedStock <= 5);
    expect(body.risk_unavailable_reason).toBeNull();
    expect(body.suggested_replenishment).toBe(
      Math.max(0, Math.ceil(6 - projectedStock))
    );
    expect(body.replenishment_unavailable_reason).toBeNull();
  });

  test.each([
    [7, '2026-11-24'],
    [14, '2026-12-01'],
    [30, '2026-12-17'],
  ])('usa ayer en Lima como corte para H%i aunque no haya ventas ese día', async (
    horizon,
    expectedLastDate
  ) => {
    const clock = jest.fn(() => new Date('2026-11-18T14:00:00.000Z'));
    const model = {
      getForecastDataset: jest.fn().mockResolvedValue(createDataset()),
    };
    const controller = createDemandaPrediccionController(model, clock);
    const res = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: String(horizon) } },
      res
    );

    const body = res.json.mock.calls[0][0];
    expect(clock).toHaveBeenCalledTimes(1);
    expect(model.getForecastDataset).toHaveBeenCalledWith('2026-11-17');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(body.cutoff_date).toBe('2026-11-17');
    expect(body.target_range).toEqual({
      firstDate: '2026-11-18',
      lastDate: expectedLastDate,
    });
    expect(body.last_complete_week).toBe('2026-11-09');
    expect(body.observability).toEqual(expect.objectContaining({
      observed_days: 412,
      unknown_days: 0,
      zero_days: 11,
    }));
    expect(body.prediction).toEqual(expect.objectContaining({
      selected_method: 'ridge_history',
      segment: 'frequent',
    }));
    expect(model.getForecastDataset).toHaveBeenNthCalledWith(1, '2026-11-17', 9);
    expect(model.getForecastDataset).toHaveBeenNthCalledWith(2, '2026-11-17');
  });

  test.each([
    ['2026-11-18T04:30:00.000Z', '2026-11-16', '2026-11-17'],
    ['2026-11-18T05:30:00.000Z', '2026-11-17', '2026-11-18'],
  ])('resuelve el cambio de día de Lima: %s', async (instant, cutoff, forecastStart) => {
    const model = {
      getForecastDataset: jest.fn().mockResolvedValue(createDataset()),
    };
    const controller = createController(model, new Date(instant));
    const res = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: '7' } },
      res
    );

    const body = res.json.mock.calls[0][0];
    expect(model.getForecastDataset).toHaveBeenCalledWith(cutoff);
    expect(body.cutoff_date).toBe(cutoff);
    expect(body.target_range.firstDate).toBe(forecastStart);
  });

  test('rechaza horizonte no permitido y valida producto activo', async () => {
    const model = { getForecastDataset: jest.fn().mockResolvedValue(createDataset()) };
    const controller = createController(model);
    const invalidHorizon = createResponse();
    const inactiveProduct = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: '21' } },
      invalidHorizon
    );
    await controller.getProductForecast(
      { params: { productId: '10' }, query: { horizonte_dias: '7' } },
      inactiveProduct
    );

    expect(invalidHorizon.status).toHaveBeenCalledWith(400);
    expect(inactiveProduct.status).toHaveBeenCalledWith(404);
  });

  test('no convierte un historial censurado en una predicción de cero', async () => {
    const model = {
      getForecastDataset: jest.fn().mockResolvedValue({
        products: [{
          id_producto: 9,
          activo: 1,
          stock_actual: 0,
          nombre: 'Producto sin disponibilidad',
        }],
        sales: [],
        movements: [],
      }),
    };
    const controller = createController(model);
    const res = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: '7' } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringMatching(/pronóstico no disponible.*historial observable suficiente/i),
      reason: 'insufficient_observable_history',
      segment: 'unknown',
    }));
    expect(res.json.mock.calls[0][0]).not.toHaveProperty('prediction');
  });

  test('limita el dataset al producto seleccionado cuando la política no requiere Ridge agrupado', async () => {
    const model = {
      getForecastDataset: jest.fn().mockResolvedValue(createDataset(0)),
    };
    const controller = createController(model);
    const res = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: '7' } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].prediction).toEqual(expect.objectContaining({
      selected_method: 'moving_average',
      segment: 'low',
      demand: 0,
    }));
    expect(model.getForecastDataset).toHaveBeenCalledTimes(1);
    expect(model.getForecastDataset).toHaveBeenCalledWith('2026-11-06', 9);
  });

  test('calcula los indicadores usando el inventario del producto seleccionado', async () => {
    const dataset = createDataset(0);
    dataset.products.push({
      ...dataset.products[0],
      id_producto: 10,
      codigo_sku: 'SKU-10',
      nombre: 'Otro producto',
      stock_actual: 4,
      stock_minimo: 5,
    });
    dataset.movements.push({
      ...dataset.movements[0],
      movement_id: 2,
      product_id: 10,
    });
    const model = {
      getForecastDataset: jest.fn().mockResolvedValue(dataset),
    };
    const controller = createController(model);
    const firstResponse = createResponse();
    const secondResponse = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: '7' } },
      firstResponse
    );
    await controller.getProductForecast(
      { params: { productId: '10' }, query: { horizonte_dias: '7' } },
      secondResponse
    );

    const first = firstResponse.json.mock.calls[0][0];
    const second = secondResponse.json.mock.calls[0][0];
    expect(first.product.nombre).toBe('Producto frecuente');
    expect(first.suggested_replenishment).toBe(0);
    expect(second.product.nombre).toBe('Otro producto');
    expect(second.inventory).toEqual({ stock_actual: 4, stock_minimo: 5 });
    expect(second.risk).toBe(true);
    expect(second.suggested_replenishment).toBe(2);
  });

  test('deja los indicadores no disponibles y explica cuando falta el stock', async () => {
    const dataset = createDataset();
    dataset.products[0].stock_actual = null;
    const model = { getForecastDataset: jest.fn().mockResolvedValue(dataset) };
    const controller = createController(model);
    const res = createResponse();

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: '7' } },
      res
    );

    const body = res.json.mock.calls[0][0];
    expect(body.inventory).toBeNull();
    expect(body.risk).toBeNull();
    expect(body.suggested_replenishment).toBeNull();
    expect(body.risk_unavailable_reason).toMatch(/stock actual/i);
    expect(body.replenishment_unavailable_reason).toBe(body.risk_unavailable_reason);
  });

  test('devuelve error explícito ante fallo de lectura del dataset', async () => {
    const model = {
      getForecastDataset: jest.fn().mockRejectedValue(new Error('database unavailable')),
    };
    const controller = createController(model);
    const res = createResponse();
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    await controller.getProductForecast(
      { params: { productId: '9' }, query: { horizonte_dias: '7' } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'No se pudo calcular la predicción de demanda.',
    });
    consoleError.mockRestore();
  });
});

describe('extracción del dataset de predicción', () => {
  test('el catálogo conserva el ID y devuelve marca y presentación', async () => {
    const categories = [{ id_categoria: 3, nombre: 'Bebidas', estado: 'activo' }];
    const products = [{
      id_producto: 9,
      categoria_id: 3,
      codigo_sku: 'SKU-9',
      nombre: 'Gaseosa',
      marca: 'Marca de prueba',
      presentacion: 'Botella de 500 ml',
      estado: 'activo',
    }];
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM categorias')) return [categories, []];
        if (sql.includes('FROM productos p')) return [products, []];
        return [[], []];
      }),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
    };
    const model = createDemandaModel({
      getConnection: jest.fn().mockResolvedValue(connection),
    });

    await expect(model.getPredictionCatalog()).resolves.toEqual({
      categories,
      products,
    });

    const productQuery = connection.query.mock.calls.find(
      ([sql]) => sql.includes('FROM productos p')
    )[0];
    expect(productQuery).toMatch(/p\.id AS id_producto/);
    expect(productQuery).toMatch(/p\.marca/);
    expect(productQuery).toMatch(/p\.presentacion/);
    expect(products[0].id_producto).toBe(9);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('lee con una transacción de solo lectura y conserva los límites temporales', async () => {
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM productos p')) {
          return [[{
            id_producto: 9,
            marca: 'Marca de prueba',
            presentacion: 'Botella de 500 ml',
              stock_minimo: 3,
          }]];
        }
        if (sql.includes('FROM ventas v')) return [[{ product_id: 9 }]];
        if (sql.includes('FROM movimientos_inventario')) return [[{ product_id: 9 }]];
        return [[], []];
      }),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
    };
    const database = {
      getConnection: jest.fn().mockResolvedValue(connection),
    };
    const model = createDemandaModel(database);

    await expect(model.getForecastDataset('2026-11-17')).resolves.toEqual({
      products: [{
        id_producto: 9,
        marca: 'Marca de prueba',
        presentacion: 'Botella de 500 ml',
        stock_minimo: 3,
      }],
      sales: [{ product_id: 9 }],
      movements: [{ product_id: 9 }],
    });

    expect(database.getConnection).toHaveBeenCalledTimes(1);
    expect(connection.query).toHaveBeenCalledWith(
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'
    );
    expect(connection.query).toHaveBeenCalledWith(
      'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY'
    );
    const selectCalls = connection.query.mock.calls.filter(
      ([sql]) => sql.trim().startsWith('SELECT')
    );
    expect(selectCalls).toHaveLength(3);
    expect(selectCalls[0][0]).toMatch(/p\.marca/);
    expect(selectCalls[0][0]).toMatch(/p\.presentacion/);
    expect(selectCalls[0][0]).toMatch(/p\.stock_minimo/);
    for (const [sql] of selectCalls) {
      expect(sql.trim()).toMatch(/^SELECT/i);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP)\b/i);
    }
    expect(selectCalls[1][0]).toMatch(
      /v\.fecha_comercial < DATE_ADD\(\?, INTERVAL 1 DAY\)/
    );
    expect(selectCalls[2][0]).toMatch(
      /fecha_comercial < DATE_ADD\(\?, INTERVAL 1 DAY\)/
    );
    expect(selectCalls[1][1]).toEqual(['2025-10-01', '2026-11-17']);
    expect(selectCalls[2][1]).toEqual(['2025-10-01', '2026-11-17']);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('revierte y libera la conexión si falla una consulta del dataset', async () => {
    let selectCount = 0;
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.trim().startsWith('SELECT')) {
          selectCount += 1;
          if (selectCount === 2) throw new Error('database unavailable');
        }
        return [[], []];
      }),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
    };
    const model = createDemandaModel({
      getConnection: jest.fn().mockResolvedValue(connection),
    });

    await expect(model.getForecastDataset('2026-11-17'))
      .rejects.toThrow('database unavailable');

    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('filtra ventas y movimientos al producto cuando no se solicita el panel Ridge', async () => {
    const connection = {
      query: jest.fn().mockResolvedValue([[], []]),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
    };
    const model = createDemandaModel({
      getConnection: jest.fn().mockResolvedValue(connection),
    });

    await expect(model.getForecastDataset('2026-11-17', 9)).resolves.toEqual({
      products: [],
      sales: [],
      movements: [],
    });

    const selectCalls = connection.query.mock.calls.filter(
      ([sql]) => sql.trim().startsWith('SELECT')
    );
    expect(selectCalls).toHaveLength(3);
    expect(selectCalls[0][0]).toMatch(/WHERE p\.id = \?/);
    expect(selectCalls[0][1]).toEqual([9]);
    expect(selectCalls[1][0]).toMatch(/AND dv\.producto_id = \?/);
    expect(selectCalls[1][1]).toEqual(['2025-10-01', '2026-11-17', 9]);
    expect(selectCalls[2][0]).toMatch(/AND producto_id = \?/);
    expect(selectCalls[2][1]).toEqual(['2025-10-01', '2026-11-17', 9]);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });
});
