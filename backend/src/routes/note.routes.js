const express = require('express');
const noteController = require('../controllers/note.controller');
const { requireVault } = require('../middleware/require-vault');

const router = express.Router();

// Notes use the unlocked vault key just like credentials.
router.get('/notes', requireVault, noteController.list);
router.get('/notes/:id', requireVault, noteController.getById);
router.post('/notes', requireVault, noteController.create);
router.put('/notes/:id', requireVault, noteController.update);
router.delete('/notes/:id', requireVault, noteController.remove);

module.exports = router;
