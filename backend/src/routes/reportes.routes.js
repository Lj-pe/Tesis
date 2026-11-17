const express = require('express');
const reportesController = require('../controllers/reportes.controller');
const authMiddleware = require('../middleware/authMiddleware');

const router = express.Router();

router.get(
  '/api/reportes/datos',
  authMiddleware,
  reportesController.getDatosReportes
);

module.exports = router;
