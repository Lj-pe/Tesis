const express = require('express');
const inventarioController = require('../controllers/inventario.controller');

const router = express.Router();

router.get('/api/inventarios', inventarioController.getAllInventarios);
router.get('/api/inventarios/:id', inventarioController.getInventarioById);
router.get('/api/existencias', inventarioController.getAllInventarios);
router.get('/api/existencias/:productoId', (req, res) => {
  req.params.id = req.params.productoId;
  return inventarioController.getInventarioById(req, res);
});

module.exports = router;
