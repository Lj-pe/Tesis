function dot(left, right) {
  return left.reduce((sum, value, index) => sum + value * right[index], 0);
}

function solveCholesky(matrix, vector) {
  const size = vector.length;
  const lower = Array.from({ length: size }, () => Array(size).fill(0));
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column <= row; column += 1) {
      let value = matrix[row][column];
      for (let k = 0; k < column; k += 1) {
        value -= lower[row][k] * lower[column][k];
      }
      if (row === column) {
        if (!(value > 0) || !Number.isFinite(value)) {
          throw new Error('No se pudo resolver el sistema Ridge: matriz no positiva definida.');
        }
        lower[row][column] = Math.sqrt(value);
      } else {
        lower[row][column] = value / lower[column][column];
      }
    }
  }

  const intermediate = Array(size).fill(0);
  for (let row = 0; row < size; row += 1) {
    let value = vector[row];
    for (let column = 0; column < row; column += 1) {
      value -= lower[row][column] * intermediate[column];
    }
    intermediate[row] = value / lower[row][row];
  }
  const solution = Array(size).fill(0);
  for (let row = size - 1; row >= 0; row -= 1) {
    let value = intermediate[row];
    for (let column = row + 1; column < size; column += 1) {
      value -= lower[column][row] * solution[column];
    }
    solution[row] = value / lower[row][row];
  }
  return solution;
}

function fitRidge(features, targets, alpha) {
  if (!features.length || features.length !== targets.length) {
    throw new TypeError('Ridge requiere features y objetivos de igual longitud no vacía.');
  }
  const names = [...new Set(features.flatMap((row) => Object.keys(row)))].sort();
  const matrix = features.map((row) => names.map((name) => Number(row[name] || 0)));
  if (matrix.some((row) => row.some((value) => !Number.isFinite(value)))) {
    throw new TypeError('Ridge recibió una variable no finita.');
  }
  const means = names.map((_, column) =>
    matrix.reduce((sum, row) => sum + row[column], 0) / matrix.length
  );
  const targetMean = targets.reduce((sum, value) => sum + value, 0) / targets.length;
  const centered = matrix.map((row) => row.map((value, column) => value - means[column]));
  const centeredTargets = targets.map((value) => value - targetMean);
  const gram = Array.from({ length: names.length }, () => Array(names.length).fill(0));
  const right = Array(names.length).fill(0);

  for (let row = 0; row < centered.length; row += 1) {
    for (let left = 0; left < names.length; left += 1) {
      right[left] += centered[row][left] * centeredTargets[row];
      for (let column = 0; column <= left; column += 1) {
        gram[left][column] += centered[row][left] * centered[row][column];
      }
    }
  }
  for (let row = 0; row < names.length; row += 1) {
    gram[row][row] += alpha;
    for (let column = 0; column < row; column += 1) {
      gram[column][row] = gram[row][column];
    }
  }

  return {
    names,
    means,
    targetMean,
    coefficients: solveCholesky(gram, right),
  };
}

function predictRidge(model, features) {
  const values = model.names.map((name) => Number(features[name] || 0));
  const centered = values.map((value, index) => value - model.means[index]);
  return Math.max(0, model.targetMean + dot(centered, model.coefficients));
}

function ridgeFeatures(values, productId, originIndex, horizon, dates, windowDays) {
  const firstIndex = Math.max(0, originIndex - windowDays + 1);
  const historyValues = values.slice(firstIndex, originIndex + 1);
  if (!historyValues.length || historyValues.some((value) => value === null)) return null;
  const history = historyValues.map(Number);
  const mean = history.reduce((sum, value) => sum + value, 0) / history.length;
  const positiveFraction = history.filter((value) => value > 0).length / history.length;
  const lastPositiveIndex = history.map((value, index) => value > 0 ? index : -1)
    .filter((index) => index >= 0).at(-1);
  const features = {
    [`product_id=${productId}`]: 1,
    sales_rate_configured: mean,
    positive_fraction_configured: positiveFraction,
    days_since_sale_capped: lastPositiveIndex === undefined
      ? history.length
      : history.length - lastPositiveIndex - 1,
    history_days_available: history.length,
  };

  const positions = history.map((_, index) => index);
  const positionMean = positions.reduce((sum, value) => sum + value, 0) / positions.length;
  const valueMean = mean;
  const denominator = positions.reduce(
    (sum, position) => sum + (position - positionMean) ** 2,
    0
  );
  features.slope_configured = denominator > 0
    ? history.reduce(
      (sum, value, index) => sum + (positions[index] - positionMean) * (value - valueMean),
      0
    ) / denominator
    : 0;

  for (let weekday = 0; weekday < 7; weekday += 1) {
    const occurrences = Array.from({ length: horizon }, (_, index) => {
      const day = new Date(`${dates[originIndex]}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() + index + 1);
      return day.getUTCDay() === weekday ? 1 : 0;
    }).reduce((sum, value) => sum + value, 0);
    features[`target_weekday_${weekday}_fraction`] = occurrences / horizon;
  }
  return features;
}

function targetUnits(values, originIndex, horizon) {
  const target = values.slice(originIndex + 1, originIndex + horizon + 1);
  if (target.length !== horizon || target.some((value) => value === null)) return null;
  return target.reduce((sum, value) => sum + Number(value), 0);
}

module.exports = {
  fitRidge,
  predictRidge,
  ridgeFeatures,
  targetUnits,
};
