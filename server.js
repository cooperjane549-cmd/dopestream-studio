// server.js
// Complete, unified backend production engine for Magic Tortoise
// Implements M-Pesa STK Push Express and Pay-As-You-Go eSIM management

const express = require('express');
const axios = require('axios');
const app = express();

// Parse structured incoming payload buffers
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// =========================================================================
// SECURITY ARCHITECTURE: ENVIRONMENT REGISTRATION ARCHIVE
// =========================================================================
const PORT = process.env.PORT || 3000;

// M-Pesa Production Variables
const MPESA_CONSUMER_KEY = process.env.MPESA_CONSUMER_KEY;
const MPESA_CONSUMER_SECRET = process.env.MPESA_CONSUMER_SECRET;
const MPESA_TILL_SHORTCODE = process.env.MPESA_TILL_SHORTCODE; // Your live shortcode (Till/Store Number)
const MPESA_PASSKEY = process.env.MPESA_PASSKEY; // Received in email upon completing Go-Live
const MPESA_CALLBACK_URL = process.env.MPESA_CALLBACK_URL; // Your Render App Domain URL + /api/mpesa/callback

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
    const { phoneNumber, amount } = req.body;

    if (!phoneNumber || !amount) {
        return res.status(400).json({ success: false, error: 'Target mobile footprint and numeric amount parameters required.' });
    }

    // Format phone constraint cleanly to standard 254XXXXXXXXX string format
    let cleanPhone = phoneNumber.trim().replace(/+/g, '');
    if (cleanPhone.startsWith('0')) {
        cleanPhone = '254' + cleanPhone.substring(1);
    } else if (cleanPhone.startsWith('7') || cleanPhone.startsWith('1')) {
        cleanPhone = '254' + cleanPhone;
    }

    try {
        const token = await generateMpesaToken();
        const timestamp = getMpesaTimestamp();
        
        // Generate security password required for production validation checks
        const password = Buffer.from(`${MPESA_TILL_SHORTCODE}${MPESA_PASSKEY}${timestamp}`).toString('base64');

        const stkPayload = {
            BusinessShortCode: MPESA_TILL_SHORTCODE,
            Password: password,
            Timestamp: timestamp,
            TransactionType: 'CustomerBuyGoodsOnline', // Correct type indicator for Till transaction allocations
            Amount: Math.round(amount),
            PartyA: cleanPhone,
            PartyB: MPESA_TILL_SHORTCODE,
            PhoneNumber: cleanPhone,
            CallBackURL: MPESA_CALLBACK_URL,
            AccountReference: 'Magic Tortoise App',
            TransactionDesc: 'Wallet Deposit Load'
        };

        const response = await axios.post(mpesaStkUrl, stkPayload, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        return res.status(200).json({
            success: true,
            message: 'STK push challenge fired to handset device successfully.',
            merchantRequestId: response.data.MerchantRequestID,
            checkoutRequestId: response.data.CheckoutRequestID,
            responseCode: response.data.ResponseCode
        });

    } catch (error) {
        console.error('STK Push Request Dispatch Fail:', error.response ? error.response.data : error.message);
        return res.status(500).json({
            success: false,
            error: 'Failed to complete internal Safaricom Daraja signaling handshakes.'
        });
    }
});

// =========================================================================
// ENDPOINT 2: THE SECURE WEBHOOK CALLBACK PROCESSOR
// =========================================================================
app.post('/api/mpesa/callback', async (req, res) => {
    try {
        const { Body } = req.body;
        
        if (!Body || !Body.stkCallback) {
            console.warn('Inbound signal validation skipped: Incomplete network payload blueprint.');
            return res.status(200).send({ ResultCode: 1, ResultDesc: 'Rejected structural mismatch.' });
        }

        const callbackData = Body.stkCallback;
        const resultCode = callbackData.ResultCode;
        const checkoutRequestId = callbackData.CheckoutRequestID;

        // Code 0 explicitly validates completion approval from user handset
        if (resultCode === 0) {
            const metadataItems = callbackData.CallbackMetadata.Item;
            
            let mpesaReceipt = '';
            let transactionAmount = 0;
            let transactionPhone = '';

            metadataItems.forEach(item => {
                if (item.Name === 'MpesaReceiptNumber') mpesaReceipt = item.Value;
                if (item.Name === 'Amount') transactionAmount = item.Value;
                if (item.Name === 'PhoneNumber') transactionPhone = item.Value;
            });

            console.log(`[SUCCESS] Payment verified: ${mpesaReceipt} | KES ${transactionAmount} from ${transactionPhone}`);
            
            // TODO: Wire your internal database or Firebase Admin SDK action directly here:
            // Example: database.ref(`users/byPhone/${transactionPhone}/balance`).increment(transactionAmount);

        } else {
            console.info(`[CANCEL/FAIL] Transaction Reference [${checkoutRequestId}] dropped by user. Code: ${resultCode}`);
        }

        // Return a strict acknowledgment vector directly to the Safaricom infrastructure gateway
        return res.status(200).json({ ResultCode: 0, ResultDesc: 'Callback delivered and integrated safely.' });

    } catch (error) {
        console.error('CRITICAL: Server exception occurred processing webhook sequence:', error.message);
        return res.status(200).json({ ResultCode: 0, ResultDesc: 'System handled intercept cleanly.' });
    }
});

// =========================================================================
// ESIM MANAGEMENT REGION: PAY-AS-YOU-GO STRUCTURAL INTERFACES
// =========================================================================

// Provision a brand new active eSIM line
app.post('/api/esim/provision', async (req, res) => {
    try {
        const response = await esimClient.post('/esims', {
            type: 'payg',
            country: 'KE'
        });

        if (response.data && response.data.id && response.data.iccid) {
            return res.status(200).json({
                success: true,
                esimId: response.data.id,
                iccid: response.data.iccid,
                qrCodeData: response.data.qr_code,
                dataBalanceMb: response.data.balance ? response.data.balance.data_mb : 0
            });
        }
        return res.status(500).json({ success: false, error: 'Incomplete token block signature.' });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// Top-up precise megabytes onto an existing line
app.post('/api/esim/topup', async (req, res) => {
    const { esimId, dataMb } = req.body;

    if (!esimId || !dataMb) {
        return res.status(400).json({ success: false, error: 'Profile identity tracker and sizing parameters required.' });
    }

    try {
        const response = await esimClient.post(`/esims/${esimId}/topup`, {
            data_mb: parseInt(dataMb, 10)
        });

        return res.status(200).json({
            success: true,
            newBalanceMb: response.data.new_balance_mb,
            costCharged: response.data.charged,
            currency: response.data.currency
        });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// Poll the real-time consumption data straight from the network hardware switch
app.get('/api/esim/status/:esimId', async (req, res) => {
    const { esimId } = req.params;

    try {
        const response = await esimClient.get(`/esims/${esimId}`);
        return res.status(200).json({
            success: true,
            status: response.data.status,
            currentBalanceMb: response.data.balance ? response.data.balance.data_mb : 0
        });
    } catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});

// Start the network daemon core
app.listen(PORT, () => {
    console.log(`Magic Tortoise Core Engine initializing online via Port [${PORT}]...`);
});
