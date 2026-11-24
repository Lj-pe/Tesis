jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  execute: jest.fn(),
}));

const pool = require('../src/config/database');
const productoModel = require('../src/models/producto.model');
const inventarioModel = require('../src/models/inventario.model');
const movimientoInventarioModel = require('../src/models/movimiento_inventario.model');
const productoController = require('../src/controllers/producto.controller');
const dashboardController = require('../src/controllers/dashboard.controller');
const { addStockStatus } = require('../src/utils/stock');

function createResponse() {
  const res = {
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  return res;
}

describe('stock mínimo de productos', () => {
  beforeEach(() => jest.clearAllMocks());

  test('las consultas de productos exponen mínimo y estado con el stock de la vista', async () => {
    const row = {
      id: 7,
      stock_minimo: 3,
      unidades_disponibles: 3,
      estado_stock: 'Stock bajo',
    };
    pool.query.mockResolvedValueOnce([[row]]);

    await expect(productoModel.getAllProductos()).resolves.toEqual([row]);

    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain('LEFT JOIN vista_existencias');
    expect(sql).toContain('p.stock_minimo');
    expect(sql).not.toContain('stock_seguridad');
  });

  test.each([
    [5, 3, 'Normal'],
    [3, 3, 'Stock bajo'],
    [2, 3, 'Stock bajo'],
  ])('calcula el estado: stock %i, mínimo %i', (stock, minimum, expected) => {
    expect(addStockStatus({
      unidades_disponibles: stock,
      stock_minimo: minimum,
    }).estado_stock).toBe(expected);
  });

  test('la edición persiste stock_minimo mediante el modelo existente', async () => {
    pool.query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    await expect(productoModel.updateProducto(7, { stock_minimo: 0 })).resolves.toBe(true);

    expect(pool.query.mock.calls[0][0]).toContain('stock_minimo = ?');
    expect(pool.query.mock.calls[0][1]).toEqual([0, 7]);
  });

  test('la creación permite establecer un mínimo no negativo', async () => {
    const createSpy = jest.spyOn(productoModel, 'createProducto').mockResolvedValue({
      id: 7,
      stock_minimo: 2,
    });
    const res = createResponse();

    await productoController.createProducto(
      {
        body: {
          codigo: 'TEST-7',
          categoria_id: 1,
          nombre: 'Producto de prueba',
          presentacion: 'Unidad',
          precio_venta: '1.00',
          stock_minimo: 2,
        },
      },
      res
    );

    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ stock_minimo: 2 }));
    expect(res.status).toHaveBeenCalledWith(201);
    createSpy.mockRestore();
  });

  test('la creación informa si el mínimo no es válido', async () => {
    const createSpy = jest.spyOn(productoModel, 'createProducto');
    const res = createResponse();

    await productoController.createProducto(
      {
        body: {
          codigo: 'TEST-7',
          categoria_id: 1,
          nombre: 'Producto de prueba',
          presentacion: 'Unidad',
          precio_venta: '1.00',
          stock_minimo: -1,
        },
      },
      res
    );

    expect(createSpy).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'stock_minimo debe ser un entero entre 0 y 2147483647',
    });
    createSpy.mockRestore();
  });

  test.each([-1, 1.5, 2147483648, '3'])(
    'rechaza stock_minimo inválido (%s) antes de actualizar',
    async (stock_minimo) => {
      const updateSpy = jest.spyOn(productoModel, 'updateProducto');
      const res = createResponse();

      await productoController.updateProducto(
        { params: { id: '7' }, body: { stock_minimo } },
        res
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'stock_minimo debe ser un entero entre 0 y 2147483647',
      });
      expect(updateSpy).not.toHaveBeenCalled();
      updateSpy.mockRestore();
    }
  );

  test('acepta cero y devuelve el valor recargado en una edición', async () => {
    const updateSpy = jest.spyOn(productoModel, 'updateProducto').mockResolvedValue(true);
    const getSpy = jest.spyOn(productoModel, 'getProductoById').mockResolvedValue({
      id: 7,
      stock_minimo: 0,
    });
    const res = createResponse();

    await productoController.updateProducto(
      { params: { id: '7' }, body: { stock_minimo: 0 } },
      res
    );

    expect(updateSpy).toHaveBeenCalledWith('7', { stock_minimo: 0 });
    expect(getSpy).toHaveBeenCalledWith('7');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ id: 7, stock_minimo: 0 });
    updateSpy.mockRestore();
    getSpy.mockRestore();
  });

  test.each([
    ['recepcion', 4],
    ['venta', -2],
  ])('el movimiento %s modifica movimientos, no el mínimo del producto', async (tipo, units) => {
    const connection = { query: jest.fn().mockResolvedValue([{ insertId: 1 }]) };

    await movimientoInventarioModel.createMovimiento(connection, {
      clave_operacion: 'test-key',
      producto_id: 7,
      tipo,
      variacion_unidades: units,
      ocurrido_en: new Date('2026-11-20T12:00:00Z'),
      fecha_comercial: '2026-11-20',
      usuario_id: 1,
    });

    expect(connection.query).toHaveBeenCalledTimes(1);
    expect(connection.query.mock.calls[0][0]).toContain('INSERT INTO movimientos_inventario');
    expect(connection.query.mock.calls[0][0]).not.toMatch(/UPDATE\s+productos/i);
    expect(connection.query.mock.calls[0][0]).not.toContain('stock_minimo');
  });
});

describe('existencias con stock mínimo', () => {
  beforeEach(() => jest.clearAllMocks());

  test('usa vista_existencias y calcula stock bajo incluyendo igualdad', async () => {
    const row = {
      producto_id: 7,
      unidades_disponibles: 3,
      stock_minimo: 3,
      estado_stock: 'Stock bajo',
    };
    pool.query.mockResolvedValueOnce([[row]]);

    await expect(inventarioModel.getAllExistencias()).resolves.toEqual([row]);

    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain('LEFT JOIN vista_existencias');
    expect(sql).toContain('COALESCE(e.unidades_disponibles, 0) AS unidades_disponibles');
    expect(sql).toContain('p.stock_minimo');
  });
});

describe('productos con stock bajo en el dashboard', () => {
  beforeEach(() => jest.clearAllMocks());

  test('devuelve los productos activos con stock igual o menor al mínimo', async () => {
    const lowStockProducts = [{
      producto_id: 7,
      nombre: 'Producto de prueba',
      unidades_disponibles: 3,
      stock_minimo: 3,
      estado_stock: 'Stock bajo',
    }];
    pool.query
      .mockResolvedValueOnce([[{
        productos_activos: 1,
        unidades_en_stock: 3,
        ventas_realizadas: 0,
        compras_por_recibir: 0,
      }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([lowStockProducts]);
    pool.execute.mockResolvedValueOnce([[]]);
    const res = createResponse();

    await dashboardController.getDashboard(
      { query: { desde: '2026-11-01', hasta: '2026-11-07' } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].lowStockProducts).toEqual(lowStockProducts);
    const lowStockQuery = pool.query.mock.calls[2][0];
    expect(lowStockQuery).toContain('LEFT JOIN vista_existencias');
    expect(lowStockQuery).toContain('p.activo = 1');
    expect(lowStockQuery).toContain('COALESCE(e.unidades_disponibles, 0) <= p.stock_minimo');
  });

  test('devuelve error HTTP en vez de una lista vacía si falla la lectura', async () => {
    pool.query
      .mockResolvedValueOnce([[{
        productos_activos: 1,
        unidades_en_stock: 3,
        ventas_realizadas: 0,
        compras_por_recibir: 0,
      }]])
      .mockResolvedValueOnce([[]])
      .mockRejectedValueOnce(new Error('database unavailable'));
    pool.execute.mockResolvedValueOnce([[]]);
    const res = createResponse();
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    await dashboardController.getDashboard(
      { query: { desde: '2026-11-01', hasta: '2026-11-07' } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      message: 'No se pudieron cargar los datos del dashboard.',
    });
    consoleError.mockRestore();
  });
});
