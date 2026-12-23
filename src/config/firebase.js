/**
 * @file Firebase Admin SDK Configuration
 * @description Initializes Firebase Admin SDK for authentication and push notifications
 */

const admin = require('firebase-admin');
const config = require('./index');

let isInitialized = false;

/**
 * Initialize Firebase Admin SDK
 * Safe to call multiple times; returns admin instance or null if credentials missing.
 */
const initializeFirebase = () => {
  if (isInitialized) {
    return admin;
  }

  try {
    if (config.firebase.projectId && config.firebase.clientEmail && config.firebase.privateKey) {
      if (!admin.apps.length) {
        admin.initializeApp({
          credential: admin.credential.cert({
            projectId: config.firebase.projectId,
            clientEmail: config.firebase.clientEmail,
            privateKey: config.firebase.privateKey
          })
        });
      }
      isInitialized = true;
      console.log('[Firebase] Admin SDK initialized successfully.');
    } else {
      console.warn('[Firebase] Credentials missing. Firebase Admin SDK will not be initialized in this session.');
    }
  } catch (error) {
    console.error(`[Firebase] Initialization failed: ${error.message}`);
  }

  return admin;
};

// Auto-initialize on module load
initializeFirebase();

module.exports = {
  admin,
  initializeFirebase,
  get auth() {
    return isInitialized ? admin.auth() : null;
  },
  get messaging() {
    return isInitialized ? admin.messaging() : null;
  },
  isInitialized: () => isInitialized
};
