import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Serve only the static web assets belonging to the imported app.
const PUBLIC_FILES = new Set([
  '/index.html',
  '/style.css',
  '/admin-panel.css',
  '/chat-core.js',
  '/appearance-settings.js',
  '/admin-panel.js',
]);

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return next();
  }
  let cleanPath;
  try {
    cleanPath = decodeURIComponent(req.path);
  } catch {
    return res.status(400).end();
  }
  if (PUBLIC_FILES.has(cleanPath)) {
    return res.sendFile(path.join(__dirname, cleanPath.slice(1)));
  }
  return next();
});

// Fallback to index.html for navigation routes so the SPA loads cleanly.
app.use((req, res) => {
  if (req.accepts('html')) {
    return res.sendFile(path.join(__dirname, 'index.html'));
  }
  return res.status(404).end();
});

app.listen(PORT, HOST, () => {
  console.log(`Personal Doubt System listening on http://${HOST}:${PORT}`);
});
