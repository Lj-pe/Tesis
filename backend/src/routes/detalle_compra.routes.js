const express = require('express');
const detalleCompraController = require('../controllers/detalle_compra.controller');

const router = express.Router();

router.get('/api/detalle-compras', detalleCompraController.getAllDetalleCompras);
router.get('/api/detalle-compras/:id', detalleCompraController.getDetalleCompraById);

module.exports = router;
