const express = require('express');
const compraController = require('../controllers/compra.controller');

const router = express.Router();

router.get('/', compraController.getAllCompras);
router.get('/:id', compraController.getCompraById);
router.post('/transaccional', compraController.createCompraTransaccional);
router.post('/:id/recepciones', compraController.crearRecepcion);

module.exports = router;
