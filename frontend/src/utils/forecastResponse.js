const ALLOWED_HORIZONS = [7, 14, 30];

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function addDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function getForecastDateRangeError(response, horizonDays) {
  const firstDate = response?.target_range?.firstDate;
  const lastDate = response?.target_range?.lastDate;
  if (!response?.cutoff_date || !firstDate || !lastDate) {
    return "La respuesta no incluye todas las fechas del corte histórico y del pronóstico.";
  }

  if (![response.cutoff_date, firstDate, lastDate].every(isIsoDate)) {
    return "La respuesta contiene fechas inválidas para el corte o el pronóstico.";
  }

  if (!ALLOWED_HORIZONS.includes(horizonDays) || response.horizon_days !== horizonDays) {
    return "El horizonte devuelto por el servidor no coincide con el solicitado.";
  }

  if (
    firstDate !== addDays(response.cutoff_date, 1)
    || lastDate !== addDays(firstDate, horizonDays - 1)
  ) {
    return `El rango de fechas recibido no corresponde al horizonte de ${horizonDays} días.`;
  }

  return null;
}

export function isValidForecastDemand(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function isValidSuggestedReplenishment(value) {
  return value === null || Number.isSafeInteger(value) && value >= 0;
}

export function hasValidInventoryProjection(response) {
  const inventory = response?.inventory;
  const stockProjected = response?.stock_projected;
  const risk = response?.risk;
  const suggestedReplenishment = response?.suggested_replenishment;
  const hasValidOptionalNumber = (value) => value === null
    || typeof value === "number" && Number.isFinite(value) && value >= 0;

  if (
    inventory !== null
    && (!inventory || typeof inventory !== "object" || Array.isArray(inventory))
  ) {
    return false;
  }
  if (
    inventory
    && (
      !hasValidOptionalNumber(inventory.stock_actual)
      || (inventory.stock_minimo !== null
        && (!Number.isSafeInteger(inventory.stock_minimo) || inventory.stock_minimo < 0))
    )
  ) {
    return false;
  }
  if (stockProjected !== null && (
    typeof stockProjected !== "number" || !Number.isFinite(stockProjected)
  )) {
    return false;
  }
  if (risk === null) {
    return suggestedReplenishment === null
      && stockProjected === null
      && typeof response.risk_unavailable_reason === "string"
      && Boolean(response.risk_unavailable_reason.trim())
      && typeof response.replenishment_unavailable_reason === "string"
      && Boolean(response.replenishment_unavailable_reason.trim());
  }
  if (
    typeof risk !== "boolean"
    || !inventory
    || !hasValidOptionalNumber(inventory.stock_actual)
    || inventory.stock_actual === null
    || !Number.isSafeInteger(inventory.stock_minimo)
    || inventory.stock_minimo < 0
    || stockProjected === null
    || !isValidSuggestedReplenishment(suggestedReplenishment)
    || suggestedReplenishment === null
  ) {
    return false;
  }

  return risk === (stockProjected <= inventory.stock_minimo)
    && suggestedReplenishment === Math.max(
      0,
      Math.ceil(inventory.stock_minimo + 1 - stockProjected)
    )
    && response.risk_unavailable_reason === null
    && response.replenishment_unavailable_reason === null;
}

export function hasValidForecastHistoryWindow(response) {
  const historyWindow = response?.history_window;
  const firstDate = historyWindow?.firstDate;
  const lastDate = historyWindow?.lastDate;
  return historyWindow?.require_complete_periods === true
    && isIsoDate(firstDate)
    && isIsoDate(lastDate)
    && firstDate <= lastDate;
}
