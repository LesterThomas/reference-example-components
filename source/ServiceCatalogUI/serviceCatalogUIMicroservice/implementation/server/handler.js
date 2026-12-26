import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { AuthError } from './auth.js';
import { span } from './log.js';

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

const MAX_BODY = 5 * 1024 * 1024;
const MAX_LOGGED_ANSWER = 4096;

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
async function authorize(auth, req, route, target) {
  // The service level API does not check tokens, so its requests always need a current one.
  const session = await auth.session(req, { mayBeExpired: route.service !== 'quality' });
  if (!session) throw new AuthError(401, 'Not signed in', 'You are not signed in.');
  if (route.type) {
    const level = (await auth.accessOf(session))[route.type];
    if (!level || (req.method !== 'GET' && level !== 'ReadWrite')) {
      session.log.add({
        to: 'component', method: req.method, path: target.pathname, result: 'Not sent', rejected: true,
        text: 'The interface stopped this call before it reached the component, because your role does not allow it.',
      });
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

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new AuthError(413, 'Too large', 'The request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The component's own explanation of an error, from the start of its answer. */
function reasonIn(text) {
  try {
    const { message, reason } = JSON.parse(text);
    return String(message || reason || '').slice(0, 300);
  } catch { return ''; }
}

/** Records a call to the component, and what became of the token that went with it. */
function logCall({ auth, session, route, method, target, started, token, left, status, answer, failure }) {
  if (!session) return;
  const age = left > 0 ? `valid for another ${span(left)}` : `which expired ${span(-left)} ago`;
  let text = `Sent with token ${token}, ${age}.`;
  if (failure) text = `${failure} ${text}`;
  else if (status >= 400) text = `The component ${status < 500 ? 'rejected the call' : 'failed'}: ${reasonIn(answer).replace(/\.$/, '') || `status ${status}`}. ${text}`;
  else if (route.type && auth.accepted(session, left)) {
    text += ' The component accepted it anyway, so it is not checking tokens. The interface renews them early again.';
  }
  session.log.add({ to: 'component', method, path: target.pathname, status, result: failure && 'No answer', started, rejected: Boolean(failure) || status >= 400, text });
}

/** Forwards a request to the component. A person's request is sent again if only its token had expired. */
function proxy(req, res, { target, timeoutMs, auth, session, route, body }) {
  const headers = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  let upstream;
  res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });

  function send(mayRetry) {
    const sent = { auth, session, route, method: req.method, target, started: Date.now() };
    const accessToken = session?.accessToken;
    if (session) {
      Object.assign(sent, { token: session.token, left: session.accessExpires - Date.now() });
      headers.authorization = `Bearer ${accessToken}`;
      if (body.length) headers['content-length'] = body.length;
    }

    async function answer(reply) {
      if (reply.statusCode === 401 && session && mayRetry) {
        const text = Buffer.concat(await reply.toArray());
        logCall({ ...sent, status: 401, answer: text });
        if (await auth.renewAfter(session, accessToken)) return send(false);
        if (session.ended) return sendError(res, 401, 'Not signed in', 'Your sign-in has ended.');
        res.writeHead(401, headersOf(reply));
        return res.end(text);
      }
      const parts = [];
      let size = 0;
      if (reply.statusCode >= 400) {
        reply.on('data', (chunk) => { if (size < MAX_LOGGED_ANSWER) { parts.push(chunk); size += chunk.length; } });
      }
      reply.on('end', () => logCall({ ...sent, status: reply.statusCode, answer: Buffer.concat(parts) }));
      res.writeHead(reply.statusCode, headersOf(reply));
      reply.on('error', () => res.destroy());
      return reply.pipe(res);
    }

    // One connection per request: the services restart often enough in a sandbox that a
    // pooled connection can be stale.
    upstream = (target.protocol === 'https:' ? https : http).request(
      target, { method: req.method, headers, agent: false }, (reply) => {
        answer(reply).catch((error) => {
          if (res.headersSent) return res.destroy();
          if (error instanceof AuthError) return sendError(res, error.status, error.reason, error.message);
          return sendError(res, 502, 'Connection lost', 'The component closed the connection before it answered.');
        });
      });
    upstream.setTimeout(timeoutMs, () => upstream.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    upstream.on('error', (err) => {
      console.error(`${req.method} ${target.pathname} failed: ${err.code || err.message}`);
      const [status, reason, message] = {
        ETIMEDOUT: [504, 'Gateway timeout', 'The component did not answer in time.'],
        ECONNRESET: [502, 'Connection lost', 'The component closed the connection before it answered.'],
      }[err.code] || [502, 'Component unreachable', 'The component could not be reached.'];
      logCall({ ...sent, failure: res.destroyed ? 'The browser cancelled the call.' : message });
      if (res.headersSent) return res.destroy();
      return sendError(res, status, reason, message);
    });
    if (session) upstream.end(body);
    else req.pipe(upstream);
  }
  send(Boolean(session));
}

function headersOf(reply) {
  const out = { 'Cache-Control': 'no-store', ...SECURITY_HEADERS };
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    if (reply.headers[name] !== undefined) out[name] = reply.headers[name];
  }
  return out;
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
      const call = { target: new URL(upstreams[route.service].replace(/\/+$/, '') + route.path), timeoutMs, auth, route };
      if (auth) {
        call.session = await authorize(auth, req, route, call.target);
        call.body = await readBody(req);
      }
      return proxy(req, res, call);
    }

    if (auth && await auth.handle(req, res, pathname, new URLSearchParams(search))) return undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendError(res, 405, 'Method not allowed', 'Not supported here.', { Allow: 'GET, HEAD' });
    }
    if (pathname === '/config.json') {
      if (!auth) return sendJson(res, 200, { component });
      const session = await auth.session(req, { mayBeExpired: true });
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
