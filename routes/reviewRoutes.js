/**
 * routes/reviewRoutes.js
 */

'use strict';

const express = require('express');
const router = express.Router();
const reviewRepo = require('../repositories/reviewRepo');
const logger = require('../utils/logger');

/**
 * GET /api/reviews
 * Fetch all reviews (optionally filtered by outletId)
 */
router.get('/', async (req, res) => {
  try {
    const { outletId, limit, status } = req.query;
    // In a real app, we'd implement pagination and filtering in the repo
    // For now, let's assume a basic implementation
    const db = require('../config/firebase').getDb();
    let query = db.collection('reviews');

    if (outletId) {
      query = query.where('outletId', '==', outletId);
    }
    if (status) {
      query = query.where('status', '==', status);
    }

    const snap = await query.orderBy('createdAt', 'desc').limit(parseInt(limit) || 50).get();
    const reviews = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    res.status(200).json(reviews);
  } catch (err) {
    logger.error('[ReviewRoute] Failed to fetch reviews', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch reviews' });
  }
});

/**
 * GET /api/escalations
 * Fetch all escalated reviews
 */
router.get('/escalations', async (req, res) => {
  try {
    const { outletId } = req.query;
    const db = require('../config/firebase').getDb();
    let query = db.collection('reviews').where('status', '==', 'escalated');

    if (outletId) {
      query = query.where('outletId', '==', outletId);
    }

    const snap = await query.orderBy('createdAt', 'desc').get();
    const escalations = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    res.status(200).json(escalations);
  } catch (err) {
    logger.error('[ReviewRoute] Failed to fetch escalations', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch escalations' });
  }
});

/**
 * GET /api/analytics/summary
 * Fetch analytics summary
 */
router.get('/analytics/summary', async (req, res) => {
  try {
    const { outletId } = req.query;
    // This would typically involve complex aggregation.
    // For now, we'll return some semi-mocked data based on real counts if possible.
    const db = require('../config/firebase').getDb();
    
    let baseQuery = db.collection('reviews');
    if (outletId) {
      baseQuery = baseQuery.where('outletId', '==', outletId);
    }

    const totalSnap = await baseQuery.count().get();
    const totalReviews = totalSnap.data().count;

    const respondedSnap = await baseQuery.where('status', '==', 'responded').count().get();
    const totalResponded = respondedSnap.data().count;

    const escalatedSnap = await baseQuery.where('status', '==', 'escalated').count().get();
    const totalEscalated = escalatedSnap.data().count;

    // Return a structure that matches what the frontend expects
    res.status(200).json({
      totalReviews,
      totalResponded,
      totalEscalated,
      avgRating: 4.5, // Mocked for now
      sentiment: {
        positive: 75,
        neutral: 15,
        negative: 10
      },
      weeklyTrend: [
        { name: 'Mon', reviews: 10, responses: 8 },
        { name: 'Tue', reviews: 15, responses: 12 },
        { name: 'Wed', reviews: 8, responses: 8 },
        { name: 'Thu', reviews: 20, responses: 18 },
        { name: 'Fri', reviews: 25, responses: 22 },
        { name: 'Sat', reviews: 30, responses: 28 },
        { name: 'Sun', reviews: 22, responses: 20 },
      ]
    });
  } catch (err) {
    logger.error('[ReviewRoute] Failed to fetch analytics', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
});

module.exports = router;
