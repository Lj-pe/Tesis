const { weightedMean, weightsForAges } = require('./weightedStatistics');

function weightedCrostonRate(history, alpha, halfLife) {
  const events = history
    .map((value, index) => ({ index, value }))
    .filter(({ value }) => value > 0);
  if (events.length < 2) {
    return weightedMean(
      history,
      weightsForAges(history.map((_, index) => history.length - index - 1), halfLife)
    );
  }
  const latest = history.length - 1;
  const size = weightedMean(
    events.map(({ value }) => value),
    weightsForAges(events.map(({ index }) => latest - index), halfLife)
  );
  const intervals = events.slice(1).map(
    (event, index) => event.index - events[index].index
  );
  const intervalWeights = weightsForAges(
    events.slice(1).map(({ index }) => latest - index),
    halfLife
  );
  const interval = weightedMean(intervals, intervalWeights);
  return interval > 0 ? Math.max(0, (1 - alpha / 2) * size / interval) : 0;
}

function adidaForecast(values, originIndex, horizon, alpha, halfLifeDays) {
  if (values.slice(0, originIndex + 1).some((value) => value === null)) {
    return null;
  }
  const history = values.slice(0, originIndex + 1).map(Number);
  const weekly = [];
  for (let end = history.length; end - 7 >= 0; end -= 7) {
    weekly.push(history.slice(end - 7, end).reduce((sum, value) => sum + value, 0));
  }
  weekly.reverse();
  if (!weekly.length) return 0;
  const dailyRate = weightedCrostonRate(
    weekly,
    alpha,
    Math.max(halfLifeDays / 7, 1)
  ) / 7;
  return Math.max(0, dailyRate * horizon);
}

module.exports = { adidaForecast };