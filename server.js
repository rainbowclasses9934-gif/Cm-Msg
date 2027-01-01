import express from 'express';
import fs from 'fs';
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

// Custom Floating Bottom Dock PNG icon slots (optional user-uploaded files).
const ICON_FILES = new Set([
  '/icons/home.png',
  '/icons/private.png',
  '/icons/requests.png',
  '/icons/profile.png',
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
  if (ICON_FILES.has(cleanPath)) {
    const iconPath = path.join(__dirname, cleanPath.slice(1));
    if (fs.existsSync(iconPath)) {
      res.type('png');
      return res.sendFile(iconPath);
    }
    return res.status(404).end();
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
