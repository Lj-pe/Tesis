function addStockStatus(product) {
  const estado_stock = BigInt(product.unidades_disponibles) <= BigInt(product.stock_minimo)
    ? 'Stock bajo'
    : 'Normal';
  return { ...product, estado_stock };
}

module.exports = { addStockStatus };
