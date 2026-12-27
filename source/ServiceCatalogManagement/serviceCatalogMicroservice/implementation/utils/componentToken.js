'use strict';

const axios = require('axios');

/**
 * Signs in to Keycloak as the component itself, for work that no caller is there for: deciding
 * which listeners may receive an event. It uses the client that the Canvas creates for the
 * component. Requests from callers never use this, but the caller's own token.
 */
const TIMEOUT_MS = 3000;
const RENEW_BEFORE_MS = 30000;

/**
 * @param {string} config.tokenUrl - the token endpoint
 * @param {string} config.clientId - the component's own client
 * @param {string} [config.clientSecret]
 * @returns a function that gives an Authorization header, or throws
 */
function createComponentToken({ tokenUrl, clientId, clientSecret }) {
  let header, renewAt = 0;

  return async function authorization() {
    if (!clientSecret) throw new Error('the component has no client secret');
    if (Date.now() < renewAt) return header;
    let data;
    try {
      ({ data } = await axios.post(tokenUrl,
        new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString(),
        { timeout: TIMEOUT_MS, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }));
    } catch (error) {
      // Never pass on the error itself, which holds the secret
      throw new Error('could not sign in at ' + tokenUrl + ': ' + error.message);
    }
    if (!data || !data.access_token) throw new Error('no token from ' + tokenUrl);
    header = 'Bearer ' + data.access_token;
    renewAt = Date.now() + (Number(data.expires_in) || 0) * 1000 - RENEW_BEFORE_MS;
    return header;
  };
}

module.exports = { createComponentToken };
