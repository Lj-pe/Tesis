jest.mock('../src/config/database', () => ({ query: jest.fn() }));
jest.mock('../src/models/venta.model', () => ({ getAllVentas: jest.fn() }));
jest.mock('../src/models/compra.model', () => ({ getAllCompras: jest.fn() }));
jest.mock('../src/models/producto.model', () => ({ getAllProductos: jest.fn() }));
jest.mock('../src/models/inventario.model', () => ({ getAllExistencias: jest.fn() }));
jest.mock('../src/models/movimiento_inventario.model', () => ({
  getAllMovimientosInventario: jest.fn(),
}));
jest.mock('../src/models/detalle_compra.model', () => ({ getAllDetalleCompras: jest.fn() }));
jest.mock('../src/models/detalle_venta.model', () => ({ getAllDetalleVentas: jest.fn() }));
jest.mock('../src/models/categoria.model', () => ({ getAllCategorias: jest.fn() }));
jest.mock('../src/models/proveedor.model', () => ({ getAllProveedores: jest.fn() }));

const pool = require('../src/config/database');
const ventaModel = require('../src/models/venta.model');
const compraModel = require('../src/models/compra.model');
const productoModel = require('../src/models/producto.model');
const inventarioModel = require('../src/models/inventario.model');
const movimientoInventarioModel = require('../src/models/movimiento_inventario.model');
const detalleCompraModel = require('../src/models/detalle_compra.model');
const detalleVentaModel = require('../src/models/detalle_venta.model');
const categoriaModel = require('../src/models/categoria.model');
const proveedorModel = require('../src/models/proveedor.model');
const reportesController = require('../src/controllers/reportes.controller');

function createResponse() {
  const res = {
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  return res;
}

function mockReportSources(existencias) {
  ventaModel.getAllVentas.mockResolvedValue([]);
  compraModel.getAllCompras.mockResolvedValue([]);
  productoModel.getAllProductos.mockResolvedValue([]);
  inventarioModel.getAllExistencias.mockResolvedValue(existencias);
  movimientoInventarioModel.getAllMovimientosInventario.mockResolvedValue([]);
  detalleCompraModel.getAllDetalleCompras.mockResolvedValue([]);
  detalleVentaModel.getAllDetalleVentas.mockResolvedValue([]);
  categoriaModel.getAllCategorias.mockResolvedValue([]);
  proveedorModel.getAllProveedores.mockResolvedValue([]);
  pool.query.mockResolvedValue([[], []]);
}

describe('stock mínimo en el endpoint de reportes', () => {
  beforeEach(() => jest.clearAllMocks());

  test('incluye el stock mínimo y estado que devuelve la consulta de existencias', async () => {
    const existencias = [{
      producto_id: 7,
      unidades_disponibles: 3,
      stock_minimo: 3,
      estado_stock: 'Stock bajo',
    }];
    mockReportSources(existencias);
    const res = createResponse();

    await reportesController.getDatosReportes({}, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].existencias).toEqual(existencias);
  });

  test('distingue un inventario vacío de una falla de consulta', async () => {
    mockReportSources([]);
    const emptyResponse = createResponse();
    await reportesController.getDatosReportes({}, emptyResponse);
    expect(emptyResponse.status).toHaveBeenCalledWith(200);
    expect(emptyResponse.json.mock.calls[0][0].existencias).toEqual([]);

    pool.query.mockRejectedValueOnce(new Error('database unavailable'));
    const errorResponse = createResponse();
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    await reportesController.getDatosReportes({}, errorResponse);

    expect(errorResponse.status).toHaveBeenCalledWith(500);
    expect(errorResponse.json.mock.calls[0][0].message).toBe('Error al obtener datos de reportes');
    consoleError.mockRestore();
  });
});
