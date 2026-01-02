/**
 * Partner-Versus Sync API - Local Test Server
 *
 * Implements the OpenAPI spec from contracts/openapi.yaml
 * Stores encrypted payloads in memory (data lost on restart)
 *
 * Usage:
 *   npm start           - runs HTTP on port 3000 (for Garmin development)
 *   npm run start:https - runs HTTPS on port 3000 (requires cert.pem/key.pem)
 *
 * Note: Garmin Connect IQ supports HTTP for development. Use HTTP for local testing
 * since self-signed HTTPS certificates are not trusted by Garmin Connect Mobile.
 */

const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

// Check if we should use HTTPS (via environment variable or command line)
const USE_HTTPS = process.env.USE_HTTPS === 'true' || process.argv.includes('--https');

// Load SSL certificates only if using HTTPS
let sslOptions = null;
if (USE_HTTPS) {
  try {
    sslOptions = {
      key: fs.readFileSync(path.join(__dirname, 'key.pem')),
      cert: fs.readFileSync(path.join(__dirname, 'cert.pem'))
    };
  } catch (err) {
    console.error('Error loading SSL certificates:', err.message);
    console.error('Run without --https for HTTP mode, or generate certificates.');
    process.exit(1);
  }
}

// In-memory storage: { "groupId:deviceId": EncryptedPayload }
const storage = new Map();

// ========================================
// Virtual Partner Configuration
// ========================================
const VIRTUAL_PARTNER = {
  GROUP_ID: 'TEST',
  DEVICE_ID: 'virtualpartner',
  PASSWORD: 'virtual1'
};

// ========================================
// Crypto Utilities (matching watch CryptoHelper.mc)
// ========================================

/**
 * Derive a 16-byte AES key from password and device ID using SHA-256
 * Key = SHA256(password + deviceId)[0:16]
 */
function deriveKey(password, deviceId) {
  const combined = password + deviceId;
  const hash = crypto.createHash('sha256').update(combined, 'utf8').digest();
  return hash.slice(0, 16); // First 16 bytes for AES-128
}

/**
 * Encrypt data using AES-128-CBC with PKCS7 padding
 * Returns { iv: base64, data: base64, ts: number, v: 1 }
 */
function encryptPayload(plaintext, password, deviceId) {
  const key = deriveKey(password, deviceId);
  const iv = crypto.randomBytes(16);

  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  cipher.setAutoPadding(true); // PKCS7 padding

  let encrypted = cipher.update(plaintext, 'utf8');
  encrypted = Buffer.concat([encrypted, cipher.final()]);

  return {
    iv: iv.toString('base64'),
    data: encrypted.toString('base64'),
    ts: Math.floor(Date.now() / 1000),
    v: 1
  };
}

// ========================================
// Virtual Partner Logic (ported from VirtualPartner.mc)
// ========================================

const VirtualPartner = {
  // Baseline values (moderate recreational athlete)
  BASELINE: {
    STEPS: 8000,
    FLOORS: 8,
    INTENSITY: 25,      // daily intensity minutes
    CALORIES: 2200,
    DISTANCE: 6.0,      // km
    CLIMB: 35,          // meters
    AMW: 150,           // weekly active minutes
    WEIGHT: 72.0,       // kg
    VO2C: 40,           // VO2 max cycling
    VO2R: 42,           // VO2 max running
    A7: 4               // 7-day activities
  },

  VARIATION_FACTOR: 0.15,
  DAY_START_HOUR: 6,
  DAY_END_HOUR: 23,

  /**
   * Get date-based seed for deterministic randomness (YYMMDD format)
   */
  getDateSeed() {
    const now = new Date();
    const year = now.getFullYear() % 100;
    const month = now.getMonth() + 1;
    const day = now.getDate();
    return year * 10000 + month * 100 + day;
  },

  /**
   * Get daily progress factor (0.0 at 6:00 → 1.0 at 23:00)
   */
  getDailyProgressFactor() {
    const now = new Date();
    const currentHour = now.getHours() + now.getMinutes() / 60.0;

    if (currentHour < this.DAY_START_HOUR) {
      return 0.05;
    }
    if (currentHour >= this.DAY_END_HOUR) {
      return 1.0;
    }

    const totalHours = this.DAY_END_HOUR - this.DAY_START_HOUR;
    return (currentHour - this.DAY_START_HOUR) / totalHours;
  },

  /**
   * Get weekly progress factor (accumulates Monday → Sunday)
   */
  getWeeklyProgressFactor() {
    const now = new Date();
    const dayOfWeek = now.getDay(); // 0=Sunday, 1=Monday, ... 6=Saturday

    // Convert to Monday-based (0=Monday, 1=Tuesday, ... 6=Sunday)
    const mondayBased = dayOfWeek === 0 ? 6 : dayOfWeek - 1;

    const dailyProgress = this.getDailyProgressFactor();
    return (mondayBased + dailyProgress) / 7.0;
  },

  /**
   * Get a variation factor in range [-1, 1) based on metric index
   */
  getVariationFactor(metricIndex) {
    const seed = this.getDateSeed();

    // Simple pseudo-random: combine seed with metric index
    let combined = (seed * 31 + metricIndex * 127) % 1000;

    // Add more mixing based on day components
    const dayOfYear = seed % 10000; // MMDD portion
    combined = (combined + dayOfYear * (metricIndex + 1)) % 1000;

    // Convert to float in range [-0.5, 0.5)
    const normalized = combined / 1000.0 - 0.5;

    // Scale to [-1, 1)
    return normalized * 2.0;
  },

  /**
   * Apply variation to a baseline value
   */
  applyVariation(baseline, metricIndex) {
    const variationFactor = this.getVariationFactor(metricIndex);
    const variation = baseline * variationFactor * this.VARIATION_FACTOR;
    return baseline + variation;
  },

  /**
   * Apply daily progression to a metric
   */
  applyDailyProgress(baseline, metricIndex) {
    const targetValue = this.applyVariation(baseline, metricIndex);
    const progress = this.getDailyProgressFactor();
    return targetValue * progress;
  },

  /**
   * Apply weekly progression to a metric
   */
  applyWeeklyProgress(baseline, metricIndex) {
    const targetValue = this.applyVariation(baseline, metricIndex);
    const progress = this.getWeeklyProgressFactor();
    return targetValue * progress;
  },

  /**
   * Generate virtual partner data JSON (compact format)
   */
  generateData() {
    return {
      s: Math.round(this.applyDailyProgress(this.BASELINE.STEPS, 0)),      // steps
      f: Math.round(this.applyDailyProgress(this.BASELINE.FLOORS, 1)),     // floors
      i: Math.round(this.applyDailyProgress(this.BASELINE.INTENSITY, 2)),  // intensity
      c: Math.round(this.applyDailyProgress(this.BASELINE.CALORIES, 3)),   // calories
      d: parseFloat(this.applyDailyProgress(this.BASELINE.DISTANCE, 4).toFixed(2)), // distance
      m: Math.round(this.applyDailyProgress(this.BASELINE.CLIMB, 5)),      // climb
      am: Math.round(this.applyWeeklyProgress(this.BASELINE.AMW, 6)),      // active minutes week
      w: parseFloat(this.applyVariation(this.BASELINE.WEIGHT, 7).toFixed(1)), // weight (static)
      vc: Math.round(this.applyVariation(this.BASELINE.VO2C, 8)),          // VO2 cycling (static)
      vr: Math.round(this.applyVariation(this.BASELINE.VO2R, 9)),          // VO2 running (static)
      a7: Math.round(this.applyVariation(this.BASELINE.A7, 10)),           // activities 7d (static)
      t: Math.floor(Date.now() / 1000)                                      // timestamp
    };
  },

  /**
   * Generate encrypted payload for virtual partner
   */
  generateEncryptedPayload() {
    const data = this.generateData();
    const jsonString = JSON.stringify(data);
    console.log(`  -> Virtual partner data: ${jsonString}`);
    return encryptPayload(jsonString, VIRTUAL_PARTNER.PASSWORD, VIRTUAL_PARTNER.DEVICE_ID);
  }
};

// Middleware
app.use(express.json({ limit: '8kb' }));

// Request logging
app.use((req, res, next) => {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${req.method} ${req.url}`);
  next();
});

// Validation helpers
function isValidGroupId(groupId) {
  return /^[a-zA-Z0-9-]{1,64}$/.test(groupId);
}

function isValidDeviceId(deviceId) {
  // Garmin uniqueIdentifier is a 40-char hex string (SHA1 hash)
  // Also allow hyphens for special device IDs like "virtual-partner"
  // Allow up to 64 chars to be safe
  return /^[a-zA-Z0-9-]{1,64}$/.test(deviceId);
}

function isValidBase64(str) {
  try {
    // Just check if it can be decoded without error
    // Don't require exact round-trip match (padding variations exist)
    const decoded = Buffer.from(str, 'base64');
    return decoded.length > 0;
  } catch {
    return false;
  }
}

function validatePayload(payload) {
  // Debug: log received payload
  console.log('  -> Received payload:', JSON.stringify(payload, null, 2));
  console.log('  -> payload.iv type:', typeof payload.iv, 'value:', payload.iv);

  if (!payload || typeof payload !== 'object') {
    return { valid: false, error: 'invalid_request', message: 'Request body must be a JSON object' };
  }

  if (typeof payload.iv !== 'string' || !isValidBase64(payload.iv)) {
    console.log('  -> iv validation failed. type:', typeof payload.iv, 'isValidBase64:', typeof payload.iv === 'string' ? isValidBase64(payload.iv) : 'N/A');
    return { valid: false, error: 'invalid_request', message: "Invalid Base64 encoding in 'iv' field" };
  }

  // IV should decode to 16 bytes
  const ivBytes = Buffer.from(payload.iv, 'base64');
  if (ivBytes.length !== 16) {
    return { valid: false, error: 'invalid_request', message: "'iv' must decode to exactly 16 bytes" };
  }

  if (typeof payload.data !== 'string' || !isValidBase64(payload.data)) {
    return { valid: false, error: 'invalid_request', message: "Invalid Base64 encoding in 'data' field" };
  }

  if (typeof payload.ts !== 'number' || !Number.isInteger(payload.ts) || payload.ts < 0) {
    return { valid: false, error: 'invalid_request', message: "'ts' must be a positive integer (Unix timestamp)" };
  }

  if (payload.v !== 1) {
    return { valid: false, error: 'invalid_request', message: "'v' must be 1 (current protocol version)" };
  }

  return { valid: true };
}

// Routes

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: Math.floor(Date.now() / 1000),
    storage_count: storage.size
  });
});

// Upload encrypted data
app.put('/api/group/:groupId/device/:deviceId', (req, res) => {
  const { groupId, deviceId } = req.params;

  // Validate path parameters
  if (!isValidGroupId(groupId)) {
    return res.status(400).json({
      error: 'invalid_request',
      message: 'Invalid groupId format. Must be alphanumeric with optional hyphens, 1-64 characters.'
    });
  }

  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({
      error: 'invalid_request',
      message: 'Invalid deviceId format. Must be alphanumeric, 1-32 characters.'
    });
  }

  // Validate payload
  const validation = validatePayload(req.body);
  if (!validation.valid) {
    return res.status(400).json({
      error: validation.error,
      message: validation.message
    });
  }

  // Store the payload
  const key = `${groupId}:${deviceId}`;
  const payload = {
    iv: req.body.iv,
    data: req.body.data,
    ts: req.body.ts,
    v: req.body.v
  };

  storage.set(key, payload);
  console.log(`  -> Stored data for ${key} (${req.body.data.length} bytes encrypted)`);

  // Return 200 with JSON body instead of 204 No Content
  // Some Garmin devices have issues with empty responses
  res.status(200).json({ ok: true });
});

// Download encrypted data
app.get('/api/group/:groupId/device/:deviceId', (req, res) => {
  const { groupId, deviceId } = req.params;

  // Validate path parameters
  if (!isValidGroupId(groupId)) {
    return res.status(400).json({
      error: 'invalid_request',
      message: 'Invalid groupId format.'
    });
  }

  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({
      error: 'invalid_request',
      message: 'Invalid deviceId format.'
    });
  }

  // Handle virtual partner request
  if (groupId === VIRTUAL_PARTNER.GROUP_ID && deviceId === VIRTUAL_PARTNER.DEVICE_ID) {
    console.log(`  -> Generating virtual partner data`);
    const payload = VirtualPartner.generateEncryptedPayload();
    return res.json(payload);
  }

  const key = `${groupId}:${deviceId}`;
  const payload = storage.get(key);

  if (!payload) {
    console.log(`  -> No data found for ${key}`);
    return res.status(404).json({
      error: 'not_found',
      message: 'No data available for this device'
    });
  }

  console.log(`  -> Retrieved data for ${key}`);
  res.json(payload);
});

// Delete device data
app.delete('/api/group/:groupId/device/:deviceId', (req, res) => {
  const { groupId, deviceId } = req.params;

  if (!isValidGroupId(groupId) || !isValidDeviceId(deviceId)) {
    return res.status(400).json({
      error: 'invalid_request',
      message: 'Invalid groupId or deviceId format.'
    });
  }

  const key = `${groupId}:${deviceId}`;

  if (!storage.has(key)) {
    return res.status(404).json({
      error: 'not_found',
      message: 'No data found for this device'
    });
  }

  storage.delete(key);
  console.log(`  -> Deleted data for ${key}`);

  res.status(204).send();
});

// Debug endpoint - list all stored keys (not in production spec)
app.get('/api/debug/keys', (req, res) => {
  const keys = Array.from(storage.keys()).map(key => {
    const payload = storage.get(key);
    return {
      key,
      ts: payload.ts,
      data_size: payload.data.length
    };
  });
  res.json({ count: keys.length, keys });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'not_found',
    message: `Endpoint ${req.method} ${req.url} not found`
  });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Server error:', err);

  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'payload_too_large',
      message: 'Request body exceeds maximum size of 8KB'
    });
  }

  res.status(500).json({
    error: 'server_error',
    message: 'An unexpected error occurred'
  });
});

// Get local IP address for display
function getLocalIP() {
  const interfaces = require('os').networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

// Start server (HTTP or HTTPS based on configuration)
const protocol = USE_HTTPS ? 'https' : 'http';
const server = USE_HTTPS
  ? https.createServer(sslOptions, app)
  : http.createServer(app);

server.listen(PORT, '0.0.0.0', () => {
  const localIP = getLocalIP();
  const curlFlag = USE_HTTPS ? '-k ' : '';
  console.log(`
===============================================
  Partner-Versus Test Server (${protocol.toUpperCase()})
===============================================

  Server running at:
    Local:   ${protocol}://localhost:${PORT}
    Network: ${protocol}://${localIP}:${PORT}

  For Garmin Connect IQ settings, use: ${protocol}://${localIP}:${PORT}
  ${USE_HTTPS ? '\n  ⚠️  WARNING: Self-signed HTTPS may not work with Garmin devices.\n  Consider using HTTP mode: npm start' : ''}

  Endpoints:
    GET  /api/health                              - Health check
    PUT  /api/group/{groupId}/device/{deviceId}   - Upload data
    GET  /api/group/{groupId}/device/{deviceId}   - Download data
    DELETE /api/group/{groupId}/device/{deviceId} - Delete data
    GET  /api/debug/keys                          - List stored keys

  Virtual Partner:
    Group ID: TEST
    Device ID: virtualpartner
    Password: virtual1

    Watch settings for virtual partner:
      group_id: TEST
      partner_id: virtualpartner
      partner_password: virtual1

  Example test commands:

    # Health check
    curl ${curlFlag}${protocol}://localhost:${PORT}/api/health

    # Get virtual partner data (encrypted)
    curl ${curlFlag}${protocol}://localhost:${PORT}/api/group/TEST/device/virtualpartner

    # Upload test data
    curl ${curlFlag}-X PUT ${protocol}://localhost:${PORT}/api/group/test-group/device/device1 \\
      -H "Content-Type: application/json" \\
      -d '{"iv":"MTIzNDU2Nzg5MDEyMzQ1Ng==","data":"dGVzdCBkYXRh","ts":1735296000,"v":1}'

    # Download data
    curl ${curlFlag}${protocol}://localhost:${PORT}/api/group/test-group/device/device1

===============================================
`);
});
