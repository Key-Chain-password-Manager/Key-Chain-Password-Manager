const express = require('express');
const healthRoutes = require('./health.routes');
const authRoutes = require('./auth.routes');
const credentialRoutes = require('./credential.routes');
const noteRoutes = require('./note.routes');
const passwordRoutes = require('./password.routes');
const settingsRoutes = require('./settings.routes');
const extensionRoutes = require('./extension.routes');

const router = express.Router();

router.use(healthRoutes);
router.use(authRoutes);
router.use(credentialRoutes);
router.use(noteRoutes);
router.use(passwordRoutes);
router.use(settingsRoutes);
router.use(extensionRoutes);

module.exports = router;
