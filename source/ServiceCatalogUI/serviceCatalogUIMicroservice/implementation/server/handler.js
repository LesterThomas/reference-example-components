import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { AuthError } from './auth.js';

// Only these resources are reachable through the UI. Everything else the services
// expose, such as /hub, stays private to the cluster.
const RESOURCES = {
  catalog: ['serviceCatalog', 'serviceCategory', 'serviceCandidate', 'serviceSpecification', 'importJob', 'exportJob'],
  quality: ['serviceLevelObjective', 'serviceLevelSpecification'],
  permissions: ['permissionSpecificationSet'],
};
export const RESOURCE_TYPES = Object.values(RESOURCES).flat();
const HAS_API_DOCS = ['catalog', 'quality'];
const COLLECTION_METHODS = ['GET', 'POST'];
const ITEM_METHODS = ['GET', 'PATCH', 'DELETE'];

const FORWARDED_REQUEST_HEADERS = ['authorization', 'content-type', 'content-length', 'accept', 'traceparent', 'tracestate'];
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'content-length', 'www-authenticate', 'x-total-count', 'x-result-count'];

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

function sendError(res, status, reason, message, headers) {
  sendJson(res, status, { code: String(status), reason, message }, headers);
}

/** Refuses a request that the person's roles do not allow, and returns their session. */
async function authorize(auth, req, route) {
  const session = await auth.session(req);
  if (!session) throw new AuthError(401, 'Not signed in', 'You are not signed in.');
  if (route.type) {
    const level = (await auth.accessOf(session))[route.type];
    if (!level || (req.method !== 'GET' && level !== 'ReadWrite')) {
      throw new AuthError(403, 'Access denied', 'Your role does not allow this.');
    }
  }
  return session;
}

/** Maps /api/<service>/<resource>[/<id>] to an upstream path, or says why it cannot. */
export function resolveApiPath(pathname, method) {
  const [service, resource, rawId, ...rest] = pathname.replace(/^\/api\//, '').split('/');
  if (!Object.hasOwn(RESOURCES, service) || rest.length) return { status: 404 };

  if (resource === 'api-docs' && rawId === undefined && HAS_API_DOCS.includes(service)) {
    return method === 'GET' ? { service, path: '/api-docs' } : { status: 405, allow: ['GET'] };
  }
  if (!RESOURCES[service].includes(resource)) return { status: 404 };

  if (rawId === undefined) {
    return COLLECTION_METHODS.includes(method)
      ? { service, type: resource, path: `/${resource}` }
      : { status: 405, allow: COLLECTION_METHODS };
  }
  let id;
  try { id = decodeURIComponent(rawId); } catch { return { status: 400 }; }
  if (!id || id === '.' || id === '..' || /[/\\]/.test(id)) return { status: 400 };
  return ITEM_METHODS.includes(method)
    ? { service, type: resource, path: `/${resource}/${encodeURIComponent(id)}` }
    : { status: 405, allow: ITEM_METHODS };
}

function proxy(req, res, target, timeoutMs, accessToken) {
  const headers = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  // One connection per request: the services restart often enough in a sandbox that a
  // pooled connection can be stale.
  const upstream = (target.protocol === 'https:' ? https : http).request(
    target, { method: req.method, headers, agent: false }, (reply) => {
      const out = { 'Cache-Control': 'no-store', ...SECURITY_HEADERS };
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        if (reply.headers[name] !== undefined) out[name] = reply.headers[name];
      }
      res.writeHead(reply.statusCode, out);
      reply.on('error', () => res.destroy());
      reply.pipe(res);
    });
  upstream.setTimeout(timeoutMs, () => upstream.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
  upstream.on('error', (err) => {
    console.error(`${req.method} ${target.pathname} failed: ${err.code || err.message}`);
    if (res.headersSent) return res.destroy();
    if (err.code === 'ETIMEDOUT') return sendError(res, 504, 'Gateway timeout', 'The component did not answer in time.');
    if (err.code === 'ECONNRESET') {
      return sendError(res, 502, 'Connection lost', 'The component closed the connection before it answered.');
    }
    return sendError(res, 502, 'Component unreachable', 'The component could not be reached.');
  });
  res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
  req.pipe(upstream);
}

function serveStatic(res, staticDir, pathname, head) {
  let relative;
  try { relative = decodeURIComponent(pathname); } catch { return sendError(res, 400, 'Bad request', 'Malformed path.'); }
  const file = path.join(staticDir, relative === '/' ? 'index.html' : relative);
  if (relative.includes('\0') || !file.startsWith(staticDir + path.sep)) {
    return sendError(res, 404, 'Not found', 'No such page.');
  }
  fs.readFile(file, (err, data) => {
    if (err) return sendError(res, 404, 'Not found', 'No such page.');
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream',
      'Content-Length': data.length,
      // Vite puts a content hash in the name of every file under assets/.
      'Cache-Control': relative.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...SECURITY_HEADERS,
    });
    res.end(head ? undefined : data);
  });
}

export function createHandler({ upstreams, component, staticDir, basePath = '', timeoutMs = 15000, auth }) {
  const base = basePath.replace(/^\/*|\/*$/g, '');
  const prefix = base ? `/${base}` : '';

  async function handle(req, res) {
    const [target, search = ''] = req.url.split('?');
    let pathname = target;
    if (pathname === '/healthz') return sendJson(res, 200, { status: 'ok' });

    if (prefix) {
      if (pathname === prefix) {
        res.writeHead(308, { Location: `${prefix}/` });
        return res.end();
      }
      if (!pathname.startsWith(`${prefix}/`)) return sendError(res, 404, 'Not found', 'No such page.');
      pathname = pathname.slice(prefix.length);
    }

    if (pathname.startsWith('/api/')) {
      const route = resolveApiPath(pathname, req.method);
      if (route.status === 405) return sendError(res, 405, 'Method not allowed', 'Not supported here.', { Allow: route.allow.join(', ') });
      if (route.status) return sendError(res, route.status, 'Not found', 'No such resource.');
      // Browsers only send JSON cross-site after a CORS preflight, which this server never
      // approves. Refusing other types keeps another site from posting a form through here.
      if (['POST', 'PATCH'].includes(req.method) && !/^application\/json\b/i.test(req.headers['content-type'] || '')) {
        return sendError(res, 415, 'Unsupported media type', 'Send application/json.');
      }
      const session = auth && await authorize(auth, req, route);
      return proxy(req, res, new URL(upstreams[route.service].replace(/\/+$/, '') + route.path), timeoutMs, session?.accessToken);
    }

    if (auth && await auth.handle(req, res, pathname, new URLSearchParams(search))) return undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendError(res, 405, 'Method not allowed', 'Not supported here.', { Allow: 'GET, HEAD' });
    }
    if (pathname === '/config.json') {
      if (!auth) return sendJson(res, 200, { component });
      const session = await auth.session(req);
      return sendJson(res, 200, {
        component,
        signIn: `${auth.home}/auth/login`,
        ...(session && { user: { name: session.name, access: await auth.accessOf(session) } }),
      });
    }
    return serveStatic(res, staticDir, pathname, req.method === 'HEAD');
  }

  return (req, res) => {
    handle(req, res).catch((error) => {
      if (!(error instanceof AuthError)) {
        console.error(error);
        if (res.headersSent) return res.destroy();
        return sendError(res, 500, 'Internal error', 'The interface could not handle the request.');
      }
      return sendError(res, error.status, error.reason, error.message);
    });
  };
}
