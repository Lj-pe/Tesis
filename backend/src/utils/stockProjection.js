function parseNonNegativeNumber(value) {
  if (
    (typeof value !== 'number' && typeof value !== 'string')
    || (typeof value === 'string' && value.trim() === '')
  ) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function calculateStockProjection(stockActualValue, stockMinimumValue, forecastDemandValue) {
  const stockActual = parseNonNegativeNumber(stockActualValue);
  const parsedStockMinimum = parseNonNegativeNumber(stockMinimumValue);
  const stockMinimum = Number.isSafeInteger(parsedStockMinimum)
    ? parsedStockMinimum
    : null;
  const forecastDemand = parseNonNegativeNumber(forecastDemandValue);
  const unavailable = (reason) => ({
    available: false,
    reason,
    stock_actual: stockActual,
    stock_minimo: stockMinimum,
  });

  if (stockActual === null || !Number.isSafeInteger(stockActual)) {
    return unavailable('Falta un stock actual válido en vista_existencias.');
  }
  if (stockMinimum === null) {
    return unavailable('Falta un stock_minimo entero válido del producto.');
  }
  if (forecastDemand === null) {
    return unavailable('La demanda prevista no está disponible o no es válida.');
  }
  if (stockMinimum >= Number.MAX_SAFE_INTEGER) {
    return unavailable('El stock mínimo excede el rango numérico permitido.');
  }

  const projectedStock = stockActual - forecastDemand;
  const replenishment = Math.max(0, Math.ceil(stockMinimum + 1 - projectedStock));
  if (!Number.isFinite(projectedStock) || !Number.isSafeInteger(replenishment)) {
    return unavailable('El resultado excede el rango numérico permitido.');
  }

  return {
    available: true,
    stock_actual: stockActual,
    stock_minimo: stockMinimum,
    stock_projected: projectedStock,
    risk: projectedStock <= stockMinimum,
    suggested_replenishment: replenishment,
  };
}

module.exports = { calculateStockProjection };
