const pool = require('../config/database');
const { isDate } = require('../utils/validation');
const { addStockStatus } = require('../utils/stock');

async function getDashboard(req, res) {
  const { desde, hasta } = req.query;
  if (!isDate(desde) || !isDate(hasta) ||
      Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`) !== 6 * 86400000) {
    return res.status(400).json({ message: 'El período debe incluir exactamente siete fechas válidas.' });
  }

  try {
    const [[statsRows], [salesByDay], [movements], [lowStockProducts]] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*) FROM productos WHERE activo = 1) AS productos_activos,
           (SELECT COALESCE(SUM(unidades_disponibles), 0) FROM vista_existencias) AS unidades_en_stock,
           (SELECT COUNT(*) FROM ventas WHERE estado = 'realizada') AS ventas_realizadas,
           (SELECT COUNT(DISTINCT compra_id)
            FROM vista_entregas_pendientes
            WHERE unidades_por_llegar > 0) AS compras_por_recibir`
      ),
      pool.execute(
        `SELECT fecha_comercial, SUM(importe_total) AS ingresos
         FROM vista_totales_ventas
         WHERE estado = 'realizada' AND fecha_comercial BETWEEN ? AND ?
         GROUP BY fecha_comercial
         ORDER BY fecha_comercial`,
        [desde, hasta]
      ),
      pool.query(
        `SELECT m.id, m.tipo, m.variacion_unidades, m.ocurrido_en,
                p.nombre AS nombre_producto
         FROM movimientos_inventario m
         JOIN productos p ON p.id = m.producto_id
         ORDER BY m.ocurrido_en DESC, m.id DESC
         LIMIT 10`
      ),
      pool.query(
        `SELECT p.id AS producto_id, p.nombre,
                COALESCE(e.unidades_disponibles, 0) AS unidades_disponibles,
                p.stock_minimo
         FROM productos p
         LEFT JOIN vista_existencias e ON e.producto_id = p.id
         WHERE p.activo = 1
           AND COALESCE(e.unidades_disponibles, 0) <= p.stock_minimo
         ORDER BY p.nombre`
      ),
    ]);

    return res.status(200).json({
      stats: statsRows[0],
      salesByDay,
      movements,
      lowStockProducts: lowStockProducts.map(addStockStatus),
    });
  } catch (error) {
    console.error('Error al obtener datos del dashboard:', error);
    return res.status(500).json({ message: 'No se pudieron cargar los datos del dashboard.' });
  }
}

module.exports = { getDashboard };
