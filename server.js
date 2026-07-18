// index.js
const express = require('express');
const admin = require('firebase-admin');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(express.json());

// =========================================================================
// 1. FIREBASE INITIALIZATION
// =========================================================================
try {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const privateKeyId = process.env.FIREBASE_PRIVATE_KEY_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const databaseURL = process.env.FIREBASE_DATABASE_URL;
  
  const privateKey = process.env.FIREBASE_PRIVATE_KEY 
    ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n') 
    : undefined;

  if (projectId && privateKey && clientEmail) {
    admin.initializeApp({
      credential: admin.credential.cert({ projectId, privateKeyId, clientEmail, privateKey }),
      databaseURL: databaseURL
    });
    console.log('Firebase Admin SDK initialized.');
  } else {
    const serviceAccount = require('./firebase-service-account.json');
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: databaseURL || "https://magic-tortoise-default-rtdb.firebaseio.com"
    });
    console.log('Firebase Admin SDK initialized via fallback file.');
  }
} catch (error) {
  console.error('Firebase initialization error:', error.message);
}

const db = admin.database();

// Helper to sanitize Kenyan phone numbers to standard 2547XXXXXXXX/2541XXXXXXXX format
function formatKenyanPhoneNumber(phone) {
  let cleaned = phone.replace(/\s+/g, '').replace(/[+\-]/g, '');
  if (cleaned.startsWith('0')) {
    cleaned = '254' + cleaned.substring(1);
  } else if (cleaned.startsWith('7') || cleaned.startsWith('1')) {
    cleaned = '254' + cleaned;
  }
  return cleaned;
}

// =========================================================================
// 2. AD REWARD TRACKING ENDPOINT
// =========================================================================
app.post('/api/v1/trigger-ad-reward', async (req, res) => {
  const { uid, adCycleToken } = req.body;
  if (!uid || !adCycleToken) {
    return res.status(400).json({ success: false, message: 'Missing parameters.' });
  }
  try {
    const userRef = db.ref(`users/${uid}`);
    await userRef.transaction((currentData) => {
      if (!currentData) return { balance: 0.10, adCycle: 1 };
      const existingBalance = currentData.balance || 0;
      const existingCycle = currentData.adCycle || 0;
      return {
        ...currentData,
        balance: parseFloat((existingBalance + 0.10).toFixed(2)), 
        adCycle: existingCycle + 1
      };
    });
    const updatedSnapshot = await userRef.once('value');
    const updatedData = updatedSnapshot.val();
    return res.status(200).json({
      success: true,
      data: { rollingBalance: updatedData.balance, currentAdCycle: updatedData.adCycle }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// =========================================================================
// 3. M-PESA STK PUSH (DARAJA API) UTILITIES & ROUTE
// =========================================================================
async function getMpesaToken() {
  const env = process.env.MPESA_ENV || 'sandbox';
  const url = env === 'live' 
    ? 'https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials'
    : 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials';
  
  const auth = Buffer.from(`${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`).toString('base64');
  const response = await axios.get(url, { headers: { Authorization: `Basic ${auth}` } });
  return response.data.access_token;
}

app.post('/api/v1/mpesa/stkpush', async (req, res) => {
  const { phoneNumber, amount, uid } = req.body;
  if (!phoneNumber || !amount || !uid) {
    return res.status(400).json({ success: false, message: 'Missing phoneNumber, amount, or uid' });
  }

  const formattedPhone = formatKenyanPhoneNumber(phoneNumber);

  try {
    const token = await getMpesaToken();
    const env = process.env.MPESA_ENV || 'sandbox';
    const url = env === 'live'
      ? 'https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest'
      : 'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest';

    const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
    const password = Buffer.from(`${process.env.MPESA_BUSINESS_SHORTCODE}${process.env.MPESA_PASSKEY}${timestamp}`).toString('base64');

    // NOTE: Change 'CustomerPayBillOnline' to 'CustomerBuyGoodsOnline' if using a Till number instead of a PayBill
    const requestBody = {
      BusinessShortCode: process.env.MPESA_BUSINESS_SHORTCODE,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(amount),
      PartyA: formattedPhone,
      PartyB: process.env.MPESA_BUSINESS_SHORTCODE,
      PhoneNumber: formattedPhone,
      CallBackURL: `${process.env.MPESA_CALLBACK_URL || 'https://magic-tortoise-backend.onrender.com/api/v1/mpesa-callback'}?uid=${uid}`,
      AccountReference: 'MagicTortoise',
      TransactionDesc: 'Wallet Top Up'
    };

    const response = await axios.post(url, requestBody, {
      headers: { Authorization: `Bearer ${token}` }
    });

    return res.status(200).json({ success: true, data: response.data });
  } catch (error) {
    console.error('M-Pesa STK Error:', error.response?.data || error.message);
    return res.status(500).json({ success: false, error: error.response?.data || error.message });
  }
});

// M-Pesa Callback Endpoint
app.post('/api/v1/mpesa-callback', async (req, res) => {
  const { uid } = req.query;
  const callbackData = req.body?.Body?.stkCallback;
  
  if (callbackData && callbackData.ResultCode === 0) {
    const amountItem = callbackData.CallbackMetadata?.Item?.find(item => item.Name === 'Amount');
    const amountPaid = amountItem ? amountItem.Value : 0;
    
    const balanceRef = db.ref(`users/${uid}/balance`);
    await balanceRef.transaction((currentBalance) => (currentBalance || 0) + amountPaid);
    console.log(`Successfully credited ${amountPaid} to user: ${uid}`);
  }
  return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// =========================================================================
// 4. PESAPAL V3 INTEGRATION ROUTES
// =========================================================================
async function getPesapalToken() {
  const env = process.env.PESAPAL_ENV || 'sandbox';
  const url = env === 'live'
    ? 'https://api.pesapal.com/api/Auth/RequestToken'
    : 'https://cybqa.pesapal.com/pesapalv3/api/Auth/RequestToken'; // FIX: Corrected sandbox endpoint URL

  const response = await axios.post(url, {
    consumer_key: process.env.PESAPAL_CONSUMER_KEY,
    consumer_secret: process.env.PESAPAL_CONSUMER_SECRET
  }, {
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }
  });
  return response.data.token;
}

app.post('/api/v1/pesapal/submit-order', async (req, res) => {
  const { amount, email, phoneNumber, uid } = req.body;
  if (!amount || !email || !uid) {
    return res.status(400).json({ success: false, message: 'Missing parameters.' });
  }

  const formattedPhone = phoneNumber ? formatKenyanPhoneNumber(phoneNumber) : "";

  try {
    const token = await getPesapalToken();
    const env = process.env.PESAPAL_ENV || 'sandbox';
    const url = env === 'live'
      ? 'https://api.pesapal.com/api/Transactions/SubmitOrderRequest'
      : 'https://cybqa.pesapal.com/pesapalv3/api/Transactions/SubmitOrderRequest'; // FIX: Corrected sandbox endpoint URL

    const merchantReference = `MT-${uid}-${Date.now()}`;
    const baseServerUrl = process.env.SERVER_BASE_URL || "https://magic-tortoise-backend.onrender.com";

    const orderPayload = {
      id: merchantReference,
      amount: parseFloat(amount),
      description: "Magic Tortoise Wallet Funding",
      callback_url: `${baseServerUrl}/api/v1/pesapal-callback`,
      notification_id: process.env.PESAPAL_IPN_ID || "", 
      billing_address: {
        email_address: email,
        phone_number: formattedPhone
      }
    };

    console.log("Submitting order payload to PesaPal:", orderPayload);

    const response = await axios.post(url, orderPayload, {
      headers: { 
        Authorization: `Bearer ${token}`, 
        Accept: 'application/json', 
        'Content-Type': 'application/json' 
      }
    });

    const redirectUrl = response.data?.redirect_url || response.data?.message;

    if (redirectUrl) {
      return res.status(200).json({ 
        success: true, 
        redirect_url: redirectUrl, 
        orderTrackingId: response.data?.order_tracking_id || merchantReference 
      });
    } else {
      console.error("PesaPal responded successfully but missing checkout URL properties:", response.data);
      return res.status(502).json({ success: false, message: "Invalid payload mapping contract from gateway." });
    }

  } catch (error) {
    console.error('PesaPal Error Processing Request:', error.response?.data || error.message);
    return res.status(500).json({ success: false, error: error.response?.data || error.message });
  }
});

// PesaPal Callback Route placeholder
app.get('/api/v1/pesapal-callback', async (req, res) => {
  const { OrderTrackingId, OrderMerchantReference } = req.query;
  console.log(`PesaPal completed user checkout redirect tracking reference signal: ${OrderTrackingId}`);
  res.status(200).send("<h3>Payment Received! You can close this window and return to Magic Tortoise App.</h3>");
});

// Root check endpoint
app.get('/', (req, res) => {
  res.status(200).send('Magic Tortoise Gateway running fine.');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server executing safely on port ${PORT}`);
});
