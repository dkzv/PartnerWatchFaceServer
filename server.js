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

  Example test commands:

    # Health check
    curl ${curlFlag}${protocol}://localhost:${PORT}/api/health

    # Upload test data
    curl ${curlFlag}-X PUT ${protocol}://localhost:${PORT}/api/group/test-group/device/device1 \\
      -H "Content-Type: application/json" \\
      -d '{"iv":"MTIzNDU2Nzg5MDEyMzQ1Ng==","data":"dGVzdCBkYXRh","ts":1735296000,"v":1}'

    # Download data
    curl ${curlFlag}${protocol}://localhost:${PORT}/api/group/test-group/device/device1

===============================================
`);
});
