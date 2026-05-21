/**
 * routes/adminRoutes.js
 */

'use strict';

const express = require('express');
const router = express.Router();
const outletRepo = require('../repositories/outletRepo');
const logger = require('../utils/logger');

/**
 * GET /api/admin/outlets
 * List all outlets (active & inactive) for admin
 */
router.get('/outlets', async (req, res) => {
  try {
    const outlets = await outletRepo.getAllOutlets();
    res.status(200).json({ outlets });
  } catch (err) {
    logger.error('[AdminRoute] Failed to fetch outlets', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch outlets.' });
  }
});

/**
 * POST /api/admin/outlets
 * Create a new outlet
 */
router.post('/outlets', async (req, res) => {
  try {
    const id = await outletRepo.createOutlet(req.body);
    res.status(201).json({ id, message: 'Outlet created successfully' });
  } catch (err) {
    logger.error('[AdminRoute] Failed to create outlet', { error: err.message });
    res.status(500).json({ error: 'Failed to create outlet' });
  }
});

/**
 * PATCH /api/admin/outlets/:id/status
 * Toggle outlet active status
 */
router.patch('/outlets/:id/status', async (req, res) => {
  try {
    const { isActive } = req.body;
    await outletRepo.toggleOutletStatus(req.params.id, isActive);
    res.status(200).json({ message: `Outlet ${isActive ? 'activated' : 'deactivated'}` });
  } catch (err) {
    logger.error('[AdminRoute] Failed to toggle outlet status', { error: err.message });
    res.status(500).json({ error: 'Failed to update status' });
  }
});

/**
 * DELETE /api/admin/outlets/:id
 * Deactivate an outlet
 */
router.delete('/outlets/:id', async (req, res) => {
  try {
    await outletRepo.deactivateOutlet(req.params.id);
    res.status(200).json({ message: 'Outlet deactivated' });
  } catch (err) {
    logger.error('[AdminRoute] Failed to deactivate outlet', { error: err.message });
    res.status(500).json({ error: 'Failed to deactivate outlet' });
  }
});

/**
 * GET /api/admin/logs
 * Fetch system activity logs
 */
router.get('/logs', async (req, res) => {
  try {
    const db = require('../config/firebase').getDb();
    const snap = await db.collection('activityLogs').orderBy('timestamp', 'desc').limit(100).get();
    const logs = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    res.status(200).json(logs);
  } catch (err) {
    logger.error('[AdminRoute] Failed to fetch logs', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch system logs' });
  }
});

/**
 * POST /api/admin/trigger-cron
 */
router.post('/trigger-cron', async (req, res) => {
  try {
    const { triggerNow } = require('../jobs/reviewCron');
    triggerNow().catch((err) =>
      logger.error('[AdminRoute] Manual trigger failed', { error: err.message })
    );
    res.status(202).json({ message: 'Cron job triggered.' });
  } catch (err) {
    logger.error('[AdminRoute] Failed to trigger cron', { error: err.message });
    res.status(500).json({ error: 'Failed to trigger cron job.' });
  }
});

module.exports = router;
