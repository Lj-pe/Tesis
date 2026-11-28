const { evaluarComparacionH14 } = require('../evaluacion/compararPronosticoH14');

const FECHA_INICIO = '2026-10-28';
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
  const values = fechas.map((fecha) => {
    if (fecha >= '2026-10-28' && fecha <= '2026-11-10') return 1;
    if (fecha >= '2026-11-11') return 2;
    return 0;
  });
  const statuses = fechas.map(() => 'observed_available');
  return {
    dateIndex,
    products: new Map([[9, { values, statuses }]]),
  };
}

describe('comparación de pronóstico H14', () => {
  test('compara la política H14 y la referencia previa contra los mismos 14 días reales', () => {
    const fechasSolicitadas = [];
    const resultado = evaluarComparacionH14({
      products: [{ id_producto: 9, activo: 1 }],
      sales: [{ commercial_date: '2026-11-24' }],
      movements: [{ commercial_date: '2026-11-24' }],
    }, FECHA_FIN, {
      buildDailyPanel: (_datos, fechaFinal) => {
        fechasSolicitadas.push(fechaFinal);
        return crearPanel();
      },
      classifySegment: () => 'low',
      forecastProduct: (_panel, _productId, horizon) => ({
        available: true,
        demand: 25,
        horizon,
      }),
    });

    expect(fechasSolicitadas).toEqual(['2026-11-24', '2026-11-10']);
    expect(resultado.periodoReferencia).toEqual({
      inicio: '2026-10-28',
      fin: '2026-11-10',
    });
    expect(resultado.periodoPronosticado).toEqual({
      inicio: '2026-11-11',
      fin: '2026-11-24',
    });
    expect(resultado.conteos).toMatchObject({
      productosActivos: 1,
      pronosticosDisponibles: 1,
      objetivosObservables: 1,
      referenciasDisponibles: 1,
      productosComparables: 1,
      coberturaConjuntaPct: 100,
    });
    expect(resultado.comparacionGeneral.modeloActual).toEqual({
      MAE: 3,
      WAPE_pct: 100 * 3 / 28,
      sesgo_unidades: -3,
      productosComparables: 1,
      coberturaPct: 100,
    });
    expect(resultado.comparacionGeneral.referencia14DiasAnteriores).toEqual({
      MAE: 14,
      WAPE_pct: 50,
      sesgo_unidades: -14,
      productosComparables: 1,
      coberturaPct: 100,
    });
    expect(resultado.porModelo[0]).toEqual(expect.objectContaining({
      modelo: 'moving_average',
      productosComparables: 1,
    }));
  });

  test('excluye casos sin datos observables de la referencia previa', () => {
    const panel = crearPanel();
    panel.products.get(9).statuses[panel.dateIndex.get('2026-11-03')]
      = 'censored_or_unavailable';
    const resultado = evaluarComparacionH14({
      products: [{ id_producto: 9, activo: 1 }],
      sales: [],
      movements: [],
    }, FECHA_FIN, {
      buildDailyPanel: () => panel,
      classifySegment: () => 'low',
      forecastProduct: () => ({ available: true, demand: 10 }),
    });

    expect(resultado.conteos.referenciasDisponibles).toBe(0);
    expect(resultado.conteos.productosComparables).toBe(0);
    expect(resultado.comparacionGeneral.modeloActual.MAE).toBeNull();
  });
});
