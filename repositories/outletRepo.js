/**
 * repositories/outletRepo.js
 *
 * All Firestore operations for the /outlets collection.
 * Services never access Firestore directly — always through repos.
 */

'use strict';

const { getDb, admin } = require('../config/firebase');
const logger = require('../utils/logger');

const COLLECTION = 'outlets';

/**
 * Fetch all active outlets that should be processed.
 * @returns {Promise<Array<{ id: string, ...data }>>}
 */
async function getActiveOutlets() {
  const db = getDb();
  const snap = await db
    .collection(COLLECTION)
    .where('isActive', '==', true)
    .get();

  return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

/**
 * Fetch a single outlet by ID.
 * @param {string} outletId
 * @returns {Promise<{ id: string, ...data }|null>}
 */
async function getOutletById(outletId) {
  const db = getDb();
  const doc = await db.collection(COLLECTION).doc(outletId).get();
  if (!doc.exists) return null;
  return { id: doc.id, ...doc.data() };
}

/**
 * Update the Google OAuth refresh token for an outlet (rotated by Google).
 * @param {string} outletId
 * @param {string} refreshToken
 */
async function updateRefreshToken(outletId, refreshToken) {
  const db = getDb();
  await db.collection(COLLECTION).doc(outletId).update({
    googleRefreshToken: refreshToken,
    tokenUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/**
 * Create a new outlet document.
 * @param {Object} data
 * @returns {Promise<string>} - document ID
 */
async function createOutlet(data) {
  const db = getDb();
  const ref = await db.collection(COLLECTION).add({
    ...data,
    isActive: true,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  logger.info('[OutletRepo] Created outlet', { id: ref.id, name: data.name });
  return ref.id;
}

/**
 * Deactivate an outlet (soft delete).
 * @param {string} outletId
 */
async function deactivateOutlet(outletId) {
  const db = getDb();
  await db.collection(COLLECTION).doc(outletId).update({
    isActive: false,
    deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

module.exports = {
  getActiveOutlets,
  getOutletById,
  updateRefreshToken,
  createOutlet,
  deactivateOutlet,
};
