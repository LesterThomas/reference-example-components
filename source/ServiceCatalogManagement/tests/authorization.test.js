'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

// Role-based access to the Service Catalog API, with a stand-in for Keycloak and for the TMF672 API.
const service = path.join(__dirname, '../serviceCatalogMicroservice/implementation');
const serviceRequire = createRequire(path.join(service, 'index.js'));
const jose = serviceRequire('jose');

const COMPONENT = 'test-servicecatalogmanagement';
const ISSUER = 'http://keycloak.test/realms/odari';
const mongoHost = process.env.MONGODB_HOST || '127.0.0.1';
const mongoPort = process.env.MONGODB_PORT || '27017';
const database = 'svcat_authz_test_' + process.pid;

const children = [];
const events = [];
const outputs = {};
let support, supportUrl, mongoClient, db, keys, otherKeys, enforced, logged;
let permissionSets = [];
let permissionsStatus = 200;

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

async function start(name, env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['index.js'], {
    cwd: service, stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      PORT: String(port), COMPONENT_NAME: COMPONENT, NODE_ENV: 'production', NO_PROXY: '127.0.0.1',
      MONGODB_HOST: mongoHost, MONGODB_PORT: mongoPort, MONGODB_DATABASE: database,
      AUTHORIZATION_ISSUER: ISSUER, AUTHORIZATION_JWKS_URL: supportUrl + '/certs',
      AUTHORIZATION_PERMISSIONS_URL: supportUrl + '/permissionSpecificationSet'
    }, env)
  });
  outputs[name] = '';
  child.stdout.on('data', data => { outputs[name] += data; });
  child.stderr.on('data', data => { outputs[name] += data; });
  children.push(child);
  await until(name + ' to start', async () => {
    assert.equal(child.exitCode, null, name + ' stopped:\n' + outputs[name]);
    return fetch(`http://127.0.0.1:${port}/healthz`).then(res => res.status === 200, () => false);
  });
  return `http://127.0.0.1:${port}/${COMPONENT}/tmf-api/serviceCatalogManagement/v4`;
}

function token(roles, { claims = {}, key = keys.privateKey, issuer = ISSUER, audience = COMPONENT, expires = '5m', subject = 'user-' + roles.join('+') } = {}) {
  return new jose.SignJWT({ typ: 'Bearer', azp: 'a-client', resource_access: { [COMPONENT]: { roles } }, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(issuer).setAudience(audience).setSubject(subject).setIssuedAt().setExpirationTime(expires).sign(key);
}

async function call(method, url, { roles, bearer, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (roles) bearer = await token(roles);
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { json = undefined; }
  return { status: res.status, headers: res.headers, body: json, text };
}

const CATALOG_CONTENT = ['ServiceCatalog', 'ServiceCategory', 'ServiceCandidate', 'ServiceSpecification'];

function role(name, action, organizations, functions = CATALOG_CONTENT) {
  return {
    name, involvementRole: name,
    permissionSpecification: functions.map(fn => ({
      function: fn, action,
      specificationCharacteristic: organizations && [{
        name: 'organizationId', characteristicValueSpecification: organizations.map(value => ({ value }))
      }]
    }))
  };
}

const owner = id => [{ id, role: 'Owner', '@referredType': 'Organization' }];
const refs = (...ids) => ids.map(id => ({ id }));

// Two organizations with the same structure. "shared" is a specification that both offer.
function content(org) {
  return {
    ServiceCatalog: [{ id: org + '-catalog', name: org, relatedParty: owner(org), category: refs(org + '-category') }],
    ServiceCategory: [
      { id: org + '-category', name: org, category: refs(org + '-child'), serviceCandidate: refs(org + '-candidate') },
      { id: org + '-child', name: org },
      { id: org + '-by-parent', name: org, parentId: org + '-child' }
    ],
    ServiceCandidate: [
      { id: org + '-candidate', name: org, serviceSpecification: { id: org + '-specification' } },
      { id: org + '-by-category', name: org, category: refs(org + '-by-parent'), serviceSpecification: { id: 'shared' } }
    ],
    ServiceSpecification: [{ id: org + '-specification', name: org,
      serviceSpecRelationship: [{ id: (org === 'a' ? 'b' : 'a') + '-specification', relationshipType: 'dependency' }] }]
  };
}

before(async () => {
  keys = await jose.generateKeyPair('RS256');
  otherKeys = await jose.generateKeyPair('RS256');
  const jwk = { ...await jose.exportJWK(keys.publicKey), kid: 'k1', alg: 'RS256', use: 'sig' };

  permissionSets = [
    role('a-viewer', 'Read', ['a']), role('b-viewer', 'read', ['b']), role('a-editor', 'ReadWrite', ['a']),
    role('ab-editor', 'ReadWrite', ['a', 'b']), role('administrator', 'ReadWrite', ['*'], CATALOG_CONTENT),
    role('job-viewer', 'Read', undefined, ['ImportJob']),
    role('catalog-only', 'Read', ['a'], ['ServiceCatalog']),
    role('no-limit', 'Read', undefined), role('empty-limit', 'Read', []), role('canvasRole', 'all', ['*'])
  ];
  permissionSets.push({ ...role('other-limit', 'Read', ['*']) });
  permissionSets[permissionSets.length - 1].permissionSpecification.forEach(p => p.specificationCharacteristic.push({
    name: 'region', characteristicValueSpecification: [{ value: 'EU' }] }));

  support = http.createServer((req, res) => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/certs') return res.end(JSON.stringify({ keys: [jwk] }));
      if (req.url === '/permissionSpecificationSet') {
        res.statusCode = permissionsStatus;
        return res.end(JSON.stringify(permissionSets));
      }
      events.push({ listener: req.url, ...JSON.parse(data) });
      res.statusCode = 204;
      res.end();
    });
  });
  await new Promise(resolve => support.listen(0, '127.0.0.1', resolve));
  supportUrl = `http://127.0.0.1:${support.address().port}`;

  mongoClient = await serviceRequire('mongodb').MongoClient.connect(`mongodb://${mongoHost}:${mongoPort}`,
    { useNewUrlParser: true, useUnifiedTopology: true, serverSelectionTimeoutMS: 5000 });
  db = mongoClient.db(database);
  for (const org of ['a', 'b']) {
    for (const [type, docs] of Object.entries(content(org))) await db.collection(type).insertMany(docs);
  }
  await db.collection('ServiceSpecification').insertOne({ id: 'shared', name: 'shared' });
  await db.collection('ServiceSpecification').insertOne({ id: 'orphan', name: 'orphan' });
  await db.collection('ServiceCatalog').insertOne({ id: 'unowned-catalog', name: 'unowned',
    relatedParty: [{ id: 'a', role: 'Supplier', '@referredType': 'Organization' }] });

  [enforced, logged] = await Promise.all([
    start('enforced', { AUTHORIZATION_MODE: 'enforce', INTERNAL_LISTENER_URL: supportUrl + '/metrics' }),
    start('logged', { AUTHORIZATION_MODE: 'log' })
  ]);
});

after(async () => {
  children.forEach(child => child.kill());
  if (support) support.close();
  if (mongoClient) {
    await db.dropDatabase();
    await mongoClient.close();
  }
});

const ids = res => res.body.map(r => r.id).sort();

test('A missing, forged, expired or misdirected token gets a 401', async () => {
  const url = enforced + '/serviceCatalog';
  const none = await call('GET', url);
  assert.equal(none.status, 401);
  assert.equal(none.headers.get('www-authenticate'), 'Bearer');

  const unsigned = new jose.UnsecuredJWT({ resource_access: { [COMPONENT]: { roles: ['administrator'] } } })
    .setIssuer(ISSUER).setAudience(COMPONENT).setSubject('x').setExpirationTime('5m').encode();
  const publicKeyAsSecret = await new jose.SignJWT({ resource_access: { [COMPONENT]: { roles: ['administrator'] } } })
    .setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setIssuer(ISSUER).setAudience(COMPONENT).setSubject('x')
    .setExpirationTime('5m').sign(new TextEncoder().encode(await jose.exportSPKI(keys.publicKey)));
  const bad = {
    nonsense: 'not.a.token',
    'other key': await token(['administrator'], { key: otherKeys.privateKey }),
    expired: await token(['administrator'], { expires: Math.floor(Date.now() / 1000) - 60 }),
    'other issuer': await token(['administrator'], { issuer: 'http://keycloak.test/realms/other' }),
    'other audience': await token(['administrator'], { audience: 'another-component' }),
    'ID token': await token(['administrator'], { claims: { typ: 'ID' } }),
    unsigned, publicKeyAsSecret
  };
  for (const [name, bearer] of Object.entries(bad)) {
    const res = await call('GET', url, { bearer });
    assert.equal(res.status, 401, name + ' ' + res.text);
    assert.match(res.headers.get('www-authenticate'), /invalid_token/, name);
  }
});

test('Every operation on data needs a token, and the API description does not', async () => {
  for (const [method, target] of [['GET', '/serviceCatalog/a-catalog'], ['POST', '/serviceSpecification'], ['PATCH', '/serviceCategory/a-category'],
    ['DELETE', '/serviceCandidate/a-candidate'], ['GET', '/importJob'], ['POST', '/exportJob'], ['POST', '/hub'], ['DELETE', '/hub/1']]) {
    assert.equal((await call(method, enforced + target, { body: method === 'GET' ? undefined : {} })).status, 401, method + ' ' + target);
  }
  assert.equal((await call('GET', enforced + '/api-docs')).status, 200);
});

test('The entry point shows the operations that the token allows', async () => {
  const shown = async (url, options) => {
    const res = await call('GET', url, options);
    assert.equal(res.status, 200, res.text);
    const { self, ...links } = res.body._links;
    assert.equal(self.title, 'Service Catalog Management');
    return Object.entries(links).map(([name, { method }]) => [name, method]);
  };
  const names = async (...args) => (await shown(...args)).map(([name]) => name).sort();

  for (const url of [enforced, enforced + '/']) {
    const viewer = await shown(url, { roles: ['a-viewer'] });
    assert.ok(viewer.every(([, method]) => method === 'GET'), JSON.stringify(viewer));
    assert.deepEqual(viewer.map(([name]) => name).filter(name => name.startsWith('list')).sort(),
      ['listServiceCandidate', 'listServiceCatalog', 'listServiceCategory', 'listServiceSpecification']);
  }
  const editor = await names(enforced, { roles: ['a-editor'] });
  for (const name of ['createServiceCatalog', 'patchServiceCategory', 'deleteServiceSpecification', 'registerListener']) assert.ok(editor.includes(name), name);
  assert.ok(!editor.some(name => /Job|^listenTo/.test(name)), editor.join());
  assert.deepEqual(await names(enforced, { roles: ['job-viewer'] }), ['listImportJob', 'retrieveImportJob']);
  assert.ok((await names(enforced, { roles: ['administrator'] })).includes('deleteServiceCatalog'));

  assert.deepEqual(await names(enforced), []);
  assert.deepEqual(await names(enforced, { roles: ['unknown'] }), []);
  const bad = await call('GET', enforced, { bearer: await token(['administrator'], { expires: Math.floor(Date.now() / 1000) - 60 }) });
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get('www-authenticate'), /invalid_token/);
  assert.ok((await names(logged, { roles: ['a-viewer'] })).includes('listenToServiceCatalogCreateEvent'));

  // What is shown is what the API then does
  const everything = Object.values((await call('GET', logged)).body._links).slice(1).filter(({ href }) => !/\/(listener|hub)/.test(href));
  for (const role of ['a-viewer', 'a-editor', 'job-viewer', 'administrator', 'catalog-only']) {
    const offered = Object.values((await call('GET', enforced, { roles: [role] })).body._links).map(({ method, href }) => method + ' ' + href);
    for (const { method, href } of everything) {
      const { status } = await call(method, new URL(href.replace('{id}', 'none'), enforced).href, { roles: [role], body: method === 'GET' || method === 'DELETE' ? undefined : [] });
      assert.equal(status !== 403, offered.includes(method + ' ' + href), `${role} ${method} ${href} ${status}`);
    }
  }
});

test('A valid token without a permission that applies gets a 403', async () => {
  for (const roles of [[], ['unknown'], ['no-limit'], ['empty-limit'], ['other-limit'], ['canvasRole'], ['job-viewer']]) {
    assert.equal((await call('GET', enforced + '/serviceCatalog', { roles })).status, 403, roles.join());
  }
  const elsewhere = await token([], { claims: { realm_access: { roles: ['administrator'] }, resource_access: { other: { roles: ['administrator'] } } } });
  assert.equal((await call('GET', enforced + '/serviceCatalog', { bearer: elsewhere })).status, 403);
  assert.equal((await call('GET', enforced + '/serviceCategory', { roles: ['catalog-only'] })).status, 403);
  assert.equal((await call('GET', enforced + '/importJob', { roles: ['job-viewer'] })).status, 200);
});

test('A role sees only the catalogs of its organization and what they contain', async () => {
  const expected = {
    serviceCatalog: ['a-catalog'], serviceCategory: ['a-by-parent', 'a-category', 'a-child'],
    serviceCandidate: ['a-by-category', 'a-candidate'], serviceSpecification: ['a-specification', 'shared']
  };
  for (const [type, visible] of Object.entries(expected)) {
    const list = await call('GET', `${enforced}/${type}`, { roles: ['a-viewer'] });
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(ids(list), visible);
    assert.equal(list.headers.get('x-total-count'), String(visible.length));
    for (const id of visible) assert.equal((await call('GET', `${enforced}/${type}/${id}`, { roles: ['a-viewer'] })).status, 200, id);
    const other = visible[0].replace(/^a-/, 'b-');
    assert.equal((await call('GET', `${enforced}/${type}/${other}`, { roles: ['a-viewer'] })).status, 404);
    assert.deepEqual((await call('GET', `${enforced}/${type}?id=${other}`, { roles: ['a-viewer'] })).body, []);
  }
  assert.equal((await call('GET', enforced + '/serviceSpecification/orphan', { roles: ['a-viewer'] })).status, 404);
  assert.equal((await call('GET', enforced + '/serviceCatalog?$or=x', { roles: ['a-viewer'] })).status, 400);
});

test('Pages count only what the role sees, and references to other organizations are left out', async () => {
  const page = await call('GET', enforced + '/serviceCategory?limit=1', { roles: ['a-viewer'] });
  assert.equal(page.status, 206);
  assert.equal(page.headers.get('x-total-count'), '3');
  const { body } = await call('GET', enforced + '/serviceSpecification/a-specification', { roles: ['a-viewer'] });
  assert.deepEqual(body.serviceSpecRelationship, []);
  const all = await call('GET', enforced + '/serviceSpecification/a-specification', { roles: ['administrator'] });
  assert.equal(all.body.serviceSpecRelationship.length, 1);
});

test('Roles are combined, and an administrator sees everything', async () => {
  assert.deepEqual(ids(await call('GET', enforced + '/serviceCatalog', { roles: ['a-viewer', 'b-viewer'] })), ['a-catalog', 'b-catalog']);
  assert.deepEqual(ids(await call('GET', enforced + '/serviceCatalog', { roles: ['administrator'] })), ['a-catalog', 'b-catalog', 'unowned-catalog']);
  // Reading B through one role does not let the other role, which writes A, write to B
  const roles = ['a-editor', 'b-viewer'];
  assert.equal((await call('PATCH', enforced + '/serviceCatalog/b-catalog', { roles, body: { name: 'x' } })).status, 403);
});

test('A read-only role cannot write', async () => {
  const roles = ['a-viewer'];
  assert.equal((await call('POST', enforced + '/serviceCatalog', { roles, body: { name: 'x', relatedParty: owner('a') } })).status, 403);
  assert.equal((await call('PATCH', enforced + '/serviceCatalog/a-catalog', { roles, body: { name: 'x' } })).status, 403);
  assert.equal((await call('DELETE', enforced + '/serviceCatalog/a-catalog', { roles })).status, 403);
});

test('An editor cannot reach, take or give away content across organizations', async () => {
  const roles = ['a-editor'];
  const write = (method, target, body) => call(method, enforced + target, { roles, body });
  const refused = [
    [404, 'PATCH', '/serviceCatalog/b-catalog', { name: 'x' }],
    [404, 'DELETE', '/serviceCandidate/b-candidate'],
    [403, 'PATCH', '/serviceSpecification/shared', { name: 'x' }],
    [403, 'DELETE', '/serviceSpecification/shared'],
    [403, 'POST', '/serviceCatalog', { name: 'x' }],
    [403, 'POST', '/serviceCatalog', { name: 'x', relatedParty: owner('b') }],
    [403, 'POST', '/serviceCatalog', { name: 'x', relatedParty: [...owner('a'), ...owner('b')] }],
    [403, 'PATCH', '/serviceCatalog/a-catalog', { relatedParty: owner('b') }],
    [403, 'PATCH', '/serviceCatalog/a-catalog', { relatedParty: [] }],
    [403, 'POST', '/serviceSpecification', { name: 'x', relatedParty: owner('b') }],
    [400, 'PATCH', '/serviceCatalog/a-catalog', { category: refs('b-category') }],
    [400, 'POST', '/serviceCandidate', { name: 'x', category: refs('b-category'), serviceSpecification: { id: 'a-specification' } }],
    [400, 'POST', '/serviceCandidate', { name: 'x', serviceSpecification: { id: 'b-specification' } }],
    [400, 'POST', '/serviceCandidate', { name: 'x', serviceSpecification: { id: 'does-not-exist' } }],
    [400, 'POST', '/serviceCategory', { name: 'x', parentId: 'b-category' }]
  ];
  for (const [status, method, target, body] of refused) {
    const res = await write(method, target, body);
    assert.equal(res.status, status, `${method} ${target} ${JSON.stringify(body)} ${res.text}`);
  }
  // The answer is the same for a hidden record and for one that does not exist
  const [hidden, missing] = [refused[12], refused[13]];
  const texts = await Promise.all([hidden, missing].map(async ([, method, target, body]) =>
    (await write(method, target, body)).body.message.replace(body.serviceSpecification.id, '')));
  assert.equal(texts[0], texts[1]);
  assert.deepEqual(ids(await call('GET', enforced + '/serviceCatalog', { roles: ['b-viewer'] })), ['b-catalog']);
});

test('An editor can build a catalog from the bottom up, and another organization never sees it', async () => {
  const roles = ['a-editor'];
  const created = [];
  const create = async (type, body) => {
    const res = await call('POST', `${enforced}/${type}`, { roles, body });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body._organization, undefined);
    created.push([type, res.body.id]);
    assert.equal((await call('GET', `${enforced}/${type}/${res.body.id}`, { roles: ['a-viewer'] })).status, 200);
    assert.equal((await call('GET', `${enforced}/${type}/${res.body.id}`, { roles: ['b-viewer'] })).status, 404);
    return res.body.id;
  };
  const specification = await create('serviceSpecification', { name: 'New' });
  const candidate = await create('serviceCandidate', { name: 'New', serviceSpecification: { id: specification } });
  const category = await create('serviceCategory', { name: 'New', serviceCandidate: refs(candidate) });
  await create('serviceCatalog', { name: 'New', relatedParty: owner('a'), category: refs(category) });
  for (const [type, id] of created) {
    const patched = await call('PATCH', `${enforced}/${type}/${id}`, { roles, body: { name: 'Renamed' } });
    assert.equal(patched.status, 200, patched.text);
    assert.ok(!patched.text.includes('_organization'));
  }
  for (const [type, id] of created.reverse()) assert.equal((await call('DELETE', `${enforced}/${type}/${id}`, { roles })).status, 204);
});

test('A change keeps the references that the caller was not shown', async () => {
  const target = '/serviceSpecification/a-specification';
  const res = await call('PATCH', enforced + target, { roles: ['a-editor'], body: { serviceSpecRelationship: [{ id: 'shared', relationshipType: 'dependency' }] } });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.serviceSpecRelationship.map(r => r.id), ['shared']);
  const all = await call('GET', enforced + target, { roles: ['administrator'] });
  assert.deepEqual(all.body.serviceSpecRelationship.map(r => r.id), ['shared', 'b-specification']);
});

test('A role for several organizations must say which one a new resource is for', async () => {
  const create = body => call('POST', enforced + '/serviceCategory', { roles: ['ab-editor'], body });
  assert.equal((await create({ name: 'x' })).status, 400);
  const placed = await create({ name: 'x', parentId: 'b-child' });
  assert.equal(placed.status, 201, placed.text);
  assert.equal((await call('GET', `${enforced}/serviceCategory/${placed.body.id}`, { roles: ['a-viewer'] })).status, 404);
  assert.equal((await call('GET', `${enforced}/serviceCategory/${placed.body.id}`, { roles: ['b-viewer'] })).status, 200);
  assert.equal((await call('DELETE', `${enforced}/serviceCategory/${placed.body.id}`, { roles: ['ab-editor'] })).status, 204);
});

test('A listener gets only the events that its role may read', async () => {
  const hub = enforced + '/hub';
  const register = (roles, name) => call('POST', hub, { roles, body: { callback: `${supportUrl}/${name}` } });
  const a = await register(['a-viewer'], 'listener-a');
  const b = await register(['b-viewer'], 'listener-b');
  assert.equal(a.status, 201, a.text);
  assert.ok(!a.text.includes('_access'));
  assert.equal((await register([], 'nobody')).status, 403);
  assert.notEqual((await register(['b-viewer'], 'listener-a')).body.id, a.body.id, 'a listener is not shared between callers');

  const res = await call('POST', enforced + '/serviceSpecification', { roles: ['a-editor'], body: { name: 'Announced' } });
  const about = e => e.eventType === 'ServiceSpecificationCreateEvent' && e.event.serviceSpecification.id === res.body.id;
  await until('the events', () => events.filter(about).length === 2);
  await sleep(300);
  const received = events.filter(about);
  assert.deepEqual(received.map(e => e.listener).sort(), ['/listener-a', '/metrics']);
  assert.ok(!JSON.stringify(received).includes('_organization'));

  assert.equal((await call('DELETE', `${hub}/${a.body.id}`, { roles: ['b-viewer'] })).status, 404);
  assert.equal((await call('DELETE', `${hub}/${a.body.id}`, { roles: ['a-viewer'] })).status, 204);
  assert.equal((await call('DELETE', `${hub}/${b.body.id}`, { roles: ['b-viewer'] })).status, 204);
});

test('Log mode refuses nothing, and never logs the token', async () => {
  const bearer = await token(['a-viewer']);
  assert.equal((await call('GET', logged + '/serviceCatalog')).status, 200);
  assert.equal((await call('GET', logged + '/serviceCatalog', { bearer })).body.length, 3);
  assert.match(outputs.logged, /refused with 401/);
  assert.match(outputs.logged, /"roles":\["a-viewer"\],"outcome":"allowed for organizations a"/);
  for (const output of Object.values(outputs)) {
    assert.ok(!output.includes(bearer));
    assert.ok(!/eyJ[\w-]+\.eyJ/.test(output));
  }
});

test('A changed permission applies to tokens already issued, and access stops when permissions cannot be read', async () => {
  const bearer = await token(['a-viewer']);
  const get = () => call('GET', enforced + '/serviceCatalog', { bearer });
  permissionSets[0] = role('a-viewer', 'Read', ['b']);
  await until('the new permission', async () => { const res = await get(); return ids(res).join() === 'b-catalog'; });
  permissionsStatus = 500;
  await until('the refusal', async () => (await get()).status === 503);
});
