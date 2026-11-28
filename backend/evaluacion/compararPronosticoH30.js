const demandaModel = require('../src/models/demanda.model');
const pool = require('../src/config/database');
const {
  POLICIES,
  SEGMENT_WINDOW_DAYS,
  buildDailyPanel,
  classifySegment,
  forecastProduct,
  parseIsoDate,
} = require('../src/services/demandaPolicy.service');
const { calcularMetricas } = require('./metricas');

const HORIZONTE_DIAS = 30;
const FECHA_FORMATTER_LIMA = new Intl.DateTimeFormat('en', {
  timeZone: 'America/Lima',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function sumarDias(fecha, dias) {
  const resultado = parseIsoDate(fecha);
  resultado.setUTCDate(resultado.getUTCDate() + dias);
  return resultado.toISOString().slice(0, 10);
}

function obtenerAyerEnLima() {
  const partes = Object.fromEntries(
    FECHA_FORMATTER_LIMA.formatToParts(new Date())
      .filter(({ type }) => ['year', 'month', 'day'].includes(type))
      .map(({ type, value }) => [type, value])
  );
  const hoy = `${partes.year}-${partes.month}-${partes.day}`;
  return sumarDias(hoy, -1);
}

function obtenerDemandaObservable(panel, productId, fechaInicio, fechaFin) {
  const serie = panel.products.get(productId);
  if (!serie) return null;

  let demanda = 0;
  for (let fecha = fechaInicio; fecha <= fechaFin; fecha = sumarDias(fecha, 1)) {
    const indice = panel.dateIndex.get(fecha);
    if (
      indice === undefined
      || serie.statuses[indice] !== 'observed_available'
      || serie.values[indice] === null
    ) {
      return null;
    }
    demanda += Number(serie.values[indice]);
  }
  return Number.isFinite(demanda) && demanda >= 0 ? demanda : null;
}

function resumirMetricas(evaluaciones) {
  const metricas = calcularMetricas(evaluaciones, evaluaciones.length);
  return {
    MAE: metricas.mae,
    WAPE_pct: metricas.wapePorcentaje,
    sesgo_unidades: metricas.sesgoPromedio,
  };
}

function evaluarComparacionH30(datos, fechaFinal, servicios = {}) {
  const construirPanel = servicios.buildDailyPanel || buildDailyPanel;
  const clasificar = servicios.classifySegment || classifySegment;
  const pronosticar = servicios.forecastProduct || forecastProduct;
  const fechaObjetivoInicio = sumarDias(fechaFinal, -(HORIZONTE_DIAS - 1));
  const fechaOrigen = sumarDias(fechaObjetivoInicio, -1);
  const fechaReferenciaInicio = sumarDias(fechaOrigen, -(HORIZONTE_DIAS - 1));

  const panelReal = construirPanel(datos, fechaFinal);
  const datosAlCorte = {
    products: datos.products,
    sales: datos.sales.filter(({ commercial_date: fecha }) => fecha <= fechaOrigen),
    movements: datos.movements.filter(({ commercial_date: fecha }) => fecha <= fechaOrigen),
  };
  const panelPronostico = construirPanel(datosAlCorte, fechaOrigen);
  const productosActivos = datos.products.filter(
    (producto) => Number(producto.activo) === 1
  );
  const evaluacionesModelo = [];
  const evaluacionesReferencia = [];
  const grupos = new Map();
  const intentosPorModelo = new Map();
  const conteos = {
    productosActivos: productosActivos.length,
    pronosticosDisponibles: 0,
    objetivosObservables: 0,
    referenciasDisponibles: 0,
  };

  for (const producto of productosActivos) {
    const productId = Number(producto.id_producto);
    const serie = panelPronostico.products.get(productId);
    if (!serie) {
      throw new Error(`No se pudo reconstruir el producto ${productId} al corte.`);
    }

    const segmento = clasificar(serie.values.slice(-SEGMENT_WINDOW_DAYS));
    const modelo = segmento === 'unknown'
      ? null
      : POLICIES[HORIZONTE_DIAS][segmento].model;
    if (modelo) {
      intentosPorModelo.set(modelo, (intentosPorModelo.get(modelo) || 0) + 1);
    }

    let demandaPronosticada = null;
    if (modelo) {
      try {
        const resultado = pronosticar(panelPronostico, productId, HORIZONTE_DIAS);
        if (
          resultado?.available
          && Number.isFinite(resultado.demand)
          && resultado.demand >= 0
        ) {
          demandaPronosticada = resultado.demand;
          conteos.pronosticosDisponibles += 1;
        }
      } catch (error) {
        if (error.message !== 'No hay ejemplos de entrenamiento Ridge para H30.') {
          throw error;
        }
      }
    }

    const demandaReal = obtenerDemandaObservable(
      panelReal,
      productId,
      fechaObjetivoInicio,
      fechaFinal
    );
    if (demandaReal !== null) conteos.objetivosObservables += 1;

    const demandaReferencia = obtenerDemandaObservable(
      panelPronostico,
      productId,
      fechaReferenciaInicio,
      fechaOrigen
    );
    if (demandaReferencia !== null) conteos.referenciasDisponibles += 1;

    if (
      demandaPronosticada === null
      || demandaReal === null
      || demandaReferencia === null
    ) {
      continue;
    }

    const evaluacionModelo = {
      pronostico: demandaPronosticada,
      real: demandaReal,
    };
    const evaluacionReferencia = {
      pronostico: demandaReferencia,
      real: demandaReal,
    };
    evaluacionesModelo.push(evaluacionModelo);
    evaluacionesReferencia.push(evaluacionReferencia);

    if (!grupos.has(modelo)) {
      grupos.set(modelo, { segmento, modelo, modeloRows: [], referenciaRows: [] });
    }
    grupos.get(modelo).modeloRows.push(evaluacionModelo);
    grupos.get(modelo).referenciaRows.push(evaluacionReferencia);
  }

  const productosComparables = evaluacionesModelo.length;
  const coberturaConjuntaPct = conteos.productosActivos
    ? (productosComparables / conteos.productosActivos) * 100
    : 0;

  return {
    horizonteDias: HORIZONTE_DIAS,
    fechaCorte: fechaOrigen,
    periodoPronosticado: {
      inicio: fechaObjetivoInicio,
      fin: fechaFinal,
    },
    periodoReferencia: {
      inicio: fechaReferenciaInicio,
      fin: fechaOrigen,
    },
    conteos: {
      ...conteos,
      productosComparables,
      coberturaConjuntaPct,
    },
    comparacionGeneral: {
      modeloActual: {
        ...resumirMetricas(evaluacionesModelo),
        productosComparables,
        coberturaPct: coberturaConjuntaPct,
      },
      referencia30DiasAnteriores: {
        ...resumirMetricas(evaluacionesReferencia),
        productosComparables,
        coberturaPct: coberturaConjuntaPct,
      },
    },
    porModelo: Array.from(grupos.values()).map((grupo) => ({
      segmento: grupo.segmento,
      modelo: grupo.modelo,
      productosComparables: grupo.modeloRows.length,
      coberturaPct: intentosPorModelo.get(grupo.modelo)
        ? (grupo.modeloRows.length / intentosPorModelo.get(grupo.modelo)) * 100
        : 0,
      modeloActual: resumirMetricas(grupo.modeloRows),
      referencia30DiasAnteriores: resumirMetricas(grupo.referenciaRows),
    })),
  };
}

async function ejecutarComparacionH30(fechaFinal = process.argv[2] || obtenerAyerEnLima()) {
  parseIsoDate(fechaFinal);
  if (fechaFinal > obtenerAyerEnLima()) {
    throw new RangeError('La fecha final no puede ser posterior a ayer en Lima.');
  }

  try {
    const datos = await demandaModel.getForecastDataset(fechaFinal);
    if (!datos.products.some((producto) => Number(producto.activo) === 1)) {
      throw new Error('No hay productos activos para comparar.');
    }
    const resultado = evaluarComparacionH30(datos, fechaFinal);
    console.log(JSON.stringify(resultado, null, 2));
    return resultado;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  ejecutarComparacionH30().catch((error) => {
    console.error('No se pudo completar la comparación H30:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { evaluarComparacionH30, ejecutarComparacionH30 };
