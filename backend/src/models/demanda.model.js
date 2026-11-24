const pool = require('../config/database');

function createDemandaModel(database = pool) {
  async function withReadSnapshot(read) {
    const connection = await database.getConnection();
    let transactionStarted = false;

    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.query(
        'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY'
      );
      transactionStarted = true;
      const result = await read(connection);
      await connection.commit();
      transactionStarted = false;
      return result;
    } catch (error) {
      if (transactionStarted) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          console.error('No se pudo cerrar la lectura de predicción:', rollbackError);
        }
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function getPredictionCatalog() {
    return withReadSnapshot(async (connection) => {
      const [categories] = await connection.query(
        `SELECT id AS id_categoria, nombre,
              CASE WHEN activa = 1 THEN 'activo' ELSE 'inactivo' END AS estado
       FROM categorias
       WHERE activa = 1
       ORDER BY nombre ASC`
      );
      const [products] = await connection.query(
        `SELECT p.id AS id_producto, p.categoria_id, p.codigo AS codigo_sku,
              p.nombre, p.marca, p.presentacion,
              CASE WHEN p.activo = 1 THEN 'activo' ELSE 'inactivo' END AS estado
       FROM productos p
       INNER JOIN categorias c ON c.id = p.categoria_id
       WHERE p.activo = 1 AND c.activa = 1
       ORDER BY p.nombre ASC`
      );

      return { categories, products };
    });
  }

  async function getForecastDataset(lastDate, productId = null) {
    return withReadSnapshot(async (connection) => {
      const selectedProductOnly = productId !== null;
      const productFilter = selectedProductOnly ? ' WHERE p.id = ?' : '';
      const salesProductFilter = selectedProductOnly ? ' AND dv.producto_id = ?' : '';
      const movementProductFilter = selectedProductOnly ? ' AND producto_id = ?' : '';
      const [products] = await connection.query(
        `SELECT p.id AS id_producto, p.categoria_id, p.codigo AS codigo_sku,
              p.nombre, p.marca, p.presentacion, p.activo,
              e.unidades_disponibles AS stock_actual, p.stock_minimo
       FROM productos p
       LEFT JOIN vista_existencias e ON e.producto_id = p.id
       ${productFilter}
       ORDER BY p.id`,
        selectedProductOnly ? [productId] : []
      );
      const salesParameters = ['2025-10-01', lastDate];
      const movementParameters = ['2025-10-01', lastDate];
      if (selectedProductOnly) {
        salesParameters.push(productId);
        movementParameters.push(productId);
      }
      const [sales] = await connection.query(
        `SELECT dv.producto_id AS product_id,
              DATE_FORMAT(v.fecha_comercial, '%Y-%m-%d') AS commercial_date,
              SUM(dv.cantidad) AS units
       FROM ventas v
       INNER JOIN detalle_ventas dv ON dv.venta_id = v.id
       WHERE v.estado = 'realizada'
         AND v.fecha_comercial >= ?
         AND v.fecha_comercial < DATE_ADD(?, INTERVAL 1 DAY)
         ${salesProductFilter}
       GROUP BY dv.producto_id, DATE(v.fecha_comercial)
       ORDER BY dv.producto_id, DATE(v.fecha_comercial)`,
        salesParameters
      );
      const [movements] = await connection.query(
        `SELECT id AS movement_id, producto_id AS product_id, tipo,
              variacion_unidades AS delta_units,
              DATE_FORMAT(fecha_comercial, '%Y-%m-%d') AS commercial_date,
              DATE_FORMAT(ocurrido_en, '%Y-%m-%d %H:%i:%s') AS occurred_at
       FROM movimientos_inventario
       WHERE fecha_comercial >= ?
         AND fecha_comercial < DATE_ADD(?, INTERVAL 1 DAY)
         ${movementProductFilter}
       ORDER BY producto_id, fecha_comercial, ocurrido_en, id`,
        movementParameters
      );
      return { products, sales, movements };
    });
  }

  return {
    getForecastDataset,
    getPredictionCatalog,
  };
}

module.exports = {
  ...createDemandaModel(),
  createDemandaModel,
};
