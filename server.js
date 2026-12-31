const express = require("express");
const cors = require("cors");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const admin = require("firebase-admin");

const execFileAsync = promisify(execFile);
const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

// Init Firebase Admin using env var JSON (never commit service account keys)
const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const bucketName = process.env.FIREBASE_STORAGE_BUCKET;

if (!admin.apps.length && serviceAccountJson) {
  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(serviceAccountJson)),
    storageBucket: bucketName,
  });
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "barroom-render-api" });
});

async function verifyAuth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: "Missing Bearer token" });
    req.user = await admin.auth().verifyIdToken(token);
    next();
  } catch (err) {
    res.status(401).json({ error: "Invalid Firebase token" });
  }
}

async function downloadFile(urlOrStoragePath, destPath) {
  const bucket = admin.storage().bucket();
  if (urlOrStoragePath.startsWith("http://") || urlOrStoragePath.startsWith("https://")) {
    const resp = await fetch(urlOrStoragePath);
    if (!resp.ok) throw new Error(`Download failed: ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(destPath, buf);
    return;
  }
  await bucket.file(urlOrStoragePath).download({ destination: destPath });
}

function presetFilter(preset = "Clean") {
  switch (preset) {
    case "Studio Reverb":
      return "highpass=f=90,acompressor=threshold=-18dB:ratio=3:attack=10:release=150,aecho=0.8:0.6:60:0.25";
    case "Trap Delay":
      return "highpass=f=110,acompressor=threshold=-16dB:ratio=4:attack=5:release=120,aecho=0.8:0.5:180:0.35";
    case "Crispy Compression":
      return "highpass=f=100,equalizer=f=5000:t=q:w=1.5:g=3,acompressor=threshold=-20dB:ratio=5:attack=5:release=100";
    default:
      return "highpass=f=80,acompressor=threshold=-18dB:ratio=2.5:attack=10:release=150";
  }
}

app.post("/api/mix", verifyAuth, async (req, res) => {
  const { trackId, beatUrl, vocalPath, preset = "Clean", offsetMs = 0 } = req.body;
  if (!trackId || !beatUrl || !vocalPath) {
    return res.status(400).json({ error: "trackId, beatUrl, and vocalPath are required" });
  }

  const db = admin.firestore();
  const bucket = admin.storage().bucket();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-"));
  const beatFile = path.join(workDir, "beat.mp3");
  const vocalFile = path.join(workDir, "vocal.m4a");
  const outFile = path.join(workDir, "final.m4a");
  const outStoragePath = `final_tracks/${trackId}.m4a`;

  try {
    await Promise.all([
      downloadFile(beatUrl, beatFile),
      downloadFile(vocalPath, vocalFile),
    ]);

    const delay = Math.max(0, Number(offsetMs) || 0);
    const filterComplex =
      `[1:a]${presetFilter(preset)},adelay=${delay}|${delay}[vox];` +
      `[0:a][vox]amix=inputs=2:duration=first:dropout_transition=2,loudnorm=I=-14:TP=-1.5:LRA=11[out]`;

    await execFileAsync("ffmpeg", [
      "-y",
      "-i", beatFile,
      "-i", vocalFile,
      "-filter_complex", filterComplex,
      "-map", "[out]",
      "-c:a", "aac",
      "-b:a", "192k",
      outFile,
    ]);

    await bucket.upload(outFile, {
      destination: outStoragePath,
      metadata: { contentType: "audio/mp4" },
    });

    const [signedUrl] = await bucket.file(outStoragePath).getSignedUrl({
      action: "read",
      expires: "2035-01-01",
    });

    await db.collection("tracks").doc(trackId).set(
      {
        status: "ready",
        finalAudioPath: outStoragePath,
        finalAudioUrl: signedUrl,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    res.json({ ok: true, trackId, finalAudioUrl: signedUrl });
  } catch (err) {
    console.error("Mix error:", err);
    await db.collection("tracks").doc(trackId).set(
      { status: "failed", mixError: String(err.message || err) },
      { merge: true }
    );
    res.status(500).json({ error: "Mixing failed" });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

// Accepts multi-layer project exports so Phase 2 doesn't 404
app.post("/api/render-project", verifyAuth, async (req, res) => {
  const { projectId } = req.body;
  if (!projectId) return res.status(400).json({ error: "projectId is required" });
  res.status(202).json({
    ok: true,
    projectId,
    status: "processing",
    note: "Queued; wire multi-layer amix worker next.",
  });
});

const port = process.env.PORT || 10000;
app.listen(port, () => console.log(`Render mix server listening on ${port}`));
