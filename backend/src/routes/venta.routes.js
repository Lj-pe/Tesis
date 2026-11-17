const express = require('express');
const ventaController = require('../controllers/venta.controller');

const router = express.Router();

router.get('/api/ventas', ventaController.getAllVentas);
router.get('/api/ventas/:id', ventaController.getVentaById);
router.post('/api/ventas/transaccional', ventaController.createVentaTransaccional);
router.post('/api/ventas/:id/anulacion', ventaController.anularVenta);

module.exports = router;
