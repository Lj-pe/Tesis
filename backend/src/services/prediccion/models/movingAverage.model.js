const { weightedMean, weightsForAges } = require('./weightedStatistics');

function movingAverage(values, originIndex, windowDays, strategy) {
  const observed = [];
  const firstIndex = strategy === 'rolling'
    ? Math.max(0, originIndex - windowDays + 1)
    : 0;
  for (let index = firstIndex; index <= originIndex; index += 1) {
    const value = values[index];
    if (value !== null) observed.push({ index, value });
  }
  if (strategy === 'rolling') {
    if (!observed.length) return 0;
    return observed.reduce((sum, row) => sum + row.value, 0) / observed.length;
  }
  const weights = weightsForAges(
    observed.map(({ index }) => originIndex - index),
    windowDays
  );
  return weightedMean(observed.map(({ value }) => value), weights);
}

module.exports = { movingAverage };
