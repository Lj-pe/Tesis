const express = require('express');
const movimientoInventarioController = require('../controllers/movimiento_inventario.controller');

const router = express.Router();

router.get('/api/movimientos-inventario', movimientoInventarioController.getAllMovimientosInventario);
router.get('/api/movimientos-inventario/:id', movimientoInventarioController.getMovimientoInventarioById);
router.post('/api/movimientos-inventario/ajustes', movimientoInventarioController.crearAjuste);

module.exports = router;
