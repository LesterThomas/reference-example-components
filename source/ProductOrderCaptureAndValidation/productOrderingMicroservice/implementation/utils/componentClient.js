'use strict';

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const identityProvider = require('./identityProvider');

/**
 * Lets the component call other APIs as itself, with the client credentials grant of OAuth 2.0. The
 * Canvas registers a client for every component at the identity provider, and writes the client's id
 * and secret to a Kubernetes Secret, which the chart mounts at COMPONENT_CLIENT_DIR. The API that is
 * called decides what the roles of that client allow.
 *
 * The token endpoint is COMPONENT_CLIENT_TOKEN_URL, or else the one in the provider's discovery
 * document. Without either, the component does not sign in, and its calls have no token.
 *
 * Some providers need a scope that says which API the token is for. COMPONENT_CLIENT_SCOPES is a
 * JSON object with the scope for each API that the component calls, by the name of the dependency.
 * COMPONENT_CLIENT_SCOPE is the scope for all others, such as the component's own APIs.
 */
const TOKEN_URL = process.env.COMPONENT_CLIENT_TOKEN_URL;
const CONFIGURED = Boolean(TOKEN_URL) || identityProvider.isConfigured;
const SCOPE = process.env.COMPONENT_CLIENT_SCOPE || '';
const SCOPES = JSON.parse(process.env.COMPONENT_CLIENT_SCOPES || '{}');
const SECRET_DIR = process.env.COMPONENT_CLIENT_DIR || '/var/run/secrets/component-client';
const TIMEOUT_MS = 3000;
const RENEW_BEFORE_MS = 30000;
const RETRY_AFTER_MS = 5000;

const signedIn = new Map(); // by scope: { token: a promise of the Authorization header, until: when to sign in again }
const scopeOf = api => SCOPES[api] || SCOPE;

/** The client's id and secret. Read every time: the Secret can appear after the pod has started, and it can change. */
async function credentials() {
  try {
    const [id, secret] = await Promise.all(['client_id', 'client_secret'].map(name => fs.promises.readFile(path.join(SECRET_DIR, name), 'utf8')));
    return { id: id.trim(), secret: secret.trim() };
  } catch (error) {
    throw new Error('the credentials of the component could not be read: ' + error.message);
  }
}

/** Where to sign in, and whether the credentials go in the body or in a header. */
async function tokenEndpoint() {
  if (TOKEN_URL) return { url: TOKEN_URL, inBody: true };
  const { token_endpoint: url, token_endpoint_auth_methods_supported: methods } = await identityProvider.discover();
  return { url, inBody: (methods || []).includes('client_secret_post') }; // without a list, only the header is sure to work
}

async function signIn(entry, scope) {
  const { id, secret } = await credentials();
  const { url, inBody } = await tokenEndpoint();
  const form = new URLSearchParams({ grant_type: 'client_credentials' });
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (scope) form.set('scope', scope);
  if (inBody) {
    form.set('client_id', id);
    form.set('client_secret', secret);
  } else {
    // RFC 6749 section 2.3.1: form-encoded first
    const encode = value => new URLSearchParams({ v: value }).toString().slice(2);
    headers.Authorization = 'Basic ' + Buffer.from(encode(id) + ':' + encode(secret)).toString('base64');
  }
  let data;
  try {
    ({ data } = await axios.post(url, form.toString(), { timeout: TIMEOUT_MS, headers }));
  } catch (error) {
    // Never pass on the error itself, which holds the secret. The code says what was wrong, such as invalid_scope
    const code = error.response && error.response.data && error.response.data.error;
    throw new Error('the component could not sign in at ' + url + ': ' + error.message + (typeof code === 'string' ? ' (' + code + ')' : ''));
  }
  if (!data || !data.access_token) throw new Error('the component got no token from ' + url);
  entry.until = Date.now() + (Number(data.expires_in) || 0) * 1000 - RENEW_BEFORE_MS;
  return 'Bearer ' + data.access_token;
}

/**
 * The Authorization header with the component's own token. Throws if it cannot sign in.
 * @param {string} [api] - which API it is for, as in COMPONENT_CLIENT_SCOPES
 */
function authorization(api) {
  if (!CONFIGURED) return Promise.reject(new Error('there is no token endpoint, so the component cannot sign in'));
  const scope = scopeOf(api);
  const current = signedIn.get(scope);
  if (current && Date.now() < current.until) return current.token;

  const entry = { until: Infinity };
  entry.token = signIn(entry, scope).catch(error => {
    entry.until = Date.now() + RETRY_AFTER_MS; // so that an outage does not delay every call
    throw error;
  });
  signedIn.set(scope, entry);
  return entry.token;
}

/**
 * Calls another component's API with the component's own token. If it cannot sign in, the call has
 * no token, and an API that checks tokens refuses it.
 * @param {Object} config - as for axios.request
 * @param {string} [api] - which API it calls, as in COMPONENT_CLIENT_SCOPES
 */
async function request(config, api) {
  if (!CONFIGURED) return axios.request(config);
  let header;
  try {
    header = await authorization(api);
  } catch (error) {
    console.log('utils/componentClient/request :: calling without a token: ' + error.message);
    return axios.request(config);
  }
  const send = value => axios.request({ ...config, headers: { ...config.headers, Authorization: value } });
  try {
    return await send(header);
  } catch (error) {
    if (!error.response || error.response.status !== 401) throw error;
    // The token may be older than a role that the client was given since. A new one has that role.
    const current = signedIn.get(scopeOf(api));
    if (current && await current.token.catch(() => null) === header) signedIn.delete(scopeOf(api));
    return send(await authorization(api));
  }
}

module.exports = { authorization, credentials, request };
