import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSqliteStore } from './lib/sqlite-store.mjs';
import { handleApiRequest } from './lib/router.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.VERCEL
  ? '/tmp/universal_electronics.db'
  : path.join(__dirname, 'universal_electronics.db');
const PUBLIC_DIR = path.join(__dirname, 'public');

const store = createSqliteStore(DB_PATH);
if (store.migrations.length) {
  console.log('[DB Migration] Applied:', store.migrations.join(', '));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (pathname.startsWith('/api/')) {
      return await handleApiRequest(req, res, store);
    }

    // Static file serving
    const filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }

    const ext = path.extname(fullPath).toLowerCase();
    const noStore = ['.html', '.css', '.js'].includes(ext);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      ...(noStore ? { 'Cache-Control': 'no-store, must-revalidate' } : {})
    });
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Internal Server Error' }));
  }
});

export default server;
export { store };

if (!process.env.VERCEL) {
  server.listen(PORT, () => {
    console.log(`Universal Electronics & Furnitures Retail Platform running at http://localhost:${PORT}`);
  });
}
