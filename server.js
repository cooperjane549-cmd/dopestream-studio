const express = require('express');
const cors = require('cors');
const { fal } = require("@fal-ai/client"); // Or your preferred AI client

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' })); // Allows base64 image uploads

// Read the secret admin key you set on Render
const ADMIN_BYPASS_KEY = process.env.ADMIN_BYPASS_KEY || "fallback_secret_key_if_not_set";

// Middleware to verify if the request is from the admin
const checkAdminBypass = (req) => {
    const clientHeaderKey = req.headers['x-admin-bypass'];
    // Returns true if the client header matches your Render environment variable
    return clientHeaderKey && clientHeaderKey === ADMIN_BYPASS_KEY;
};

// 1. VIDEO GENERATION ENDPOINT
app.post('/api/generate-video', async (req, res) => {
    const isAdmin = checkAdminBypass(req);
    const { prompt, aspectRatio, image } = req.body;

    console.log(`[Video Gen] Request received. Admin bypass active: ${isAdmin}`);

    try {
        // Prepare your model parameters
        const inputParams = {
            prompt: prompt,
            aspect_ratio: aspectRatio || "9:16"
        };

        if (image) {
            inputParams.image_url = image; // Handles Image-to-Video if provided
        }

        // Call fal.ai (or your video generation API)
        const result = await fal.subscribe("fal-ai/kling/v1.5/text-to-video", {
            input: inputParams,
            logs: true,
            onQueueUpdate: (update) => {
                console.log(`Queue update: ${update.status}`);
            }
        });

        if (result && result.video && result.video.url) {
            return res.status(200).json({
                success: true,
                videoUrl: result.video.url
            });
        } else {
            return res.status(500).json({
                success: false,
                error: "No video URL was returned from the generator."
            });
        }

    } catch (error) {
        console.error("Video generation error:", error);
        return res.status(500).json({
            success: false,
            error: error.message || "An error occurred during video generation."
        });
    }
});

// 2. PODCAST AUDIO GENERATION ENDPOINT
app.post('/api/generate-podcast', async (req, res) => {
    const isAdmin = checkAdminBypass(req);
    const { script } = req.body;

    console.log(`[Podcast Gen] Request received. Admin bypass active: ${isAdmin}`);

    try {
        // Call fal.ai (or your Text-to-Speech API)
        const result = await fal.subscribe("fal-ai/playht/tts/v3", {
            input: {
                prompt: script,
                voice: "s3://voice-cloning-zero-shot/d9ff781e-aa10-4bc3-95e2-be00ca09b1bb/gloriasaad/manifest.json" // Standard clean podcast voice
            }
        });

        if (result && result.audio && result.audio.url) {
            return res.status(200).json({
                success: true,
                audioUrl: result.audio.url
            });
        } else {
            return res.status(500).json({
                success: false,
                error: "No audio URL was returned from the synthesizer."
            });
        }

    } catch (error) {
        console.error("Podcast generation error:", error);
        return res.status(500).json({
            success: false,
            error: error.message || "An error occurred during voice synthesis."
        });
    }
});

// Start the server
const PORT = process.env.PORT || 10000;
app.listen(PORT, () => {
    console.log(`Magic Tortoise Engine running smoothly on port ${PORT}`);
    console.log(`Admin Bypass protection configured and ready.`);
});
