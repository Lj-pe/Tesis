const { evaluarComparacionH30 } = require('../evaluacion/compararPronosticoH30');

const FECHA_INICIO = '2026-09-26';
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
  const values = fechas.map((fecha) => (
    fecha <= '2026-10-25' ? 1 : 2
  ));
  const statuses = fechas.map(() => 'observed_available');
  return {
    dateIndex,
    products: new Map([[9, { values, statuses }]]),
  };
}

describe('comparación de pronóstico H30', () => {
  test('compara la política H30 y la referencia previa contra los mismos 30 días reales', () => {
    const fechasSolicitadas = [];
    const resultado = evaluarComparacionH30({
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
        demand: 55,
        horizon,
      }),
    });

    expect(fechasSolicitadas).toEqual(['2026-11-24', '2026-10-25']);
    expect(resultado.periodoReferencia).toEqual({
      inicio: '2026-09-26',
      fin: '2026-10-25',
    });
    expect(resultado.periodoPronosticado).toEqual({
      inicio: '2026-10-26',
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
    expect(resultado.comparacionGeneral.modeloActual).toMatchObject({
      MAE: 5,
      sesgo_unidades: -5,
      productosComparables: 1,
      coberturaPct: 100,
    });
    expect(resultado.comparacionGeneral.modeloActual.WAPE_pct).toBeCloseTo(100 * 5 / 60);
    expect(resultado.comparacionGeneral.referencia30DiasAnteriores).toEqual({
      MAE: 30,
      WAPE_pct: 50,
      sesgo_unidades: -30,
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
    panel.products.get(9).statuses[panel.dateIndex.get('2026-10-01')]
      = 'censored_or_unavailable';
    const resultado = evaluarComparacionH30({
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
