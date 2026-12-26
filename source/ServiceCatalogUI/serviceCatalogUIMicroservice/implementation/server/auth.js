import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { accessOf, createSetReader } from './access.js';

// Sign-in with Keycloak: OpenID Connect authorization code flow with PKCE. The tokens stay in
// this server's memory. The browser only holds a cookie with a random session id.
const SESSION_COOKIE = 'svcatui_session';
const LOGIN_COOKIE = 'svcatui_login';
const LOGIN_MS = 10 * 60 * 1000;
const MAX_LOGINS = 1000;
const REFRESH_BEFORE_MS = 30 * 1000;
const TIMEOUT_MS = 10000;

const random = () => crypto.randomBytes(32).toString('base64url');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('base64url');

export class AuthError extends Error {
  constructor(status, reason, message) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

function cookiesOf(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map((part) => {
    const at = part.indexOf('=');
    return [part.slice(0, at).trim(), part.slice(at + 1).trim()];
  }));
}

function claimsOf(token) {
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  if (!claims || typeof claims !== 'object') throw new Error('the token has no claims');
  return claims;
}

/**
 * @param {string} issuer - the realm as browsers reach it, and the "iss" of its tokens
 * @param {string} internalUrl - the realm as this server reaches it, if that differs
 * @param {string} publicUrl - where browsers reach this interface, without the base path
 * @param {string} componentClientId - the Keycloak client that holds the component's roles
 * @param {string} permissionsUrl - the permission sets, readable without a token
 */
export function createAuth({
  issuer, internalUrl, clientId, clientSecret, publicUrl, prefix = '', componentClientId, administratorRole, permissionsUrl, types,
}) {
  const realm = issuer.replace(/\/+$/, '');
  const backChannel = (internalUrl || realm).replace(/\/+$/, '');
  const home = `${new URL(publicUrl).origin}${prefix}`;
  const redirectUri = `${home}/auth/callback`;
  const secure = home.startsWith('https:') ? '; Secure' : '';
  const readSets = createSetReader(permissionsUrl);
  const logins = new Map();
  const sessions = new Map();

  const cookie = (name, value, maxAge) => `${name}=${value}; Path=${prefix}/; HttpOnly; SameSite=Lax${secure}${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;

  function redirect(res, location, cookies = []) {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Set-Cookie': cookies });
    res.end();
  }

  /** Calls Keycloak's token endpoint. The Host header makes Keycloak issue tokens for the public address. */
  function tokenRequest(fields) {
    const body = new URLSearchParams({ client_id: clientId, ...(clientSecret && { client_secret: clientSecret }), ...fields }).toString();
    const url = new URL(`${backChannel}/protocol/openid-connect/token`);
    return new Promise((resolve, reject) => {
      const req = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'POST', agent: false,
        headers: { Host: new URL(realm).host, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => {
          let answer;
          try { answer = JSON.parse(text); } catch { answer = {}; }
          if (res.statusCode === 200 && answer.access_token) return resolve(answer);
          return reject(Object.assign(new Error(`${res.statusCode} ${answer.error || ''} ${answer.error_description || ''}`), { refused: [400, 401].includes(res.statusCode) }));
        });
      });
      req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(body);
    });
  }

  function keepTokens(session, answer) {
    const now = Date.now();
    session.accessToken = answer.access_token;
    session.refreshToken = answer.refresh_token;
    session.idToken = answer.id_token || session.idToken;
    session.accessExpires = now + answer.expires_in * 1000;
    session.expires = now + (answer.refresh_expires_in || answer.expires_in) * 1000;
    const roles = claimsOf(answer.access_token).resource_access?.[componentClientId]?.roles;
    session.roles = Array.isArray(roles) ? roles : [];
  }

  function login(req, res, query) {
    const now = Date.now();
    for (const [key, pending] of logins) if (pending.expires < now || logins.size >= MAX_LOGINS) logins.delete(key);
    const [key, state, nonce, verifier] = [random(), random(), random(), random()];
    const page = query.get('return') || '';
    logins.set(key, { state, nonce, verifier, page: page.startsWith('#/') ? page : '', expires: now + LOGIN_MS });
    redirect(res, `${realm}/protocol/openid-connect/auth?${new URLSearchParams({
      response_type: 'code', scope: 'openid', client_id: clientId, redirect_uri: redirectUri, state, nonce,
      code_challenge: sha256(verifier), code_challenge_method: 'S256',
    })}`, [cookie(LOGIN_COOKIE, key, LOGIN_MS / 1000)]);
  }

  async function callback(req, res, query) {
    const key = cookiesOf(req)[LOGIN_COOKIE];
    const pending = logins.get(key);
    logins.delete(key);
    try {
      if (!pending || pending.expires < Date.now()) throw new Error('no sign-in was started in this browser, or it took too long');
      if (query.get('state') !== pending.state) throw new Error('the state does not match');
      if (!query.get('code')) throw new Error(`Keycloak answered ${query.get('error')}`);
      const answer = await tokenRequest({
        grant_type: 'authorization_code', code: query.get('code'), redirect_uri: redirectUri, code_verifier: pending.verifier,
      });
      // The token came straight from Keycloak, so its claims are checked and not its signature.
      // The component checks the signature of the access token on every request.
      const id = claimsOf(answer.id_token);
      if (id.iss !== realm) throw new Error(`the token was issued by ${id.iss} and not ${realm}`);
      if (![].concat(id.aud).includes(clientId) || id.nonce !== pending.nonce) throw new Error('the token is for another sign-in');

      const session = { name: id.name || id.preferred_username || id.sub };
      keepTokens(session, answer);
      const now = Date.now();
      for (const [old, { expires }] of sessions) if (expires < now) sessions.delete(old);
      sessions.delete(cookiesOf(req)[SESSION_COOKIE]);
      const sessionId = random();
      sessions.set(sessionId, session);
      redirect(res, `${home}/${pending.page}`, [cookie(SESSION_COOKIE, sessionId), cookie(LOGIN_COOKIE, '', 0)]);
    } catch (error) {
      console.error(`Sign-in failed: ${error.message}`);
      redirect(res, `${home}/?signin=failed`, [cookie(LOGIN_COOKIE, '', 0)]);
    }
  }

  function logout(req, res) {
    const key = cookiesOf(req)[SESSION_COOKIE];
    const session = sessions.get(key);
    sessions.delete(key);
    const url = session ? `${realm}/protocol/openid-connect/logout?${new URLSearchParams({
      client_id: clientId, id_token_hint: session.idToken, post_logout_redirect_uri: `${home}/`,
    })}` : `${home}/`;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': cookie(SESSION_COOKIE, '', 0) });
    res.end(JSON.stringify({ url }));
  }

  async function refresh(key, session) {
    try {
      keepTokens(session, await tokenRequest({ grant_type: 'refresh_token', refresh_token: session.refreshToken }));
    } catch (error) {
      if (!error.refused) {
        console.error(`Keycloak could not be reached: ${error.message}`);
        throw new AuthError(502, 'Sign-in service unreachable', 'The sign-in service could not be reached.');
      }
      sessions.delete(key); // signed out in Keycloak, or idle for too long
    }
  }

  return {
    home,

    /** Answers /auth/... and returns false for anything else. */
    async handle(req, res, pathname, query) {
      if (pathname === '/auth/login' && req.method === 'GET') login(req, res, query);
      else if (pathname === '/auth/callback' && req.method === 'GET') await callback(req, res, query);
      else if (pathname === '/auth/logout' && req.method === 'POST') logout(req, res);
      else return false;
      return true;
    },

    /** The session of a request with a token that is still valid, or null. */
    async session(req) {
      const key = cookiesOf(req)[SESSION_COOKIE];
      const session = sessions.get(key);
      if (!session) return null;
      if (session.accessExpires - Date.now() < REFRESH_BEFORE_MS) {
        session.refreshing ??= refresh(key, session).finally(() => { session.refreshing = null; });
        await session.refreshing;
      }
      return sessions.get(key) || null;
    },

    async accessOf(session) {
      let sets;
      try {
        sets = await readSets();
      } catch (error) {
        console.error(`The permission sets could not be read from ${permissionsUrl}: ${error.message}`);
        throw new AuthError(503, 'Permissions unavailable',
          'The permissions of your role could not be read. The component must be installed with its access checks on.');
      }
      return accessOf(session.roles, sets, types, administratorRole);
    },
  };
}
