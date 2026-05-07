/**
 * services/googleService.js
 *
 * Handles all interactions with the Google Business Profile API:
 *  - OAuth2 token management (auto-refresh)
 *  - Fetching reviews (with pagination)
 *  - Posting replies to reviews
 */

'use strict';

const { google } = require('googleapis');
const env = require('../config/env');
const logger = require('../utils/logger');
const { withRetry } = require('../utils/retry');
const outletRepo = require('../repositories/outletRepo');

// ─── OAuth2 Client Factory ────────────────────────────────────────────────────

/**
 * Create an OAuth2 client pre-loaded with an outlet's refresh token.
 * The client auto-refreshes the access token when it expires.
 *
 * @param {Object} outlet - Outlet document from Firestore
 * @returns {google.auth.OAuth2}
 */
function createOAuthClient(outlet) {
  const oauth2Client = new google.auth.OAuth2(
    env.google.clientId,
    env.google.clientSecret,
    env.google.redirectUri
  );

  oauth2Client.setCredentials({
    refresh_token: outlet.googleRefreshToken,
  });

  // Persist rotated tokens back to Firestore
  oauth2Client.on('tokens', async (tokens) => {
    if (tokens.refresh_token) {
      logger.info('[GoogleService] Refresh token rotated — updating Firestore', {
        outletId: outlet.id,
      });
      await outletRepo.updateRefreshToken(outlet.id, tokens.refresh_token);
    }
  });

  return oauth2Client;
}

// ─── Fetch Reviews ────────────────────────────────────────────────────────────

/**
 * Fetch all reviews for a given outlet, handling pagination.
 * Returns raw review objects from the API.
 *
 * Google Business Profile API:
 * GET https://mybusiness.googleapis.com/v4/accounts/{account}/locations/{location}/reviews
 *
 * @param {Object} outlet
 * @returns {Promise<Array>} - Array of raw review objects
 */
async function fetchReviews(outlet) {
  const auth = createOAuthClient(outlet);

  // Use the mybusinessreviews API v1 (newer endpoint)
  const mybusiness = google.mybusinessreviews({
    version: 'v1',
    auth,
  });

  const allReviews = [];
  let nextPageToken = undefined;
  const locationName = `locations/${outlet.googleLocationId}`;

  do {
    const response = await withRetry(
      async () => {
        const res = await mybusiness.locations.reviews.list({
          parent: locationName,
          pageSize: 50,
          pageToken: nextPageToken,
          // Order by newest first so we can stop early once we hit known reviews
          orderBy: 'updateTime desc',
        });
        return res.data;
      },
      { retries: 3, label: `GoogleService.fetchReviews(${outlet.id})` }
    );

    const reviews = response.reviews || [];
    allReviews.push(...reviews);
    nextPageToken = response.nextPageToken;

    logger.debug('[GoogleService] Fetched review page', {
      outletId: outlet.id,
      count: reviews.length,
      hasMore: !!nextPageToken,
    });

    // Safety: stop after 10 pages (~500 reviews) per run to avoid runaway loops
    if (allReviews.length >= 500) {
      logger.warn('[GoogleService] Hit max review fetch limit (500)', { outletId: outlet.id });
      break;
    }
  } while (nextPageToken);

  logger.info('[GoogleService] Fetched reviews for outlet', {
    outletId: outlet.id,
    total: allReviews.length,
  });

  return allReviews;
}

// ─── Post Reply ───────────────────────────────────────────────────────────────

/**
 * Post an AI-generated reply to a specific review on Google.
 *
 * @param {Object} outlet
 * @param {string} reviewResourceName - Google's review resource name (e.g. locations/123/reviews/abc)
 * @param {string} replyText
 * @returns {Promise<void>}
 */
async function postReply(outlet, reviewResourceName, replyText) {
  const auth = createOAuthClient(outlet);

  const mybusiness = google.mybusinessreviews({
    version: 'v1',
    auth,
  });

  await withRetry(
    async () => {
      await mybusiness.locations.reviews.updateReply({
        name: reviewResourceName,
        requestBody: {
          comment: replyText,
        },
      });
    },
    { retries: 3, label: `GoogleService.postReply(${reviewResourceName})` }
  );

  logger.info('[GoogleService] Reply posted successfully', {
    outletId: outlet.id,
    reviewName: reviewResourceName,
  });
}

module.exports = {
  fetchReviews,
  postReply,
};
