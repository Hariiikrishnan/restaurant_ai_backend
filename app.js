/**
 * app.js
 *
 * Express application setup:
 *  - Security middleware
 *  - Rate limiting
 *  - API routes (health, admin triggers)
 *  - Global error handler
 */

'use strict';

require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const env = require('./config/env');
const logger = require('./utils/logger');

const app = express();

// ─── Security Middleware ──────────────────────────────────────────────────────

// Set security headers (CSP, HSTS, X-Frame-Options, etc.)
app.use(helmet());

// Parse JSON bodies (max 10kb to prevent large payload attacks)
app.use(express.json({ limit: '10kb' }));

// Trust proxy for correct IP in rate limiter when behind load balancer
app.set('trust proxy', 1);

// ─── Rate Limiting ────────────────────────────────────────────────────────────

const limiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests — please try again later.' },
  handler: (req, res, next, options) => {
    logger.warn('[RateLimit] Limit exceeded', { ip: req.ip, path: req.path });
    res.status(429).json(options.message);
  },
});

app.use('/api/', limiter);

// ─── Routes ───────────────────────────────────────────────────────────────────

/**
 * GET /health
 * Health check for load balancers and uptime monitors.
 */
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
  });
});

/**
 * POST /api/admin/trigger-cron
 * Manually trigger one cron run — protected, internal use only.
 *
 * In production, add authentication middleware before this route.
 */
app.post('/api/admin/trigger-cron', async (req, res) => {
  try {
    const { triggerNow } = require('./jobs/reviewCron');
    // Fire and forget — respond immediately, run in background
    triggerNow().catch((err) =>
      logger.error('[AdminRoute] Manual trigger failed', { error: err.message })
    );
    res.status(202).json({ message: 'Cron job triggered. Check logs for progress.' });
  } catch (err) {
    logger.error('[AdminRoute] Failed to trigger cron', { error: err.message });
    res.status(500).json({ error: 'Failed to trigger cron job.' });
  }
});

/**
 * GET /api/admin/outlets
 * List all active outlets — protected, internal use only.
 */
app.get('/api/admin/outlets', async (req, res) => {
  try {
    const outletRepo = require('./repositories/outletRepo');
    const outlets = await outletRepo.getActiveOutlets();
    res.status(200).json({ count: outlets.length, outlets });
  } catch (err) {
    logger.error('[AdminRoute] Failed to fetch outlets', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch outlets.' });
  }
});

app.get('/test-review', async (req, res) => {
  const outletRepo = require('./repositories/outletRepo');
  const { processSingleReview } = require('./services/reviewService');

  const outlets = await outletRepo.getActiveOutlets();

  if (outlets.length === 0) {
    return res.json({ error: "No outlets found" });
  }

  const outlet = outlets[0];

  await processSingleReview(outlet, "test123", {
    rating: 4,
    reviewText: "Amazing food",
    customerName: "Test User",
    reviewId: "test123",
    rawName: "locations/test/reviews/test123"
  });

  res.json({ message: "Test executed" });
});

// ─── 404 Handler ─────────────────────────────────────────────────────────────

app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────

// Must have exactly 4 parameters for Express to treat it as error middleware
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  logger.error('[GlobalErrorHandler] Unhandled error', {
    error: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
  });

  const statusCode = err.statusCode || err.status || 500;
  const message = env.NODE_ENV === 'production'
    ? 'An internal error occurred.'
    : err.message;

  res.status(statusCode).json({ error: message });
});

module.exports = app;
