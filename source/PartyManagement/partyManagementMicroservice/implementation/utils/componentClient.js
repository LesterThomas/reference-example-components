'use strict';

const axios = require('axios');
const fs = require('fs');
const path = require('path');

/**
 * Lets the component call other APIs as itself. The Canvas creates a Keycloak client for every
 * component, and its credentials operator writes the client's id and secret to a Kubernetes Secret,
 * which the chart mounts at COMPONENT_CLIENT_DIR. The API that is called decides what the roles of
 * that client allow.
 *
 * Without COMPONENT_CLIENT_TOKEN_URL the component does not sign in, and its calls have no token.
 */
const TOKEN_URL = process.env.COMPONENT_CLIENT_TOKEN_URL;
const SECRET_DIR = process.env.COMPONENT_CLIENT_DIR || '/var/run/secrets/component-client';
const TIMEOUT_MS = 3000;
const RENEW_BEFORE_MS = 30000;
const RETRY_AFTER_MS = 5000;

let current; // { token: a promise of the Authorization header, until: when to sign in again }

async function signIn(entry) {
  let id, secret;
  try {
    // Read every time: the Secret can appear after the pod has started, and it can change
    [id, secret] = await Promise.all(['client_id', 'client_secret'].map(name => fs.promises.readFile(path.join(SECRET_DIR, name), 'utf8')));
  } catch (error) {
    throw new Error('the credentials of the component could not be read: ' + error.message);
  }
  let data;
  try {
    ({ data } = await axios.post(TOKEN_URL,
      new URLSearchParams({ grant_type: 'client_credentials', client_id: id.trim(), client_secret: secret.trim() }).toString(),
      { timeout: TIMEOUT_MS, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }));
  } catch (error) {
    // Never pass on the error itself, which holds the secret
    throw new Error('the component could not sign in at ' + TOKEN_URL + ': ' + error.message);
  }
  if (!data || !data.access_token) throw new Error('the component got no token from ' + TOKEN_URL);
  entry.until = Date.now() + (Number(data.expires_in) || 0) * 1000 - RENEW_BEFORE_MS;
  return 'Bearer ' + data.access_token;
}

/** The Authorization header with the component's own token. Throws if it cannot sign in. */
function authorization() {
  if (!TOKEN_URL) return Promise.reject(new Error('COMPONENT_CLIENT_TOKEN_URL is not set, so the component cannot sign in'));
  if (!current || Date.now() >= current.until) {
    const entry = { until: Infinity };
    entry.token = signIn(entry).catch(error => {
      entry.until = Date.now() + RETRY_AFTER_MS; // so that an outage does not delay every call
      throw error;
    });
    current = entry;
  }
  return current.token;
}

/**
 * Calls another component's API with the component's own token. If it cannot sign in, the call has
 * no token, and an API that checks tokens refuses it.
 * @param {Object} config - as for axios.request
 */
async function request(config) {
  if (!TOKEN_URL) return axios.request(config);
  let header;
  try {
    header = await authorization();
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
    if (current && await current.token.catch(() => null) === header) current = undefined;
    return send(await authorization());
  }
}

module.exports = { authorization, request };
