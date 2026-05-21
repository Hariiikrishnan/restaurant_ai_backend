/**
 * repositories/reviewRepo.js
 *
 * All Firestore operations for /reviews and /logs collections.
 */

'use strict';

const { getDb, admin } = require('../config/firebase');
const logger = require('../utils/logger');

const REVIEWS = 'reviews';
const ACTIVITY_LOGS = 'activityLogs';

// ─── Review Status Constants ──────────────────────────────────────────────────
const STATUS = {
  PENDING: 'pending',
  RESPONDED: 'responded',
  ESCALATED: 'escalated',
  FAILED: 'failed',
};

/**
 * Check whether a review already exists by its reviewId.
 * Used for deduplication before processing.
 *
 * @param {string} reviewId
 * @returns {Promise<boolean>}
 */
async function reviewExists(reviewId) {
  const db = getDb();
  const snap = await db
    .collection(REVIEWS)
    .where('reviewId', '==', reviewId)
    .limit(1)
    .get();
  return !snap.empty;
}

/**
 * Save a new review with status = 'pending'.
 *
 * @param {Object} reviewData
 * @returns {Promise<string>} - Firestore document ID
 */
async function saveReview(reviewData) {
  const db = getDb();
  const ref = await db.collection(REVIEWS).add({
    ...reviewData,
    status: STATUS.PENDING,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    processedAt: null,
    aiResponse: null,
  });
  return ref.id;
}

/**
 * Mark a review as 'responded' after a successful AI reply was posted.
 *
 * @param {string} docId      - Firestore document ID
 * @param {string} aiResponse - The AI-generated reply text
 */
async function markAsResponded(docId, aiResponse) {
  const db = getDb();
  await db.collection(REVIEWS).doc(docId).update({
    status: STATUS.RESPONDED,
    aiResponse,
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/**
 * Mark a review as 'escalated' after a WhatsApp alert was sent.
 *
 * @param {string} docId
 * @param {string} aiResponse - AI-suggested reply (for manager reference)
 */
async function markAsEscalated(docId, aiResponse) {
  const db = getDb();
  await db.collection(REVIEWS).doc(docId).update({
    status: STATUS.ESCALATED,
    aiResponse,
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/**
 * Mark a review as 'failed' when all retries are exhausted.
 *
 * @param {string} docId
 * @param {string} errorMessage
 */
async function markAsFailed(docId, errorMessage) {
  const db = getDb();
  await db.collection(REVIEWS).doc(docId).update({
    status: STATUS.FAILED,
    errorMessage,
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/**
 * Fetch all pending reviews for a given outlet.
 * Used to resume after a crash — reprocess anything stuck in 'pending'.
 *
 * @param {string} outletId
 * @returns {Promise<Array>}
 */
async function getPendingReviews(outletId) {
  const db = getDb();
  const snap = await db
    .collection(REVIEWS)
    .where('outletId', '==', outletId)
    .where('status', '==', STATUS.PENDING)
    .get();
  return snap.docs.map((doc) => ({ docId: doc.id, ...doc.data() }));
}

// ─── Logging ─────────────────────────────────────────────────────────────────

/**
 * Write a structured log entry to /logs.
 * Called for every significant event (success, failure, retry, etc.)
 *
 * @param {Object} entry
 * @param {string} entry.eventType    - e.g. 'REVIEW_FETCHED', 'AI_REPLY_FAILED'
 * @param {string} entry.status       - 'success' | 'error' | 'warning'
 * @param {Object} [entry.payload]    - Contextual data (outletId, reviewId, etc.)
 * @param {string} [entry.errorMessage]
 * @param {string} [entry.stackTrace]
 */
async function writeLog(entry) {
  const db = getDb();
  try {
    await db.collection(ACTIVITY_LOGS).add({
      eventType: entry.eventType,
      status: entry.status,
      payload: entry.payload || {},
      errorMessage: entry.errorMessage || null,
      stackTrace: entry.stackTrace || null,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (err) {
    // Don't crash if logging itself fails — log to console as last resort
    logger.error('[ReviewRepo] Failed to write log entry', { error: err.message });
  }
}

module.exports = {
  STATUS,
  reviewExists,
  saveReview,
  markAsResponded,
  markAsEscalated,
  markAsFailed,
  getPendingReviews,
  writeLog,
};
