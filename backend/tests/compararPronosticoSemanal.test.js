const { evaluarComparacion } = require('../evaluacion/compararPronosticoSemanal');

const PRODUCT_IDS = [1, 2, 3];
const FECHA_INICIO = '2026-11-11';
const FECHA_FIN = '2026-11-24';

function crearPanel() {
  const fechas = [];
  for (let fecha = FECHA_INICIO; fecha <= FECHA_FIN;) {
    fechas.push(fecha);
    const siguiente = new Date(`${fecha}T00:00:00Z`);
    siguiente.setUTCDate(siguiente.getUTCDate() + 1);
    fecha = siguiente.toISOString().slice(0, 10);
  }
  const dateIndex = new Map(fechas.map((fecha, indice) => [fecha, indice]));
  const products = new Map(PRODUCT_IDS.map((id) => {
    const values = fechas.map((fecha) => {
      if (id === 1 && fecha >= '2026-11-11' && fecha <= '2026-11-17') return 1;
      if (id === 1 && fecha >= '2026-11-18') return 2;
      return 0;
    });
    const statuses = fechas.map(() => 'observed_available');
    if (id === 2) statuses[dateIndex.get('2026-11-12')] = 'censored_or_unavailable';
    if (id === 3) statuses[dateIndex.get('2026-11-20')] = 'censored_or_unavailable';
    return [id, { values, statuses }];
  }));
  return { products, dateIndex };
}

describe('comparación de pronóstico semanal', () => {
  test('compara ambos métodos contra la misma semana real y usa solo casos comunes', () => {
    const datos = {
      products: PRODUCT_IDS.map((id) => ({ id_producto: id, activo: 1 })),
      sales: [
        { product_id: 1, commercial_date: '2026-11-24' },
        { product_id: 1, commercial_date: '2026-11-18' },
      ],
      movements: [
        { product_id: 1, commercial_date: '2026-11-24' },
        { product_id: 1, commercial_date: '2026-11-18' },
      ],
    };
    const resultado = evaluarComparacion(datos, '2026-11-24', {
      buildDailyPanel: crearPanel,
      classifySegment: () => 'low',
      forecastProduct: (_panel, productId, horizon) => ({
        available: true,
        demand: productId === 1 ? 15 : 10,
        horizon,
      }),
    });

    expect(resultado.periodoReferencia).toEqual({
      inicio: '2026-11-11',
      fin: '2026-11-17',
    });
    expect(resultado.periodoPronosticado).toEqual({
      inicio: '2026-11-18',
      fin: '2026-11-24',
    });
    expect(resultado.conteos).toMatchObject({
      productosActivos: 3,
      pronosticosDisponibles: 3,
      objetivosObservables: 2,
      referenciasDisponibles: 2,
      productosComparables: 1,
    });
    expect(resultado.conteos.coberturaConjuntaPct).toBeCloseTo(100 / 3);
    expect(resultado.comparacionGeneral.modeloActual).toMatchObject({
      productosComparables: 1,
    });
    expect(resultado.comparacionGeneral.modeloActual.MAE).toBe(1);
    expect(resultado.comparacionGeneral.modeloActual.WAPE_pct).toBeCloseTo(100 / 14);
    expect(resultado.comparacionGeneral.modeloActual.sesgo_unidades).toBe(1);
    expect(resultado.comparacionGeneral.modeloActual.coberturaPct).toBeCloseTo(100 / 3);
    expect(resultado.comparacionGeneral.referenciaSemanaAnterior).toMatchObject({
      productosComparables: 1,
    });
    expect(resultado.comparacionGeneral.referenciaSemanaAnterior.MAE).toBe(7);
    expect(resultado.comparacionGeneral.referenciaSemanaAnterior.WAPE_pct).toBe(50);
    expect(resultado.comparacionGeneral.referenciaSemanaAnterior.sesgo_unidades).toBe(-7);
    expect(resultado.comparacionGeneral.referenciaSemanaAnterior.coberturaPct)
      .toBeCloseTo(100 / 3);
    expect(resultado.porModelo).toHaveLength(1);
    expect(resultado.porModelo[0]).toEqual(expect.objectContaining({
      modelo: 'moving_average',
      productosComparables: 1,
    }));
    expect(resultado.porModelo[0].coberturaPct).toBeCloseTo(100 / 3);
  });

  test('informa métricas nulas cuando no hay productos comparables', () => {
    const resultado = evaluarComparacion({
      products: [],
      sales: [],
      movements: [],
    }, '2026-11-24', {
      buildDailyPanel: () => ({ products: new Map(), dateIndex: new Map() }),
    });

    expect(resultado.conteos.productosComparables).toBe(0);
    expect(resultado.conteos.coberturaConjuntaPct).toBe(0);
    expect(resultado.comparacionGeneral.modeloActual).toEqual({
      MAE: null,
      WAPE_pct: null,
      sesgo_unidades: null,
      productosComparables: 0,
      coberturaPct: 0,
    });
  });
});
