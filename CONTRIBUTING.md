# Contributing

Thank you for your interest in contributing to this project!

## Reporting Issues

If you find a bug or have a feature request, please open an issue on GitHub:

1. Check if the issue already exists
2. Create a new issue with a clear description
3. Include steps to reproduce (for bugs)

## Pull Requests

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/your-feature`)
3. Make your changes
4. Test your changes locally
5. Commit with clear messages
6. Push to your fork
7. Open a Pull Request

## Development Setup

```bash
# Clone the repository
git clone https://github.com/dkzv/PartnerWatchFaceServer.git
cd PartnerWatchFaceServer

# Install dependencies
npm install

# Generate SSL certificates (for HTTPS mode)
openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 365 -nodes \
  -subj "/CN=localhost"

# Start the server
npm start          # HTTP mode (recommended for development)
npm run start:https # HTTPS mode
```

## Code Style

- Use clear, descriptive variable names
- Add comments for complex logic
- Keep functions focused and small

## Questions?

Feel free to open an issue if you have any questions.
