/**
 * Minimal production server wrapper for the TanStack Start build.
 * Serves the built client assets and forwards all other requests to the
 * server bundle's fetch handler. No extra dependencies.
 *
 * Usage: npm run build && npm run start
 * Environment: PORT (default 3000), HOST (default 0.0.0.0)
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import server from '../dist/server/server.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const clientDir = resolve(root, 'dist/client');
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

const CONTENT_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function tryStatic(method, pathname) {
  if (method !== 'GET' && method !== 'HEAD') return null;
  if (pathname === '/' || pathname.startsWith('/assets/') === false) return null;
  const relative = decodeURIComponent(pathname).replace(/^\/+/, '');
  const filePath = resolve(clientDir, relative);
  if (filePath !== clientDir && !filePath.startsWith(clientDir + sep)) return null;
  if (!existsSync(filePath)) return null;
  const body = readFileSync(filePath);
  return {
    status: 200,
    headers: { 'content-type': CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream' },
    body,
  };
}

async function toRequest(nodeRequest) {
  const url = new URL(nodeRequest.url ?? '/', `http://${nodeRequest.headers.host ?? `localhost:${port}`}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeRequest.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else headers.set(key, value);
  }
  const method = (nodeRequest.method ?? 'GET').toUpperCase();
  let body;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of nodeRequest) chunks.push(Buffer.from(chunk));
    if (chunks.length > 0) body = Buffer.concat(chunks);
  }
  return new Request(url, { method, headers, body });
}

const httpServer = createServer(async (nodeRequest, nodeResponse) => {
  try {
    const url = new URL(nodeRequest.url ?? '/', 'http://localhost');
    const staticResult = tryStatic((nodeRequest.method ?? 'GET').toUpperCase(), url.pathname);
    if (staticResult) {
      nodeResponse.writeHead(staticResult.status, staticResult.headers);
      nodeResponse.end(staticResult.body);
      return;
    }

    const request = await toRequest(nodeRequest);
    const response = await server.fetch(request);
    const responseHeaders = {};
    for (const [key, value] of response.headers.entries()) {
      if (key.toLowerCase() === 'set-cookie') continue;
      responseHeaders[key] = value;
    }
    const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    if (cookies.length > 0) responseHeaders['set-cookie'] = cookies;
    nodeResponse.writeHead(response.status, responseHeaders);
    const body = Buffer.from(await response.arrayBuffer());
    nodeResponse.end(body);
  } catch (error) {
    console.error('Request failed:', error instanceof Error ? error.message : String(error));
    if (!nodeResponse.headersSent) nodeResponse.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    nodeResponse.end('Internal server error');
  }
});

httpServer.listen(port, host, () => {
  console.log(`RecoverIQ server listening on http://${host}:${port}`);
});
