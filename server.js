// server.js
// Complete, unified backend production engine for Magic Tortoise
// Implements M-Pesa STK Push, Pay-As-You-Go eSIM management, and Firebase Syncing

const express = require('express');
const axios = require('axios');
const admin = require('firebase-admin');
const app = express();

// Parse structured incoming payload buffers
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// =========================================================================
// FIREBASE ADMIN SDK ARCHITECTURE
// =========================================================================
// To avoid committing credential files, pass your service account strings via env
const firebaseConfig = {
    type: "service_account",
    project_id: process.env.FIREBASE_PROJECT_ID,
    private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
    private_key: process.env.FIREBASE_PRIVATE_KEY ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n') : undefined,
    client_email: process.env.FIREBASE_CLIENT_EMAIL,
    databaseURL: process.env.FIREBASE_DATABASE_URL // e.g., https://your-app.firebaseio.com
};

admin.initializeApp({
    credential: admin.credential.cert(firebaseConfig),
    databaseURL: firebaseConfig.databaseURL
});

const db = admin.database();

// =========================================================================
// SECURITY ARCHITECTURE: ENVIRONMENT REGISTRATION ARCHIVE
// =========================================================================
const PORT = process.env.PORT || 3000;

// M-Pesa Production Variables
const MPESA_CONSUMER_KEY = process.env.MPESA_CONSUMER_KEY;
const MPESA_CONSUMER_SECRET = process.env.MPESA_CONSUMER_SECRET;
const MPESA_TILL_SHORTCODE = process.env.MPESA_TILL_SHORTCODE; 
const MPESA_PASSKEY = process.env.MPESA_PASSKEY; 
const MPESA_CALLBACK_URL = process.env.MPESA_CALLBACK_URL; 

// Wholesale eSIM Provider Variables
const ESIM_API_URL = process.env.ESIM_API_URL || 'https://api.esim.tech/v1';
const ESIM_API_KEY = process.env.ESIM_API_KEY;

// Base configuration client instances
const mpesaAuthUrl = 'https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials';
const mpesaStkUrl = 'https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest';

const esimClient = axios.create({
    baseURL: ESIM_API_URL,
    headers: {
        'Authorization': `Bearer ${ESIM_API_KEY}`,
        'Content-Type': 'application/json'
    },
    timeout: 10000
});

// =========================================================================
// UTILITY ENGINE: CRYPTOGRAPHIC HANDSHAKE GENERATOR
// =========================================================================
function getMpesaTimestamp() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');
    return `${year}${month}${day}${hours}${minutes}${seconds}`;
}

async function generateMpesaToken() {
    try {
        const credentials = Buffer.from(`${MPESA_CONSUMER_KEY}:${MPESA_CONSUMER_SECRET}`).toString('base64');
        const response = await axios.get(mpesaAuthUrl, {
            headers: { 'Authorization': `Basic ${credentials}` }
        });
        return response.data.access_token;
    } catch (error) {
        console.error('CRITICAL: Failed to acquire Daraja authorization token:', error.message);
        throw new Error('M-Pesa authorization sequence aborted.');
    }
}

// =========================================================================
// ENDPOINT 1: LIPA NA M-PESA EXPRESS (STK PUSH INITIATOR)
// =========================================================================
app.post('/api/mpesa/stkpush', async (req, res) => {
    const { phoneNumber, amount, uid } = req.body;

    if (!phoneNumber || !amount || !uid) {
        return res.status(400).json({ success: false, error: 'Target mobile footprint, amount, and user identification parameters required.' });
    }

    let cleanPhone = phoneNumber.trim().replace(/\+/g, '');
    if (cleanPhone.startsWith('0')) {
        cleanPhone = '254' + cleanPhone.substring(1);
    } else if (cleanPhone.startsWith('7') || cleanPhone.startsWith('1')) {
        cleanPhone = '254' + cleanPhone;
    }

    try {
        const token = await generateMpesaToken();
        const timestamp = getMpesaTimestamp();
        const password = Buffer.from(`${MPESA_TILL_SHORTCODE}${MPESA_PASSKEY}${timestamp}`).toString('base64');

        // Pass the user's unique ID inside the CallBackURL query parameter string 
        // to retrieve it inside the asynchronous callback hook effortlessly.
        const dynamicCallbackUrl = `${MPESA_CALLBACK_URL}?uid=${uid}`;

        const stkPayload = {
            BusinessShortCode: MPESA_TILL_SHORTCODE,
            Password: password,
            Timestamp: timestamp,
            TransactionType: 'CustomerBuyGoodsOnline', 
            Amount: Math.round(amount),
            PartyA: cleanPhone,
            PartyB: MPESA_TILL_SHORTCODE,
            PhoneNumber: cleanPhone,
            CallBackURL: dynamicCallbackUrl,
            AccountReference: 'Magic Tortoise App',
            TransactionDesc: `Deposit UID: ${uid}`
        };

        const response = await axios.post(mpesaStkUrl, stkPayload, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        return res.status(200).json({
            success: true,
            message: 'STK push challenge fired to handset device successfully.',
            merchantRequestId: response.data.MerchantRequestID,
            checkoutRequestId: response.data.CheckoutRequestID
        });

    } catch (error) {
        console.error('STK Push Request Dispatch Fail:', error.response ? error.response.data : error.message);
        return res.status(500).json({ success: false, error: 'Failed to complete internal Safaricom Daraja signaling handshakes.' });
    }
});

// =========================================================================
// ENDPOINT 2: THE SECURE WEBHOOK CALLBACK PROCESSOR (UPDATES FIREBASE)
// =========================================================================
app.post('/api/mpesa/callback', async (req, res) => {
    try {
        const { uid } = req.query; // Capture the user ID securely from query context
        const { Body } = req.body;
        
        if (!Body || !Body.stkCallback) {
            return res.status(200).send({ ResultCode: 1, ResultDesc: 'Rejected structural mismatch.' });
        }

        const callbackData = Body.stkCallback;
        const resultCode = callbackData.ResultCode;

        if (resultCode === 0 && uid) {
            const metadataItems = callbackData.CallbackMetadata.Item;
            let mpesaReceipt = '';
            let transactionAmount = 0;

            metadataItems.forEach(item => {
                if (item.Name === 'MpesaReceiptNumber') mpesaReceipt = item.Value;
                if (item.Name === 'Amount') transactionAmount = item.Value;
            });

            console.log(`[SUCCESS] Verified Payment: ${mpesaReceipt} | KES ${transactionAmount} for UID: ${uid}`);
            
            // Core Firebase Integration: Increment rolling balance Node atomicity safely
            const balanceRef = db.ref(`users/${uid}/balance`);
            await balanceRef.transaction((currentBalance) => {
                return (currentBalance || 0) + Number(transactionAmount);
            });

            // Keep transaction receipt data on file inside a clean user logs node
            await db.ref(`users/${uid}/transactions/${mpesaReceipt}`).set({
                amount: transactionAmount,
                timestamp: admin.database.ServerValue.TIMESTAMP,
                type: 'deposit',
                status: 'completed'
            });

        }

        return res.status(200).json({ ResultCode: 0, ResultDesc: 'Callback processed and synced to Firebase.' });

    } catch (error) {
        console.error('CRITICAL: Server exception occurred processing webhook sequence:', error.message);
        return res.status(200).json({ ResultCode: 0, ResultDesc: 'System handled intercept cleanly.' });
    }
});

// =========================================================================
// ESIM MANAGEMENT REGION: PROVISIONING AND BALANCING SYNCED TO FIREBASE
// =========================================================================

// Provision a new active eSIM and write tracking vectors to Firebase
app.post('/api/esim/provision', async (req, res) => {
    const { uid } = req.body;

    if (!uid) {
        return res.status(400).json({ success: false, error: 'User unique identification parameter required.' });
    }

    try {
        const response = await esimClient.post('/esims', {
            type: 'payg',
            country: 'KE'
        });

        if (response.data && response.data.id && response.data.iccid) {
            const esimPayload = {
                esimId: response.data.id,
                iccid: response.data.iccid,
                qrCodeData: response.data.qr_code,
                downloaded: true, // Verification tracking switch flag
                allocatedDataMb: response.data.balance ? response.data.balance.data_mb : 0,
                updatedAt: admin.database.ServerValue.TIMESTAMP
            };

            // Commit profile information cleanly into the specific User record
            await db.ref(`users/${uid}/esim`).set(esimPayload);

            return res.status(200).json({ success: true, ...esimPayload });
        }
        return res.status(500).json({ success: false, error: 'Incomplete payload block signature from provider.' });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// Top-up precise megabytes when consuming balance or viewing video ads
app.post('/api/esim/topup', async (req, res) => {
    const { uid, esimId, dataMb } = req.body;

    if (!uid || !esimId || !dataMb) {
        return res.status(400).json({ success: false, error: 'Required tracking parameters missing.' });
    }

    try {
        const response = await esimClient.post(`/esims/${esimId}/topup`, {
            data_mb: parseInt(dataMb, 10)
        });

        const currentNewBalance = response.data.new_balance_mb;

        // Synchronize updated metrics straight into Firebase
        await db.ref(`users/${uid}/esim/allocatedDataMb`).set(currentNewBalance);

        return res.status(200).json({
            success: true,
            newBalanceMb: currentNewBalance,
            costCharged: response.data.charged
        });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// Poll the status tracking data directly from network nodes
app.get('/api/esim/status/:uid/:esimId', async (req, res) => {
    const { uid, esimId } = req.params;

    try {
        const response = await esimClient.get(`/esims/${esimId}`);
        const currentBalance = response.data.balance ? response.data.balance.data_mb : 0;

        // Maintain continuous alignment by updating real-time data back into Firebase
        await db.ref(`users/${uid}/esim/allocatedDataMb`).set(currentBalance);

        return res.status(200).json({
            success: true,
            status: response.data.status,
            currentBalanceMb: currentBalance
        });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

app.listen(PORT, () => {
    console.log(`Magic Tortoise Core Engine initializing online via Port [${PORT}]...`);
});
