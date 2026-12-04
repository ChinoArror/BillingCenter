import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';

const root = process.cwd();
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1:4179');
    let p = url.pathname;
    let filePath;
    if (p === '/astryx' || p === '/astryx/') {
      filePath = join(root, 'dist-astryx', 'astryx.html');
    } else if (p.startsWith('/astryx/')) {
      filePath = join(root, 'dist-astryx', p.slice('/astryx/'.length));
    } else if (p === '/baseline' || p === '/baseline/') {
      filePath = join(root, 'dist-baseline', 'baseline.html');
    } else if (p.startsWith('/baseline/')) {
      filePath = join(root, 'dist-baseline', p.slice('/baseline/'.length));
    } else {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const data = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': mime[extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.listen(4179, '127.0.0.1', () => {
  console.log('Preview server listening on http://127.0.0.1:4179');
});
