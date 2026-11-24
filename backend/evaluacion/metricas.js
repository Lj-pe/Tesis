function calcularMetricas(evaluaciones, intentos) {
  if (!Array.isArray(evaluaciones)) {
    throw new TypeError('Las evaluaciones deben ser una lista.');
  }
  if (!Number.isSafeInteger(intentos) || intentos < evaluaciones.length) {
    throw new TypeError('La cantidad de intentos debe incluir las evaluaciones válidas.');
  }

  let errorAbsolutoTotal = 0;
  let errorConSignoTotal = 0;
  let demandaRealTotal = 0;

  for (const evaluacion of evaluaciones) {
    const { pronostico, real } = evaluacion;
    if (
      !Number.isFinite(pronostico)
      || pronostico < 0
      || !Number.isFinite(real)
      || real < 0
    ) {
      throw new TypeError('Cada evaluación debe tener demanda real y pronóstico válidos.');
    }

    const error = pronostico - real;
    errorAbsolutoTotal += Math.abs(error);
    errorConSignoTotal += error;
    demandaRealTotal += real;
  }

  const evaluacionesValidas = evaluaciones.length;
  const mae = evaluacionesValidas
    ? errorAbsolutoTotal / evaluacionesValidas
    : null;
  // WAPE no se define cuando la suma de demanda real es cero.
  const wape = demandaRealTotal > 0
    ? (errorAbsolutoTotal / demandaRealTotal) * 100
    : null;
  const sesgoPromedio = evaluacionesValidas
    ? errorConSignoTotal / evaluacionesValidas
    : null;

  return {
    intentos,
    evaluacionesValidas,
    coberturaPorcentaje: intentos
      ? (evaluacionesValidas / intentos) * 100
      : 0,
    mae,
    wapePorcentaje: wape,
    sesgoPromedio,
    // Complemento aproximado de WAPE; no es una métrica estándar de acierto.
    porcentajeAciertoAproximado: wape === null
      ? null
      : Math.max(0, 100 - wape),
  };
}

module.exports = { calcularMetricas };
