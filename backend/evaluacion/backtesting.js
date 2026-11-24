const pool = require('../src/config/database');
const demandaModel = require('../src/models/demanda.model');
const {
  LABEL_START_DATE,
  POLICIES,
  SEGMENT_WINDOW_DAYS,
  buildDailyPanel,
  classifySegment,
  dateRange,
  forecastProduct,
  parseIsoDate,
} = require('../src/services/demandaPolicy.service');
const { calcularMetricas } = require('./metricas');

const HORIZONTES = [7, 14, 30];

function sumarDias(fecha, dias) {
  const resultado = parseIsoDate(fecha);
  resultado.setUTCDate(resultado.getUTCDate() + dias);
  return resultado.toISOString().slice(0, 10);
}

function obtenerAyerEnLima() {
  const partes = Object.fromEntries(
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
  const hoyEnLima = `${partes.year}-${partes.month}-${partes.day}`;
  return sumarDias(hoyEnLima, -1);
}

function generarOrigenes(fechaFinal, horizonte) {
  const primerOrigen = sumarDias(LABEL_START_DATE, SEGMENT_WINDOW_DAYS - 1);
  const ultimoOrigen = sumarDias(fechaFinal, -horizonte);
  if (primerOrigen > ultimoOrigen) return [];

  return dateRange(primerOrigen, ultimoOrigen)
    .filter((_, indice) => indice % horizonte === 0);
}

function filtrarDatosHasta(datos, fechaOrigen) {
  // Ninguna venta ni movimiento posterior al origen entra al pronóstico.
  return {
    products: datos.products,
    sales: datos.sales.filter(({ commercial_date: fecha }) => fecha <= fechaOrigen),
    movements: datos.movements.filter(({ commercial_date: fecha }) => fecha <= fechaOrigen),
  };
}

function obtenerDemandaReal(panelReal, productId, fechaOrigen, horizonte) {
  const serie = panelReal.products.get(Number(productId));
  if (!serie) {
    throw new Error(`No existe la serie real del producto ${productId}.`);
  }

  const valoresObjetivo = [];
  for (let dia = 1; dia <= horizonte; dia += 1) {
    const fecha = sumarDias(fechaOrigen, dia);
    const indice = panelReal.dateIndex.get(fecha);
    if (indice === undefined) {
      return { disponible: false, motivo: 'objetivo_fuera_del_historial' };
    }
    if (serie.statuses[indice] !== 'observed_available' || serie.values[indice] === null) {
      return { disponible: false, motivo: 'objetivo_censurado' };
    }
    valoresObjetivo.push(serie.values[indice]);
  }

  return {
    disponible: true,
    demanda: valoresObjetivo.reduce((total, unidades) => total + unidades, 0),
  };
}

function crearGrupo(segmento, modelo) {
  return {
    segmento,
    modelo: modelo || 'sin_modelo',
    intentos: 0,
    evaluaciones: [],
    prediccionesNoDisponibles: 0,
    objetivosNoEvaluables: 0,
    motivosNoEvaluacion: {},
  };
}

function obtenerGrupo(grupos, segmento, modelo) {
  const clave = `${segmento}|${modelo || 'sin_modelo'}`;
  if (!grupos.has(clave)) {
    grupos.set(clave, crearGrupo(segmento, modelo));
  }
  return grupos.get(clave);
}

function registrarMotivo(grupo, motivo) {
  grupo.motivosNoEvaluacion[motivo] =
    (grupo.motivosNoEvaluacion[motivo] || 0) + 1;
}

function crearResumenMetricas(grupo) {
  return {
    ...calcularMetricas(grupo.evaluaciones, grupo.intentos),
    segmento: grupo.segmento,
    modelo: grupo.modelo,
    prediccionesNoDisponibles: grupo.prediccionesNoDisponibles,
    objetivosNoEvaluables: grupo.objetivosNoEvaluables,
    motivosNoEvaluacion: grupo.motivosNoEvaluacion,
  };
}

function agruparMotivos(grupos) {
  const motivos = {};
  for (const grupo of grupos.values()) {
    for (const [motivo, cantidad] of Object.entries(grupo.motivosNoEvaluacion)) {
      motivos[motivo] = (motivos[motivo] || 0) + cantidad;
    }
  }
  return motivos;
}

function esFaltaDeEjemplosRidge(error, horizonte) {
  return error instanceof Error
    && error.message === `No hay ejemplos de entrenamiento Ridge para H${horizonte}.`;
}

function evaluarHorizonte(datos, panelReal, productosActivos, fechaFinal, horizonte) {
  const origenes = generarOrigenes(fechaFinal, horizonte);
  const grupos = new Map();
  const evaluaciones = [];
  let intentos = 0;
  let prediccionesNoDisponibles = 0;
  let objetivosNoEvaluables = 0;

  for (const fechaOrigen of origenes) {
    const datosDelOrigen = filtrarDatosHasta(datos, fechaOrigen);
    const panelDelOrigen = buildDailyPanel(datosDelOrigen, fechaOrigen);

    for (const producto of productosActivos) {
      const productId = Number(producto.id_producto);
      const serie = panelDelOrigen.products.get(productId);
      if (!serie) {
        throw new Error(`No se pudo reconstruir el producto ${productId} en ${fechaOrigen}.`);
      }

      const segmento = classifySegment(
        serie.values.slice(-SEGMENT_WINDOW_DAYS)
      );
      const modelo = segmento === 'unknown'
        ? null
        : POLICIES[horizonte][segmento].model;
      const grupo = obtenerGrupo(grupos, segmento, modelo);
      grupo.intentos += 1;
      intentos += 1;

      let pronostico;
      try {
        pronostico = forecastProduct(panelDelOrigen, productId, horizonte);
      } catch (error) {
        if (!esFaltaDeEjemplosRidge(error, horizonte)) throw error;
        grupo.prediccionesNoDisponibles += 1;
        prediccionesNoDisponibles += 1;
        registrarMotivo(grupo, 'ridge_sin_ejemplos_de_entrenamiento');
        continue;
      }

      if (!pronostico || !pronostico.available) {
        grupo.prediccionesNoDisponibles += 1;
        prediccionesNoDisponibles += 1;
        registrarMotivo(
          grupo,
          pronostico?.reason || 'pronostico_no_disponible'
        );
        continue;
      }

      const resultadoReal = obtenerDemandaReal(
        panelReal,
        productId,
        fechaOrigen,
        horizonte
      );
      if (!resultadoReal.disponible) {
        grupo.objetivosNoEvaluables += 1;
        objetivosNoEvaluables += 1;
        registrarMotivo(grupo, resultadoReal.motivo);
        continue;
      }

      const evaluacion = {
        productId,
        fechaOrigen,
        pronostico: pronostico.demand,
        real: resultadoReal.demanda,
      };
      grupo.evaluaciones.push(evaluacion);
      evaluaciones.push(evaluacion);
    }
  }

  const resumen = crearResumenMetricas({
    evaluaciones,
    intentos,
    prediccionesNoDisponibles,
    objetivosNoEvaluables,
    motivosNoEvaluacion: agruparMotivos(grupos),
    segmento: 'todos',
    modelo: 'todos',
  });

  return {
    horizonteDias: horizonte,
    origenesEvaluados: origenes.length,
    ...resumen,
    porSegmentoYModelo: [...grupos.values()].map(crearResumenMetricas),
  };
}

async function ejecutarBacktesting() {
  try {
    const ayerEnLima = obtenerAyerEnLima();
    const fechaFinal = process.argv[2] || ayerEnLima;
    parseIsoDate(fechaFinal);
    if (fechaFinal > ayerEnLima) {
      throw new RangeError('La fecha final no puede ser posterior a ayer en Lima.');
    }

    const datos = await demandaModel.getForecastDataset(fechaFinal);
    if (!datos.products.length) {
      throw new Error('No hay productos para evaluar en el historial consultado.');
    }
    const panelReal = buildDailyPanel(datos, fechaFinal);
    const productosActivos = datos.products.filter(
      (producto) => Number(producto.activo) === 1
    );
    if (!productosActivos.length) {
      throw new Error('No hay productos activos para evaluar.');
    }

    const resultados = HORIZONTES.map((horizonte) =>
      evaluarHorizonte(
        datos,
        panelReal,
        productosActivos,
        fechaFinal,
        horizonte
      )
    );

    console.log(JSON.stringify({
      fechaFinal,
      productosActivos: productosActivos.length,
      frecuenciaOrigenes: 'Un origen cada cantidad de días igual al horizonte.',
      definicionesMetricas: {
        mae: 'Promedio del error absoluto, en unidades por horizonte.',
        wape: 'Suma del error absoluto / suma de demanda real * 100; no definido si la demanda real suma cero.',
        sesgoPromedio: 'Promedio de pronóstico menos demanda real, en unidades; positivo indica sobrepronóstico.',
        porcentajeAciertoAproximado: 'Máximo entre 0 y 100 menos WAPE; no es una métrica estándar.',
      },
      resultados,
    }, null, 2));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  ejecutarBacktesting().catch((error) => {
    console.error('No se pudo completar el backtesting:', error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  ejecutarBacktesting,
  evaluarHorizonte,
  generarOrigenes,
};
