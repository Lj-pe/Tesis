function weightsForAges(ages, halfLife) {
  return ages.map((age) => 2 ** (-age / halfLife));
}

function weightedMean(values, weights) {
  const denominator = weights.reduce((sum, weight) => sum + weight, 0);
  if (!values.length || denominator <= 0) return 0;
  return values.reduce((sum, value, index) => sum + value * weights[index], 0) / denominator;
}

module.exports = {
  weightedMean,
  weightsForAges,
};
