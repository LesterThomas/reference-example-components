'use strict';

const axios = require('axios');

/**
 * Reads where the identity provider has its keys and its token endpoint, and which name it signs
 * its tokens with, from its OpenID Connect discovery document. Every OpenID Connect provider
 * publishes one: https://openid.net/specs/openid-connect-discovery-1_0.html
 */
const DISCOVERY_URL = process.env.OIDC_DISCOVERY_URL;
const TIMEOUT_MS = 3000;
const RETRY_AFTER_MS = 5000;

let current; // { document: a promise, until: when to try again }

async function read() {
  let data;
  try {
    ({ data } = await axios.get(DISCOVERY_URL, { timeout: TIMEOUT_MS }));
  } catch (error) {
    throw new Error('the identity provider could not be read at ' + DISCOVERY_URL + ': ' + error.message);
  }
  if (!data || !data.issuer || !data.jwks_uri || !data.token_endpoint) {
    throw new Error('there is no OpenID Connect discovery document at ' + DISCOVERY_URL);
  }
  return data;
}

/** The discovery document. It is read once. Throws if it cannot be read, and then tries again later. */
function discover() {
  if (!DISCOVERY_URL) return Promise.reject(new Error('OIDC_DISCOVERY_URL is not set'));
  if (!current || Date.now() >= current.until) {
    const entry = { until: Infinity };
    entry.document = read().catch(error => {
      entry.until = Date.now() + RETRY_AFTER_MS; // so that an outage does not delay every call
      throw error;
    });
    current = entry;
  }
  return current.document;
}

module.exports = { discover, isConfigured: Boolean(DISCOVERY_URL) };
