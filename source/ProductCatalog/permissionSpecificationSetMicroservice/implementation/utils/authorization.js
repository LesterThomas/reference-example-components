'use strict';

const mongoUtils = require('./mongoUtils');
const {createTokenValidator} = require('./accessToken');
const {TError, TErrorEnum, sendError} = require('./errorUtils');

/**
 * Role-based access to the TMF672 API, which holds what every role of the component may do.
 *
 * AUTHORIZATION_MODE is "off" (the default), "log", which records what enforcing would do
 * without refusing anything, or "enforce".
 *
 * Reading permission sets needs a permission with the function PermissionSpecificationSet and
 * the action Read, and changing them needs ReadWrite. The role in AUTHORIZATION_ADMIN_ROLE
 * always has ReadWrite, so that somebody can create the first permission set.
 */
const RESOURCE = 'PermissionSpecificationSet';
const MODES = ['off', 'log', 'enforce'];
const mode = process.env.AUTHORIZATION_MODE || 'off';
if (!MODES.includes(mode)) throw new Error('AUTHORIZATION_MODE must be one of ' + MODES.join(', '));

const enforcing = mode === 'enforce';
const adminRole = process.env.AUTHORIZATION_ADMIN_ROLE;
let validateToken;

if (mode !== 'off') {
  const required = name => {
    if (!process.env[name]) throw new Error(name + ' is required when AUTHORIZATION_MODE is ' + mode);
    return process.env[name];
  };
  const clientId = process.env.AUTHORIZATION_CLIENT_ID || required('COMPONENT_NAME');
  validateToken = createTokenValidator({
    issuers: required('AUTHORIZATION_ISSUER').split(',').map(issuer => issuer.trim()).filter(Boolean),
    jwksUrl: required('AUTHORIZATION_JWKS_URL'),
    audience: process.env.AUTHORIZATION_AUDIENCE || clientId,
    clientId
  });
}
console.log('authorization: mode is ' + mode);

const pathOf = req => req.originalUrl.split('?')[0];

/**
 * The only requests that need no token. Everything else does, whether or not a route matches it.
 *  - The API description and its pages.
 *  - Registering a listener, because the Canvas registers one without a token. eventContent
 *    limits what the listeners receive.
 *  - The listener operations, which accept events and do nothing with them.
 */
function isOpen(req, basePath) {
  const path = pathOf(req);
  if (req.method === 'OPTIONS') return true;
  if (req.method === 'GET' || req.method === 'HEAD') {
    return [basePath, basePath + '/', '/api-docs', '/docs'].includes(path) || path.startsWith('/docs/');
  }
  return req.method === 'POST' && (path === basePath + '/hub' || path.startsWith(basePath + '/listener/'));
}

/** Whether a stored permission allows the action on permission sets. */
function allows(permission, write) {
  if (permission.function !== RESOURCE) return false;
  const action = String(permission.action || '').toLowerCase();
  if (action !== 'readwrite' && (write || action !== 'read')) return false;
  // Permission sets cannot be limited, so a permission with a limit must not be read as one without
  return (permission.specificationCharacteristic || []).length === 0;
}

async function authorize(req) {
  const caller = await validateToken(req.headers.authorization);
  req.caller = caller;
  if (adminRole && caller.roles.includes(adminRole)) return;

  let sets;
  try {
    const db = await mongoUtils.connect();
    sets = await db.collection(RESOURCE).find({
      $or: [{ involvementRole: { $in: caller.roles } }, { name: { $in: caller.roles } }]
    }).toArray();
  } catch (error) {
    console.error('authorization: could not read the permission sets: ' + error);
    throw new TError(TErrorEnum.SERVICE_UNAVAILABLE, 'The permissions of the role could not be read');
  }
  const write = req.method !== 'GET' && req.method !== 'HEAD';
  const permitted = sets.filter(set => caller.roles.includes(set.involvementRole || set.name))
    .some(set => (set.permissionSpecification || []).some(permission => allows(permission, write)));
  if (!permitted) throw new TError(TErrorEnum.ACCESS_DENIED, 'Your roles do not allow this operation');
}

/** Middleware for the public port. It must come before everything that reads or changes data. */
function middleware(basePath) {
  return (req, res, next) => {
    if (mode === 'off' || isOpen(req, basePath)) return next();

    authorize(req).then(() => {
      log(req, 'allowed');
      next();
    }, error => {
      if (!(error instanceof TError)) {
        console.error('authorization: error=' + error);
        error = new TError(TErrorEnum.INTERNAL_SERVER_ERROR, 'The request could not be authorized');
      }
      log(req, 'refused with ' + error.status + ' (' + error.message + ')');
      if (!enforcing) return next();
      if (error.status === 401) {
        res.setHeader('WWW-Authenticate', 'Bearer' + (req.headers.authorization ? ' error="invalid_token"' : ''));
      }
      sendError(res, error);
    });
  };
}

/** Middleware for the internal port, which can only read permission sets. */
function internalOnly(basePath) {
  const collection = basePath + '/permissionSpecificationSet';
  return (req, res, next) => {
    const path = pathOf(req);
    if (req.method === 'GET' && (path === collection || path.startsWith(collection + '/'))) return next();
    sendError(res, new TError(TErrorEnum.RESOURCE_NOT_FOUND, 'This port can only read permission sets'));
  };
}

// Never logs the token, or the query, which can hold data
function log(req, outcome) {
  const { client, subject, roles } = req.caller || { roles: [] };
  console.log('authorization: ' + JSON.stringify({
    mode, method: req.method, path: pathOf(req), client, subject, roles, outcome
  }));
}

const EVENT_ATTRIBUTES = ['id', 'href', 'name', 'involvementRole', '@type', '@baseType'];

/**
 * What to tell the listeners. Anyone can register one, so when access is enforced they learn
 * which role changed, which is what the Canvas needs, and not what the role may do.
 */
function eventContent(event) {
  if (!enforcing) return event;
  const result = {};
  Object.keys(event).forEach(entity => {
    result[entity] = {};
    EVENT_ATTRIBUTES.filter(name => event[entity][name] !== undefined)
      .forEach(name => { result[entity][name] = event[entity][name]; });
  });
  return result;
}

module.exports = { middleware, internalOnly, eventContent };
