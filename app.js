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
const cors = require('cors');

const app = express();

// CORS middleware to allow requests from frontend
const corsOptions = {
  origin: 'http://localhost:5173', // Update this to match your frontend's URL
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

app.use(cors(corsOptions));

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

// Import modular routers
const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const outletRoutes = require('./routes/outletRoutes');
const reviewRoutes = require('./routes/reviewRoutes');

// Use routers
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/outlets', outletRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/analytics', reviewRoutes); // Analytics are shared with review routes for now

// Google Specific Sync (Legacy or specialized)
app.post('/api/google/sync-business-data', async (req, res) => {
  try {
    const { outletId, forceRefresh } = req.body;
    if (!outletId) {
      return res.status(400).json({ error: 'Missing outletId' });
    }

    const outletRepo = require('./repositories/outletRepo');
    const googleOAuth = require('./services/googleOAuthService');

    // 1. Check cache first unless forceRefresh is true
    if (!forceRefresh) {
      const cached = await outletRepo.getCachedGoogleBusinessData(outletId);
      const outlet = await outletRepo.getOutletById(outletId);

      const lastCached = outlet?.googleBusinessDataCachedAt?.toDate();
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

      if (cached && cached.locations?.length > 0 && lastCached > oneDayAgo) {
        logger.info('[GoogleSync] Returning cached business data', { outletId });
        return res.status(200).json({
          message: 'Business data retrieved from cache',
          accountId: cached.googleAccountId,
          locations: cached.locations,
          cachedAt: lastCached,
        });
      }
    }

    // 2. Fetch from Google if cache is stale or missing
    const outlet = await outletRepo.getOutletById(outletId);
    if (!outlet) {
      return res.status(404).json({ error: 'Outlet not found' });
    }

    if (!outlet.googleRefreshToken) {
      return res.status(400).json({ error: 'Google account not connected for this outlet' });
    }

    const oauth2Client = googleOAuth.createOAuthClient(outlet);
    const { accountId, locations } = await googleOAuth.fetchAccountsAndLocations(oauth2Client);

    // 3. Update cache
    await outletRepo.cacheGoogleBusinessData(outletId, {
      googleAccountId: accountId,
      locations,
    });

    await outletRepo.logActivity('SYNC_BUSINESS_DATA', {
      outletId,
      accountId,
      locationCount: locations.length,
      status: 'success',
    });

    res.status(200).json({
      message: 'Business data synced successfully',
      accountId,
      locations,
    });
  } catch (err) {
    logger.error('[GoogleSync] Failed to sync business data', { error: err.message });

    const outletRepo = require('./repositories/outletRepo');
    await outletRepo.logActivity('SYNC_BUSINESS_DATA_FAILED', {
      outletId: req.body.outletId,
      error: err.message,
      status: 'error',
    });

    res.status(500).json({ error: 'Failed to sync business data' });
  }
});

// ─── Test Route ───────────────────────────────────────────────────────────────

/**
 * GET /api/test-route
 * Endpoint to test the full review processing pipeline with static data.
 * Usage: /api/test-route?rating=2 (for WhatsApp) or /api/test-route?rating=5 (for AI reply)
 */
app.get('/api/test-route', async (req, res) => {
  try {
    const outletRepo = require('./repositories/outletRepo');
    const reviewRepo = require('./repositories/reviewRepo');
    const reviewService = require('./services/reviewService');
    const logger = require('./utils/logger');

    // 1. Fetch first active outlet from Firestore
    const outlets = await outletRepo.getActiveOutlets();
    if (!outlets || outlets.length === 0) {
      return res.status(404).json({ error: 'No active outlets found in database to test with.' });
    }
    const outlet = outlets[0];

    // Dynamic selection: backend uses the threshold stored in the outlet document
    const threshold = parseInt(outlet.escalationThreshold) || 3;
    const rating = req.query.rating ? parseInt(req.query.rating) : 3;
    const isPositive = rating > threshold;

    const sampleReview = {
      reviewId: 'test-' + Date.now(),
      customerName: 'Test User',
      rating: rating,
      text: isPositive 
        ? 'Amazing experience! The ambiance and food were top-notch. Highly recommended!' 
        : 'Disappointing service today. We had to wait 40 minutes for our drinks.',
      rawName: `accounts/test/locations/test/reviews/test-${Date.now()}`,
    };

    logger.info('[TestRoute] Starting test run', {
      outletId: outlet.id,
      rating: sampleReview.rating,
      threshold,
      isPositive
    });

    // 3. Save to Firestore as 'pending' to get a valid docId for updates
    const docId = await reviewRepo.saveReview({
      reviewId: sampleReview.reviewId,
      outletId: outlet.id,
      customerName: sampleReview.customerName,
      rating: sampleReview.rating,
      text: sampleReview.text,
      rawName: sampleReview.rawName,
    });

    // 4. Trigger the processing pipeline
    // This will generate AI reply, post to Google or send WhatsApp alert based on rating
    await reviewService.processReviewWithSafety(outlet, {
      ...sampleReview,
      reviewText: sampleReview.text,
      docId
    });

    res.status(200).json({
      message: 'Test route processing completed.',
      details: {
        outletName: outlet.name,
        outletId: outlet.id,
        reviewDocId: docId,
        rating: sampleReview.rating,
        action: isPositive ? 'AI Response / Google Reply' : 'WhatsApp Escalation'
      },
      note: 'Check the server logs or Firestore activityLogs/reviews for execution details.'
    });

  } catch (err) {
    logger.error('[TestRoute] Execution failed', { error: err.message });
    res.status(500).json({
      error: 'Test route failed',
      message: err.message
    });
  }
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
