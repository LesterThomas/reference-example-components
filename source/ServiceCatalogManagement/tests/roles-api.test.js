'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

// Role-based access to the component's TMF672 API, with a stand-in for Keycloak.
const service = path.join(__dirname, '../../ProductCatalog/permissionSpecificationSetMicroservice/implementation');
const serviceRequire = createRequire(path.join(service, 'index.js'));
const jose = serviceRequire('jose');

const COMPONENT = 'test-servicecatalogmanagement';
const BASE = `/${COMPONENT}/rolesAndPermissionsManagement/v5`;
const ISSUER = 'http://keycloak.test/realms/odari';
const ADMIN = 'permissionsAdministrator';
const mongoHost = process.env.MONGODB_HOST || '127.0.0.1';
const mongoPort = process.env.MONGODB_PORT || '27017';
const database = 'svcat_roles_test_' + process.pid;

const children = [];
const events = [];
let support, supportUrl, mongoClient, keys, open, logged, enforced;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(what, check) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await sleep(100);
  }
  assert.fail('Timed out waiting for ' + what);
}

function freePort() {
  return new Promise(resolve => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function start(env) {
  const [port, internalPort] = [await freePort(), await freePort()];
  const instance = { root: `http://127.0.0.1:${port}`, internal: `http://127.0.0.1:${internalPort}${BASE}`, output: '' };
  instance.url = instance.root + BASE;
  const child = spawn(process.execPath, ['index.js'], {
    cwd: service, stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      PORT: String(port), COMPONENT_NAME: COMPONENT, NODE_ENV: 'production', NO_PROXY: '127.0.0.1',
      MONGODB_HOST: mongoHost, MONGODB_PORT: mongoPort, MONGODB_DATABASE: database
    }, env && { INTERNAL_PORT: String(internalPort), AUTHORIZATION_ISSUER: ISSUER, AUTHORIZATION_JWKS_URL: supportUrl + '/certs',
      AUTHORIZATION_ADMIN_ROLE: ADMIN }, env)
  });
  child.stdout.on('data', data => { instance.output += data; });
  child.stderr.on('data', data => { instance.output += data; });
  children.push(child);
  await until('the service to start', async () => {
    assert.equal(child.exitCode, null, 'the service stopped:\n' + instance.output);
    return fetch(instance.url).then(res => res.status === 200, () => false);
  });
  return instance;
}

const token = roles => new jose.SignJWT({ typ: 'Bearer', resource_access: { [COMPONENT]: { roles } } })
  .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ISSUER).setAudience(COMPONENT)
  .setSubject('user').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);

async function call(method, url, { roles, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (roles) headers.Authorization = 'Bearer ' + await token(roles);
  const res = await fetch(url, { method, headers, body: body && JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { json = undefined; }
  return { status: res.status, headers: res.headers, body: json, text };
}

const permission = (fn, action, more) => ({ '@type': 'PermissionSpecification', name: `${fn}:${action}`, function: fn, action, ...more });
const limit = value => ({ specificationCharacteristic: [{ '@type': 'CharacteristicSpecification', name: 'organizationId', valueType: 'string',
  characteristicValueSpecification: [{ '@type': 'StringCharacteristicValueSpecification', valueType: 'string', value }] }] });
const set = (name, ...permissionSpecification) => ({ '@type': 'PermissionSpecificationSet', name, involvementRole: name, permissionSpecification });
const SETS = '/permissionSpecificationSet';
const create = async (...args) => {
  const res = await call('POST', enforced.url + SETS, { roles: [ADMIN], body: set(...args) });
  assert.equal(res.status, 201, res.text);
  return res.body;
};

before(async () => {
  keys = await jose.generateKeyPair('RS256');
  const jwk = { ...await jose.exportJWK(keys.publicKey), kid: 'k1', alg: 'RS256', use: 'sig' };
  support = http.createServer((req, res) => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      if (req.method === 'POST') events.push(JSON.parse(data));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(req.url === '/certs' ? { keys: [jwk] } : {}));
    });
  });
  await new Promise(resolve => support.listen(0, '127.0.0.1', resolve));
  supportUrl = 'http://127.0.0.1:' + support.address().port;
  mongoClient = await serviceRequire('mongodb').MongoClient.connect(`mongodb://${mongoHost}:${mongoPort}`, { useNewUrlParser: true, useUnifiedTopology: true });

  // One at a time, because each writes its API description to the same file when it starts
  open = await start();
  logged = await start({ AUTHORIZATION_MODE: 'log' });
  enforced = await start({ AUTHORIZATION_MODE: 'enforce' });
});

after(async () => {
  children.forEach(child => child.kill());
  if (support) support.close();
  if (mongoClient) {
    await mongoClient.db(database).dropDatabase();
    await mongoClient.close();
  }
});

test('without a mode, no request needs a token', async () => {
  const made = await call('POST', open.url + SETS, { body: set('open', permission('ServiceCatalog', 'Read')) });
  assert.equal(made.status, 201);
  assert.equal((await call('GET', open.url + SETS)).status, 200);
  assert.equal((await call('DELETE', open.url + SETS + '/' + made.body.id)).status, 204);
});

test('log mode refuses nothing and writes what it would refuse', async () => {
  assert.equal((await call('GET', logged.url + SETS)).status, 200);
  assert.match(logged.output, /"outcome":"refused with 401/);
});

test('everything but the open paths needs a token', async () => {
  const id = '/some-id';
  const requests = [['GET', SETS], ['HEAD', SETS], ['POST', SETS], ['GET', SETS + id], ['PATCH', SETS + id], ['DELETE', SETS + id],
    ['GET', '/hub' + id], ['DELETE', '/hub' + id], ['GET', SETS + '/'], ['GET', SETS.toUpperCase()], ['GET', '/%70ermissionSpecificationSet'],
    ['POST', '/HUB'], ['GET', '/hub/../permissionSpecificationSet'], ['GET', '/unknown']];
  for (const [method, url] of requests) {
    const res = await call(method, enforced.url + url, method === 'POST' || method === 'PATCH' ? { body: set('x') } : {});
    assert.equal(res.status, 401, method + ' ' + url);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  }
  assert.equal((await call('GET', enforced.root + '//' + BASE.slice(1) + SETS)).status, 401);
});

test('the API description needs no token', async () => {
  for (const url of [enforced.url, enforced.root + '/api-docs', enforced.root + '/docs/']) {
    assert.equal((await call('GET', url)).status, 200, url);
  }
});

test('Read and ReadWrite allow reading, and only the administrator role allows changing', async () => {
  await create('reader', permission('PermissionSpecificationSet', 'Read'));
  await create('writer', permission('PermissionSpecificationSet', 'readwrite'));
  await create('catalogs', permission('ServiceCatalog', 'ReadWrite', limit('*')));
  await create('limited', permission('PermissionSpecificationSet', 'ReadWrite', limit('a')));
  await create('any', permission('PermissionSpecificationSet', 'all'));
  const target = await create('target', permission('ServiceCatalog', 'Read', limit('a')));
  const patch = { '@type': 'PermissionSpecificationSet', description: 'changed' };

  for (const [roles, read, write] of [[['reader'], 200, 403], [['writer'], 200, 403], [[ADMIN], 200, 200], [['catalogs'], 403, 403],
    [['limited'], 403, 403], [['any'], 403, 403], [['unknown'], 403, 403], [[], 403, 403], [['catalogs', 'reader'], 200, 403]]) {
    assert.equal((await call('GET', enforced.url + SETS, { roles })).status, read, roles + ' reads');
    assert.equal((await call('PATCH', enforced.url + SETS + '/' + target.id, { roles, body: patch })).status, write, roles + ' changes');
    assert.equal((await call('POST', enforced.url + SETS, { roles, body: set('made by ' + roles) })).status, write === 200 ? 201 : 403, roles + ' creates');
  }
});

test('a role whose set has another involvementRole is not that set\'s name', async () => {
  const res = await call('POST', enforced.url + SETS, { roles: [ADMIN],
    body: { ...set('display name', permission('PermissionSpecificationSet', 'Read')), involvementRole: 'actual-role' } });
  assert.equal(res.status, 201);
  assert.equal((await call('GET', enforced.url + SETS, { roles: ['actual-role'] })).status, 200);
  assert.equal((await call('GET', enforced.url + SETS, { roles: ['display name'] })).status, 403);
});

test('PATCH can change the permissions in a set', async () => {
  const target = await create('patched', permission('ServiceCatalog', 'Read', limit('a')));
  const change = list => call('PATCH', enforced.url + SETS + '/' + target.id,
    { roles: [ADMIN], body: { '@type': 'PermissionSpecificationSet', permissionSpecification: list } });

  const wider = [permission('ServiceCatalog', 'ReadWrite', limit('b'))];
  const res = await change(wider);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.permissionSpecification, wider);
  assert.equal((await change([{ '@type': 'PermissionSpecificationRef', id: 'another' }])).status, 200);
  assert.equal((await change([])).status, 200);
  assert.equal((await change([{ '@type': 'PermissionSpecification', name: 'no function or action' }])).status, 400);
});

test('the internal port reads permission sets without a token and does nothing else', async () => {
  const list = await call('GET', enforced.internal + SETS);
  assert.equal(list.status, 200);
  assert.ok(list.body.length > 0);
  assert.equal((await call('GET', enforced.internal + SETS + '/' + list.body[0].id)).status, 200);
  for (const [method, url] of [['POST', SETS], ['PATCH', SETS + '/' + list.body[0].id], ['DELETE', SETS + '/' + list.body[0].id], ['POST', '/hub']]) {
    assert.equal((await call(method, enforced.internal + url, { body: set('x') })).status, 404, method + ' ' + url);
  }
});

test('a listener can be registered without a token, and hears which role changed but not what it may do', async () => {
  const hub = await call('POST', enforced.url + '/hub', { body: { '@type': 'Hub', callback: supportUrl + '/listener' } });
  assert.equal(hub.status, 200, hub.text);
  const made = await create('announced', permission('ServiceCatalog', 'Read', limit('a')));
  const event = await until('the event', () => events.find(e => e.event.permissionSpecificationSet.id === made.id));
  assert.equal(event.eventType, 'PermissionSpecificationSetCreationNotification');
  assert.equal(event.event.permissionSpecificationSet.name, 'announced');
  // The Canvas creates the role from these
  assert.equal(event.event.permissionSpecificationSet['@baseType'], 'PermissionSpecificationSet');
  assert.equal(event.event.permissionSpecificationSet.href, `${BASE}${SETS}/${made.id}`);
  assert.equal(event.event.permissionSpecificationSet.involvementRole, 'announced');
  assert.equal(event.event.permissionSpecificationSet.permissionSpecification, undefined);
  assert.equal((await call('DELETE', enforced.url + '/hub/' + hub.body.id, { roles: ['reader'] })).status, 403);
  assert.equal((await call('DELETE', enforced.url + '/hub/' + hub.body.id, { roles: [ADMIN] })).status, 200);
});
