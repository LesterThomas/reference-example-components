'use strict';

const jose = require('jose');

const identityProvider = require('./identityProvider');
const {TError, TErrorEnum} = require('./errorUtils');

/**
 * Validates the access tokens that an OpenID Connect provider issues, and reads the roles that
 * they grant on this component. Everything that differs between providers is configuration.
 */

// Only signatures made with the issuer's private key. This rules out "none" and shared secrets.
const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'];
const CLOCK_TOLERANCE_SECONDS = 5;

// Errors that say the token is at fault. Any other error means that it could not be checked.
const TOKEN_ERRORS = ['ERR_JWT_CLAIM_VALIDATION_FAILED', 'ERR_JWT_INVALID', 'ERR_JWS_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED', 'ERR_JWKS_NO_MATCHING_KEY', 'ERR_JOSE_ALG_NOT_ALLOWED',
  'ERR_JOSE_NOT_SUPPORTED'];

/**
 * OpenID Connect does not say which claim holds the roles, so its name is configured. It is the
 * name of a claim, or a path with dots into nested claims. {clientId} stands for the client's id.
 */
function rolesIn(payload, rolesClaim, clientId) {
  const own = (value, name) => value && Object.prototype.hasOwnProperty.call(value, name) ? value[name] : undefined;
  // The name first, because it can have dots itself, such as https://example.com/roles
  const roles = own(payload, rolesClaim) ||
    rolesClaim.split('.').reduce((value, name) => own(value, name.replace('{clientId}', clientId)), payload);
  return (Array.isArray(roles) ? roles : [roles]).filter(role => typeof role === 'string');
}

/**
 * @param {Object} config
 * @param {string[]} config.issuers - accepted values of the "iss" claim. The issuer that the
 *   discovery document names is accepted too
 * @param {string} [config.jwksUrl] - where the issuer publishes its public keys. Without it, the
 *   discovery document says where they are
 * @param {string} config.audience - the value that the "aud" claim must contain
 * @param {string} config.clientId - the value of {clientId} in rolesClaim
 * @param {string} config.rolesClaim - where the token has the roles, see rolesIn
 * @param {Function} [config.isOwnToken] - says whether a valid token belongs to the component
 *   itself, which then needs no audience, because some providers leave a client out of the audience
 *   of its own tokens
 */
function createTokenValidator({ issuers, jwksUrl, audience, clientId, rolesClaim, isOwnToken }) {
  const keySet = url => ({ url, keys: jose.createRemoteJWKSet(new URL(url)) });
  let known = jwksUrl && { ...keySet(jwksUrl), issuers };

  async function provider() {
    if (!known) {
      const { issuer, jwks_uri: url } = await identityProvider.discover();
      known = { ...keySet(url), issuers: [...issuers, issuer] };
    }
    return known;
  }

  return async function validate(authorization) {
    if (!authorization) throw new TError(TErrorEnum.MISSING_CREDENTIALS, 'An access token is required');
    const match = /^Bearer +([^\s]+)$/i.exec(authorization);
    if (!match) throw new TError(TErrorEnum.INVALID_CREDENTIALS, 'The Authorization header must hold a Bearer token');

    let payload, source;
    try {
      source = await provider();
      ({ payload } = await jose.jwtVerify(match[1], source.keys, {
        issuer: source.issuers,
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
      console.log('accessToken: could not check the token' + (source ? ' with the keys at ' + source.url : '') + ': ' + error.message);
      throw new TError(TErrorEnum.SERVICE_UNAVAILABLE, 'The access token could not be checked');
    }
    // Only azp is in OpenID Connect, and client_id in RFC 9068. The others are common
    const client = payload.azp || payload.client_id || payload.appid || payload.cid;
    const isComponent = async () => Boolean(isOwnToken) && isOwnToken(payload, client);

    if (![].concat(payload.aud || []).includes(audience) && !await isComponent()) {
      console.log('accessToken: token refused: it is for another audience');
      throw new TError(TErrorEnum.INVALID_CREDENTIALS, 'The access token is not valid for this component');
    }
    // An ID token has the same signature, but is not meant for calling APIs. The audience refuses
    // most of them. Only ID tokens have these hashes, and some providers also set typ
    if (payload.typ === 'ID' || payload.at_hash || payload.c_hash) {
      throw new TError(TErrorEnum.INVALID_CREDENTIALS, 'An ID token is not an access token');
    }
    return { subject: payload.sub, client, isComponent, roles: rolesIn(payload, rolesClaim, clientId) };
  };
}

module.exports = { createTokenValidator };
