#!/usr/bin/env node
/**
 * Create properly encrypted partner test data
 * Usage: node create-partner-data.js <password> <partner-device-id>
 *
 * Then upload with:
 *   curl -X PUT http://localhost:3000/api/group/1/device/<partner-device-id> \
 *     -H "Content-Type: application/json" -d '<output>'
 */

const crypto = require('crypto');

const password = process.argv[2] || 'testpass';
const deviceId = process.argv[3] || '2';

// Derive key same way as Monkey C: SHA-256(password + deviceId), take first 16 bytes
function deriveKey(password, deviceId) {
  const combined = password + deviceId;
  const hash = crypto.createHash('sha256').update(combined).digest();
  return hash.slice(0, 16); // First 16 bytes for AES-128
}

// Sample partner activity data (same format as watch sends)
const partnerData = {
  s: 5432,      // steps
  f: 12,        // floors
  i: 45,        // intensity minutes
  w: 72.5,      // weight
  vc: 42,       // VO2 cycling
  vr: 44,       // VO2 running
  a7: 5,        // activities last 7 days
  am: 180,      // active minutes week
  d: 8.5,       // distance km
  m: 350.0,     // climb meters
  c: 1850,      // calories
  t: Math.floor(Date.now() / 1000)  // timestamp
};

const jsonString = JSON.stringify(partnerData);
console.error('Plain data:', jsonString);

// Derive encryption key
const key = deriveKey(password, deviceId);
console.error('Key (hex):', key.toString('hex'));

// Generate random IV
const iv = crypto.randomBytes(16);

// Encrypt with AES-128-CBC
const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
let encrypted = cipher.update(jsonString, 'utf8');
encrypted = Buffer.concat([encrypted, cipher.final()]);

// Create wire format payload
const payload = {
  iv: iv.toString('base64'),
  data: encrypted.toString('base64'),
  ts: Math.floor(Date.now() / 1000),
  v: 1
};

console.log(JSON.stringify(payload));
console.error('\nUpload with:');
console.error(`curl -X PUT http://localhost:3000/api/group/1/device/${deviceId} -H "Content-Type: application/json" -d '${JSON.stringify(payload)}'`);
