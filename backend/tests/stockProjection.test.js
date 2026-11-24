const { calculateStockProjection } = require('../src/utils/stockProjection');

describe('proyección de stock y reposición sugerida', () => {
  test.each([
    [10, 5, 6, 4, true, 2],
    [10, 5, 3, 7, false, 0],
    [5, 5, 0, 5, true, 1],
    [4, 5, 0, 4, true, 2],
    [10, 5, 10, 0, true, 6],
  ])(
    'calcula stock proyectado y reposición para stock %i, mínimo %i y demanda %i',
    (stock, minimum, demand, projected, risk, replenishment) => {
      expect(calculateStockProjection(stock, minimum, demand)).toEqual({
        available: true,
        stock_actual: stock,
        stock_minimo: minimum,
        stock_projected: projected,
        risk,
        suggested_replenishment: replenishment,
      });
    }
  );

  test('redondea hacia arriba la reposición cuando la demanda es decimal', () => {
    expect(calculateStockProjection(10, 5, 5.2)).toEqual({
      available: true,
      stock_actual: 10,
      stock_minimo: 5,
      stock_projected: 4.8,
      risk: true,
      suggested_replenishment: 2,
    });
  });

  test.each([
    [null, 5, 2, /stock actual/i],
    [10, null, 2, /stock_minimo/i],
    [10, 1.5, 2, /stock_minimo/i],
    [10, 5, null, /demanda prevista/i],
    [10, 5, -1, /demanda prevista/i],
    [-1, 5, 2, /stock actual/i],
  ])('informa el dato faltante o no válido', (stock, minimum, demand, reason) => {
    const result = calculateStockProjection(stock, minimum, demand);
    expect(result.available).toBe(false);
    expect(result.reason).toMatch(reason);
  });
});
