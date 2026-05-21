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
  await processReviewWithSafety(outlet, { ...review, docId });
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
    rawReviews = await googleService.fetchReviews(outlet);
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

  // 3. Process sequentially with randomized delays to respect Google API quotas
  let processed = 0;

  for (const item of toProcess) {
    try {
      await processReviewWithSafety(outlet, { ...item.review, docId: item.docId });
      processed++;
      
      // Delay after every review to stay well within quotas
      await randomDelay(3000, 12000); 
    } catch (err) {
      logger.error('[ReviewService] Sequential processing error', { 
        outletId: outlet.id, 
        reviewId: item.review.reviewId,
        error: err.message 
      });
    }
  }

  return { fetched: rawReviews.length, new: toProcess.length, processed };
}

// Utility function to introduce a randomized delay
function randomDelay(min = 3000, max = 12000) {
  const delay = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((resolve) => setTimeout(resolve, delay));
}

/**
 * Sequentially process reviews with throttling.
 * @param {Array} reviews - List of reviews to process.
 * @param {Function} processReview - Function to process a single review.
 */
async function processReviewsSequentially(reviews, processReview) {
  for (const review of reviews) {
    await processReview(review);
    await randomDelay(); // Add randomized delay between processing
  }
}

/**
 * Process reviews based on rating with human-safe automation.
 * @param {Object} outlet - Outlet document.
 * @param {Object} review - Review data.
 */
async function processReviewWithSafety(outlet, review) {
  const { rating, reviewText, customerName, reviewId, rawName, docId } = review;

  // Use settings from outlet document or defaults
  const autoReplyEnabled = outlet.autoReply !== false; // Default to true if not set
  const escalationThreshold = parseInt(outlet.escalationThreshold) || 3;
  const replyTone = outlet.replyTone || 'professional';
  const maxLength = parseInt(outlet.maxLength) || 200;
  const includeEmoji = outlet.includeEmoji || false;

  try {
    const isPositive = rating > escalationThreshold;
    const type = isPositive ? 'positive' : 'negative';
    const isEscalation = rating <= escalationThreshold;

    let aiResponse = null;

    // Step 1: Generate AI reply ONLY for positive reviews
    if (isPositive) {
      aiResponse = await openaiService.generateReply({
        outletName: outlet.name,
        customerName,
        rating,
        reviewText,
        type,
        tone: replyTone,
        maxLength,
        includeEmoji
      });
    }

    if (isPositive && autoReplyEnabled) {
      // Step 2a: Post reply to Google if positive AND auto-reply is on
      await googleService.postReply(outlet, rawName, aiResponse);

      // Step 3a: Update Firestore
      await reviewRepo.markAsResponded(docId, aiResponse);

      await reviewRepo.writeLog({
        eventType: 'REVIEW_RESPONDED',
        status: 'success',
        payload: { outletId: outlet.id, reviewId, rating, aiResponseLength: aiResponse.length },
      });

      logger.info('[ReviewService] Positive review handled', { outletId: outlet.id, reviewId, rating });
    } else if (isEscalation) {
      // Step 2b: Send WhatsApp alert for reviews at or below threshold
      await whatsappService.sendNegativeReviewAlert({
        toNumber: outlet.whatsappNumber,
        outletName: outlet.name,
        rating,
        reviewText,
        customerName,
        aiSuggestedResponse: aiResponse || undefined,
      });

      // Step 3b: Update Firestore as 'escalated'
      await reviewRepo.markAsEscalated(docId, aiResponse);

      await reviewRepo.writeLog({
        eventType: 'REVIEW_ESCALATED',
        status: 'success',
        payload: { outletId: outlet.id, reviewId, rating },
      });

      logger.info('[ReviewService] Review escalated', { outletId: outlet.id, reviewId, rating });
    } else {
      // If positive but auto-reply is OFF, just save the AI suggestion but don't post
      await reviewRepo.markAsEscalated(docId, aiResponse); // Mark as escalated/pending manual
      
      await reviewRepo.writeLog({
        eventType: 'REVIEW_MANUAL_PENDING',
        status: 'success',
        payload: { outletId: outlet.id, reviewId, rating, reason: 'Auto-reply disabled' },
      });

      logger.info('[ReviewService] Positive review saved for manual review (Auto-reply OFF)', { outletId: outlet.id, reviewId, rating });
    }
  } catch (err) {
    logger.error('[ReviewService] Failed to process review safely', {
      outletId: outlet.id,
      reviewId,
      error: err.message,
    });
    await reviewRepo.markAsFailed(docId, err.message);
  }
}

module.exports = {
  processOutletReviews,
  processSingleReview,
  processReviewsSequentially,
  randomDelay,
  processReviewWithSafety,
};
