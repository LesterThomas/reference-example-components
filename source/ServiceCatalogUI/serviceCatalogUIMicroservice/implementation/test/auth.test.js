import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { accessOf } from '../server/access.js';
import { createAuth } from '../server/auth.js';
import { RESOURCE_TYPES, createHandler } from '../server/handler.js';

const COMPONENT = 'r1-servicecatalogmanagement';
const permission = (fn, action, ...organizations) => ({
  function: fn, action,
  specificationCharacteristic: organizations.length
    ? [{ name: 'organizationId', characteristicValueSpecification: organizations.map((value) => ({ value })) }] : undefined,
});
const SETS = [
  { name: 'viewer', permissionSpecification: [permission('ServiceCatalog', 'Read', 'vodafone'), permission('ServiceCategory', 'Read')] },
  { name: 'set', involvementRole: 'editor', permissionSpecification: [
    permission('ServiceCatalog', 'ReadWrite', '*'), permission('ImportJob', 'ReadWrite'), permission('PermissionSpecificationSet', 'ReadWrite')] },
];
const access = (...roles) => accessOf(roles, SETS, RESOURCE_TYPES, 'boss');

test('access follows the permission sets of the roles', () => {
  expect(access()).toEqual({});
  expect(access('viewer')).toEqual({ serviceCatalog: 'Read' }); // a category permission without a limit grants nothing
  expect(access('set')).toEqual({}); // the role is the involvementRole
  expect(access('viewer', 'editor')).toMatchObject({ serviceCatalog: 'ReadWrite', importJob: 'ReadWrite' });
});

test('only the administrator role changes permission sets', () => {
  expect(access('editor').permissionSpecificationSet).toBe('Read');
  expect(access('boss')).toEqual({ permissionSpecificationSet: 'ReadWrite' });
});

// --- A stand-in for Keycloak and the component --------------------------------------------

const open = [];
let keycloak;
let ui;
let state; // what the stand-in does and saw

const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => {
    open.push(server);
    resolve(`http://127.0.0.1:${server.address().port}`);
  });
});
const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;

beforeAll(async () => {
  keycloak = await listen(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/sets') {
      res.writeHead(state.setsStatus);
      return res.end(JSON.stringify(SETS));
    }
    if (req.url.startsWith('/catalog')) {
      state.calls.push({ method: req.method, authorization: req.headers.authorization });
      return res.end('[]');
    }
    const form = Object.fromEntries(new URLSearchParams(body));
    state.tokenRequests.push({ host: req.headers.host, ...form });
    if (state.refuse) { res.writeHead(400); return res.end('{"error":"invalid_grant"}'); }
    return res.end(JSON.stringify({
      access_token: jwt({ n: state.tokenRequests.length, resource_access: { [COMPONENT]: { roles: state.roles } } }),
      refresh_token: 'refresh', expires_in: state.expiresIn, refresh_expires_in: 1800,
      id_token: jwt({ iss: 'http://keycloak.test/realms/r', aud: 'ui', nonce: state.nonce, name: 'Ann', ...state.claims }),
    }));
  });
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-'));
  ui = await listen((...args) => state.handler(...args));
  state = {};
  open.makeHandler = () => createHandler({
    component: COMPONENT, staticDir, basePath: '/ui', upstreams: { catalog: `${keycloak}/catalog`, quality: `${keycloak}/catalog`, permissions: `${keycloak}/catalog` },
    auth: createAuth({
      issuer: 'http://keycloak.test/realms/r', internalUrl: `${keycloak}/realms/r`, clientId: 'ui', publicUrl: 'https://ui.test/', prefix: '/ui',
      componentClientId: COMPONENT, administratorRole: 'boss', permissionsUrl: `${keycloak}/sets`, types: RESOURCE_TYPES,
    }),
  });
});
beforeEach(() => {
  state = { handler: open.makeHandler(), roles: ['viewer'], setsStatus: 200, expiresIn: 300, claims: {}, calls: [], tokenRequests: [] };
});
afterAll(() => open.forEach((server) => { server.closeAllConnections(); server.close(); }));

const get = (url, cookie, options = {}) => fetch(`${ui}/ui${url}`, { redirect: 'manual', ...options, headers: { ...(cookie && { cookie }), ...options.headers } });
const cookieOf = (response, name) => response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));

async function start(page = '') {
  const response = await get(`/auth/login?return=${encodeURIComponent(page)}`);
  const query = new URL(response.headers.get('location')).searchParams;
  state.nonce = query.get('nonce');
  return { query, cookie: cookieOf(response, 'svcatui_login').split(';')[0] };
}
async function signIn(page) {
  const { query, cookie } = await start(page);
  const response = await get(`/auth/callback?code=c&state=${query.get('state')}`, cookie);
  return { response, session: cookieOf(response, 'svcatui_session')?.split(';')[0] };
}

test('signs in with PKCE and keeps the tokens on the server', async () => {
  const { query } = await start();
  expect(Object.fromEntries(query)).toMatchObject({ redirect_uri: 'https://ui.test/ui/auth/callback', code_challenge_method: 'S256', client_id: 'ui' });

  const { response, session } = await signIn('#/serviceCatalog');
  expect(response.headers.get('location')).toBe('https://ui.test/ui/#/serviceCatalog');
  expect(cookieOf(response, 'svcatui_session')).toMatch(/; Path=\/ui\/; HttpOnly; SameSite=Lax; Secure$/);
  expect(state.tokenRequests[0]).toMatchObject({ host: 'keycloak.test', code: 'c', code_verifier: expect.any(String) });

  const config = await (await get('/config.json', session)).json();
  expect(config).toEqual({ component: COMPONENT, signIn: 'https://ui.test/ui/auth/login', user: { name: 'Ann', access: { serviceCatalog: 'Read' } } });
  await get('/api/catalog/serviceCatalog', session, { headers: { Authorization: 'Bearer other' } });
  expect(state.calls).toEqual([{ method: 'GET', authorization: expect.stringMatching(/^Bearer x\./) }]);
});

test('only returns to a page of the interface', async () => {
  expect((await signIn('//evil.test')).response.headers.get('location')).toBe('https://ui.test/ui/');
});

test('refuses a callback that this browser did not start, or for another sign-in', async () => {
  const failed = (response) => {
    expect(response.headers.get('location')).toBe('https://ui.test/ui/?signin=failed');
    expect(cookieOf(response, 'svcatui_session')).toBeUndefined();
  };
  const { query, cookie } = await start();
  failed(await get(`/auth/callback?code=c&state=${query.get('state')}`));
  failed(await get('/auth/callback?code=c&state=other', cookie));
  failed(await get(`/auth/callback?code=c&state=${query.get('state')}`, cookie)); // used up
  for (const claims of [{ nonce: 'other' }, { aud: 'other' }, { iss: 'http://other' }]) {
    state.claims = claims;
    failed((await signIn()).response);
  }
});

test('refuses what the role does not allow, before the component is called', async () => {
  const { session } = await signIn();
  const status = async (url, options) => (await get(url, session, options)).status;
  expect((await get('/api/catalog/serviceCatalog')).status).toBe(401);
  expect(await status('/api/quality/serviceLevelObjective')).toBe(403);
  expect(await status('/api/catalog/serviceCatalog/1', { method: 'DELETE' })).toBe(403);
  const body = { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } };
  expect(await status('/api/permissions/permissionSpecificationSet', body)).toBe(403);
  expect(state.calls).toEqual([]);

  state.roles = ['boss'];
  const boss = (await signIn()).session;
  expect((await get('/api/permissions/permissionSpecificationSet', boss, body)).status).toBe(200);
});

test('refuses everything while the permission sets cannot be read', async () => {
  state.setsStatus = 500;
  const { session } = await signIn();
  expect((await get('/api/catalog/serviceCatalog', session)).status).toBe(503);
  state.setsStatus = 200;
  expect((await get('/api/catalog/serviceCatalog', session)).status).toBe(200);
});

test('refreshes a token once, and ends the session when Keycloak refuses', async () => {
  state.expiresIn = 10; // always due
  const { session } = await signIn();
  await Promise.all([get('/api/catalog/serviceCatalog', session), get('/api/catalog/serviceCatalog', session)]);
  expect(state.tokenRequests.at(-1)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh' });
  state.refuse = true;
  expect((await get('/api/catalog/serviceCatalog', session)).status).toBe(401);
  expect((await (await get('/config.json', session)).json()).user).toBeUndefined();
});

test('sign-out ends the session here and gives the address that ends it in Keycloak', async () => {
  const { session } = await signIn();
  expect((await get('/auth/logout', session)).status).not.toBe(200); // a link cannot sign anyone out
  const { url } = await (await get('/auth/logout', session, { method: 'POST' })).json();
  expect(url).toMatch(/^http:\/\/keycloak\.test\/realms\/r\/protocol\/openid-connect\/logout\?.*post_logout_redirect_uri=https%3A%2F%2Fui\.test%2Fui%2F/);
  expect((await get('/api/catalog/serviceCatalog', session)).status).toBe(401);
});
