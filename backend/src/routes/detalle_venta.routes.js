const express = require('express');
const detalleVentaController = require('../controllers/detalle_venta.controller');

const router = express.Router();

router.get('/api/detalle-ventas', detalleVentaController.getAllDetalleVentas);
router.get('/api/detalle-ventas/:id', detalleVentaController.getDetalleVentaById);

module.exports = router;
