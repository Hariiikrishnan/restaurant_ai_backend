/**
 * services/reviewService.js
 *
 * Core orchestrator for the review automation pipeline.
 *
 * For each outlet:
 *   1. Fetch reviews from Google
 *   2. Deduplicate
 *   3. Save new reviews as 'pending'
 *   4. Process in parallel batches:
 *      - Rating ≥ 4: generate AI reply → post to Google → mark 'responded'
 *      - Rating ≤ 3: generate AI suggestion → send WhatsApp → mark 'escalated'
 *   5. Log all outcomes to Firestore /logs
 */

'use strict';

const googleService = require('./googleService');
const openaiService = require('./openaiService');
const whatsappService = require('./whatsappService');
const reviewRepo = require('../repositories/reviewRepo');
const env = require('../config/env');
const logger = require('../utils/logger');
const { validateReview } = require('../utils/validator');

// ─── Process a Single Review ──────────────────────────────────────────────────

/**
 * Process one review end-to-end: generate AI reply, post or escalate, update status.
 *
 * @param {Object} outlet    - Outlet document
 * @param {string} docId     - Firestore document ID for this review
 * @param {Object} review    - Validated + sanitized review data
 */
async function processSingleReview(outlet, docId, review) {
  const { rating, reviewText, customerName, reviewId, rawName } = review;
  // const { rating, reviewText, customerName, reviewId, rawName } = review;

  const isPositive = rating >= 4;
  const type = isPositive ? 'positive' : 'negative';
  const needsAiSuggestion = rating === 3;

  try {
    // Step 1: Generate AI reply (positive reply or optional negative suggestion)
    const aiResponse = isPositive || needsAiSuggestion
      ? await openaiService.generateReply({
          outletName: outlet.name,
          rating,
          reviewText,
          type,
        })
      : null;

    if (isPositive) {
      // Step 2a: Post reply to Google
      await googleService.postReply(outlet, rawName, aiResponse);

      // Step 3a: Update Firestore
      await reviewRepo.markAsResponded(docId, aiResponse);

      await reviewRepo.writeLog({
        eventType: 'REVIEW_RESPONDED',
        status: 'success',
        payload: { outletId: outlet.id, reviewId, rating, aiResponseLength: aiResponse.length },
      });

      logger.info('[ReviewService] Positive review handled', {
        outletId: outlet.id,
        reviewId,
        rating,
      });
    } else {
      // Step 2b: Send WhatsApp alert to manager
      await whatsappService.sendNegativeReviewAlert({
        toNumber: outlet.whatsappNumber,
        outletName: outlet.name,
        rating,
        reviewText,
        customerName,
        aiSuggestedResponse: aiResponse || undefined,
      });

      // Step 3b: Update Firestore
      await reviewRepo.markAsEscalated(docId, aiResponse);

      await reviewRepo.writeLog({
        eventType: 'REVIEW_ESCALATED',
        status: 'success',
        payload: { outletId: outlet.id, reviewId, rating },
      });

      logger.info('[ReviewService] Negative review escalated', {
        outletId: outlet.id,
        reviewId,
        rating,
      });
    }
  } catch (err) {
    // All retries exhausted — mark as failed and log
    logger.error('[ReviewService] Failed to process review', {
      outletId: outlet.id,
      reviewId,
      error: err.message,
    });

    await reviewRepo.markAsFailed(docId, err.message);

    await reviewRepo.writeLog({
      eventType: 'REVIEW_PROCESSING_FAILED',
      status: 'error',
      payload: { outletId: outlet.id, reviewId, rating },
      errorMessage: err.message,
      stackTrace: err.stack,
    });
  }
}

// ─── Process All Reviews for One Outlet ──────────────────────────────────────

/**
 * Fetch, deduplicate, save, and process all new reviews for one outlet.
 *
 * @param {Object} outlet
 * @returns {Promise<{ fetched: number, new: number, processed: number }>}
 */
async function processOutletReviews(outlet) {
  logger.info('[ReviewService] Processing outlet', { outletId: outlet.id, name: outlet.name });

  // 1. Fetch raw reviews from Google
  let rawReviews;
  try {
    // rawReviews = await googleService.fetchReviews(outlet);
    rawReviews = [
            {
              reviewId: "test123",
              starRating: "FIVE",
              comment: "Amazing food",
              reviewer: { displayName: "Test User" },
              name: "locations/test/reviews/test123"
            }
          ];
  } catch (err) {
    logger.error('[ReviewService] Failed to fetch reviews from Google', {
      outletId: outlet.id,
      error: err.message,
    });
    await reviewRepo.writeLog({
      eventType: 'GOOGLE_FETCH_FAILED',
      status: 'error',
      payload: { outletId: outlet.id },
      errorMessage: err.message,
      stackTrace: err.stack,
    });
    return { fetched: 0, new: 0, processed: 0 };
  }

  // 2. Validate, deduplicate, and save new reviews
  const toProcess = []; // { docId, review }

  for (const rawReview of rawReviews) {
    const { valid, errors, review } = validateReview(rawReview);

    if (!valid) {
      logger.warn('[ReviewService] Skipping invalid review', { outletId: outlet.id, errors });
      continue;
    }

    // Deduplicate by reviewId
    const exists = await reviewRepo.reviewExists(review.reviewId);
    if (exists) {
      logger.debug('[ReviewService] Skipping duplicate review', { reviewId: review.reviewId });
      continue;
    }

    // Save as 'pending'
    const docId = await reviewRepo.saveReview({
      reviewId: review.reviewId,
      outletId: outlet.id,
      customerName: review.customerName,
      rating: review.rating,
      text: review.text,
      rawName: review.rawName,
    });

    toProcess.push({ docId, review: { ...review, reviewText: review.text } });
  }

  logger.info('[ReviewService] New reviews to process', {
    outletId: outlet.id,
    fetched: rawReviews.length,
    new: toProcess.length,
  });

  if (toProcess.length === 0) {
    return { fetched: rawReviews.length, new: 0, processed: 0 };
  }

  // 3. Process in parallel batches to avoid overwhelming APIs
  const batchSize = env.cron.batchSize;
  let processed = 0;

  for (let i = 0; i < toProcess.length; i += batchSize) {
    const batch = toProcess.slice(i, i + batchSize);

    await Promise.all(
      batch.map(({ docId, review }) => processSingleReview(outlet, docId, review))
    );

    processed += batch.length;
    logger.debug('[ReviewService] Batch complete', {
      outletId: outlet.id,
      batchIndex: Math.floor(i / batchSize) + 1,
      processed,
      total: toProcess.length,
    });
  }

  return { fetched: rawReviews.length, new: toProcess.length, processed };
}

module.exports = { processOutletReviews , processSingleReview   };
