'use strict';

const jose = require('jose');

const {TError, TErrorEnum} = require('./errorUtils');

/**
 * Validates the access tokens that Keycloak issues, and reads the roles that they
 * grant on this component.
 */

// Only signatures made with the issuer's private key. This rules out "none" and shared secrets.
const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'];
const CLOCK_TOLERANCE_SECONDS = 5;

// Errors that say the token is at fault. Any other error means that it could not be checked.
const TOKEN_ERRORS = ['ERR_JWT_CLAIM_VALIDATION_FAILED', 'ERR_JWT_INVALID', 'ERR_JWS_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED', 'ERR_JWKS_NO_MATCHING_KEY', 'ERR_JOSE_ALG_NOT_ALLOWED',
  'ERR_JOSE_NOT_SUPPORTED'];

/**
 * @param {Object} config
 * @param {string[]} config.issuers - accepted values of the "iss" claim
 * @param {string} config.jwksUrl - where the issuer publishes its public keys
 * @param {string} config.audience - the value that the "aud" claim must contain. The component's own
 * service account needs none, because Keycloak leaves a client out of the audience of its own tokens
 * @param {string} config.clientId - the Keycloak client whose roles apply to this component
 */
function createTokenValidator({ issuers, jwksUrl, audience, clientId }) {
  const keys = jose.createRemoteJWKSet(new URL(jwksUrl));

  return async function validate(authorization) {
    if (!authorization) throw new TError(TErrorEnum.MISSING_CREDENTIALS, 'An access token is required');
    const match = /^Bearer +([^\s]+)$/i.exec(authorization);
    if (!match) throw new TError(TErrorEnum.INVALID_CREDENTIALS, 'The Authorization header must hold a Bearer token');

    let payload;
    try {
      ({ payload } = await jose.jwtVerify(match[1], keys, {
        issuer: issuers,
        algorithms: ALGORITHMS,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'sub']
      }));
    } catch (error) {
      if (error.code === 'ERR_JWT_EXPIRED') throw new TError(TErrorEnum.EXPIRED_CREDENTIALS, 'The access token has expired');
      if (TOKEN_ERRORS.includes(error.code)) {
        console.log('accessToken: token refused: ' + error.message);
        throw new TError(TErrorEnum.INVALID_CREDENTIALS, 'The access token is not valid for this component');
      }
      console.log('accessToken: could not check the token with the keys at ' + jwksUrl + ': ' + error.message);
      throw new TError(TErrorEnum.SERVICE_UNAVAILABLE, 'The access token could not be checked');
    }
    // The component itself: its client signed in with its secret, and not a person through that client
    const isComponent = payload.azp === clientId && payload.preferred_username === 'service-account-' + clientId.toLowerCase();
    if (!isComponent && ![].concat(payload.aud || []).includes(audience)) {
      console.log('accessToken: token refused: it is for another audience');
      throw new TError(TErrorEnum.INVALID_CREDENTIALS, 'The access token is not valid for this component');
    }
    // Keycloak signs ID tokens with the same keys, but they are not meant for calling APIs
    if (payload.typ === 'ID') throw new TError(TErrorEnum.INVALID_CREDENTIALS, 'An ID token is not an access token');

    const access = (payload.resource_access || {})[clientId] || {};
    return {
      subject: payload.sub,
      client: payload.azp,
      isComponent,
      roles: Array.isArray(access.roles) ? access.roles.filter(role => typeof role === 'string') : []
    };
  };
}

module.exports = { createTokenValidator };
