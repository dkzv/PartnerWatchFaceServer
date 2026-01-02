# Partner-Versus Test Server

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Local development server implementing the Partner-Versus Sync API for Garmin Connect IQ watch faces.

## Quick Start

```bash
cd test-server

# Generate SSL certificates (first time only)
openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 365 -nodes \
  -subj "/CN=localhost"

npm install
npm start
```

Server runs at `https://localhost:3000` (HTTPS required by Garmin Connect IQ)

## Configure Watch Face

In Garmin Connect Mobile settings:
- **Server URL**: `https://YOUR_LOCAL_IP:3000` (e.g., `https://192.168.1.100:3000`)
- **Group ID**: `test-group`
- **Password**: `testpass`
- **Partner ID**: Your partner's device ID

The server displays your local IP address on startup.

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/health` | Health check |
| PUT | `/api/group/{groupId}/device/{deviceId}` | Upload encrypted data |
| GET | `/api/group/{groupId}/device/{deviceId}` | Download encrypted data |
| DELETE | `/api/group/{groupId}/device/{deviceId}` | Delete device data |
| GET | `/api/debug/keys` | List all stored keys (debug) |

## Testing

```bash
# Health check (-k skips certificate verification for self-signed cert)
curl -k https://localhost:3000/api/health

# Upload test data (IV must be 16 bytes Base64)
curl -k -X PUT https://localhost:3000/api/group/test-group/device/device1 \
  -H "Content-Type: application/json" \
  -d '{"iv":"MTIzNDU2Nzg5MDEyMzQ1Ng==","data":"dGVzdCBkYXRh","ts":1735296000,"v":1}'

# Download data
curl -k https://localhost:3000/api/group/test-group/device/device1

# List all stored data
curl -k https://localhost:3000/api/debug/keys
```

## Notes

- Data is stored in memory and lost when the server restarts
- Uses self-signed certificate (Connect IQ simulator accepts these)
- No authentication required (data is end-to-end encrypted by the watch)
- Maximum payload size: 8KB

## Production Deployment

This is a **sample/development server** intended for local testing only.

For production deployment, you will need to:

- **Use a database** - This server stores data in memory, which is lost on restart. A production server should use a persistent database (e.g., PostgreSQL, MongoDB, Redis)
- **Add proper SSL certificates** - Use certificates from a trusted CA (e.g., Let's Encrypt)
- **Implement rate limiting** - Protect against abuse
- **Add monitoring and logging** - For operational visibility
- **Consider authentication** - If additional security is needed beyond the end-to-end encryption

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
