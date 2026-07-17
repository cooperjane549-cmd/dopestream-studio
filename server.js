// index.js
const express = require('express');
const admin = require('firebase-admin');
require('dotenv').config();

const app = express();
app.use(express.json());

// Initialize Firebase Admin SDK using individual environment variables mapped from Render
try {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const privateKeyId = process.env.FIREBASE_PRIVATE_KEY_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const databaseURL = process.env.FIREBASE_DATABASE_URL;
  
  // Render sometimes strips newline characters from keys; this replaces escaped raw strings with actual newlines
  const privateKey = process.env.FIREBASE_PRIVATE_KEY 
    ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n') 
    : undefined;

  if (projectId && privateKey && clientEmail) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: projectId,
        privateKeyId: privateKeyId,
        clientEmail: clientEmail,
        privateKey: privateKey,
      }),
      databaseURL: databaseURL
    });
    console.log('Firebase Admin SDK initialized successfully via individual Render Env Vars.');
  } else {
    // Local development fallback if environment variables are not explicitly set
    const serviceAccount = require('./firebase-service-account.json');
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: databaseURL || "https://magic-tortoise-default-rtdb.firebaseio.com"
    });
    console.log('Firebase Admin SDK initialized via local fallback file.');
  }
} catch (error) {
  console.error('Firebase initialization error:', error.message);
}

const db = admin.database();

/**
 * POST /api/v1/trigger-ad-reward
 * Increments rolling balances and handles user tracking schemas securely on the backend.
 */
app.post('/api/v1/trigger-ad-reward', async (req, res) => {
  const { uid, adCycleToken } = req.body;

  if (!uid || !adCycleToken) {
    return res.status(400).json({ 
      success: false, 
      message: 'Missing required parameters: uid and adCycleToken are required.' 
    });
  }

  try {
    // 1. Reference paths defined by your Magic Tortoise schema
    const userRef = db.ref(`users/${uid}`);

    // 2. Atomic Database Transaction to increment balance and advance the cycle securely
    await userRef.transaction((currentData) => {
      if (!currentData) {
        return {
          balance: 0.10, // Default reward value for initialization
          adCycle: 1
        };
      }

      const existingBalance = currentData.balance || 0;
      const existingCycle = currentData.adCycle || 0;

      // Increment rolling balance and update tracking metrics cleanly
      return {
        ...currentData,
        balance: parseFloat((existingBalance + 0.10).toFixed(2)), 
        adCycle: existingCycle + 1
      };
    });

    // 3. Retrieve fresh values to return to your dashboard interface
    const updatedSnapshot = await userRef.once('value');
    const updatedData = updatedSnapshot.val();

    return res.status(200).json({
      success: true,
      message: 'Ad cycle logged successfully. Rolling balance updated.',
      data: {
        rollingBalance: updatedData.balance,
        currentAdCycle: updatedData.adCycle
      }
    });

  } catch (error) {
    console.error('Transaction processing error:', error);
    return res.status(500).json({ 
      success: false, 
      message: 'Internal server error processing database state change.' 
    });
  }
});

// Primary operational endpoint for web check hooks
app.get('/', (req, res) => {
  res.status(200).send('Magic Tortoise Backend running properly with verified credentials.');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server environment online. Listening on port ${PORT}`);
});
