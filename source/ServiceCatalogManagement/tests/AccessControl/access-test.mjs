#!/usr/bin/env node
// Loads, checks and removes the access test data. See README.md.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const data = JSON.parse(readFileSync(new URL('access-test-data.json', import.meta.url), 'utf8'));
const CATALOG_TYPES = ['ServiceCatalog', 'ServiceCategory', 'ServiceCandidate', 'ServiceSpecification'];
const PERMISSIONS_CACHE_MS = 15000; // the Service Catalog API keeps permissions for 10 seconds

function setting(name, fallback) {
  const value = process.env[name] || fallback;
  if (value) return value.replace(/\/$/, '');
  console.error(`Set ${name}. README.md lists the settings.`);
  process.exit(2);
}

const commands = { load, check, cleanup };
const command = commands[process.argv[2]];
if (!command) {
  console.error('Usage: node access-test.mjs load|check|cleanup');
  process.exit(2);
}

const COMPONENT = setting('COMPONENT_NAME', 'r1-servicecatalogmanagement');
const BASE = setting('BASE_URL', 'https://localhost');
const CATALOG_URL = setting('CATALOG_URL', `${BASE}/${COMPONENT}/tmf-api/serviceCatalogManagement/v4`);
const ROLES_URL = setting('ROLES_URL', `${BASE}/${COMPONENT}/rolesAndPermissionsManagement/v5`);
const KEYCLOAK_URL = setting('KEYCLOAK_URL');
const REALM = setting('KEYCLOAK_REALM', 'odari');
const PASSWORD = setting('TEST_USER_PASSWORD');
const CLIENT_ID = setting('AUTHORIZATION_CLIENT_ID', COMPONENT);
const ADMINISTRATOR_ROLE = setting('ADMINISTRATOR_ROLE', 'permissionsAdministrator');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const collection = type => `${CATALOG_URL}/${type[0].toLowerCase()}${type.slice(1)}`;
const SETS = `${ROLES_URL}/permissionSpecificationSet`;

async function call(method, url, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: form ? new URLSearchParams(form) : body && JSON.stringify(body) });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { /* some answers have no JSON */ }
  return { status: response.status, headers: response.headers, body: json, text };
}

async function must(statuses, method, url, options) {
  const result = await call(method, url, options);
  if (![].concat(statuses).includes(result.status)) {
    throw new Error(`${method} ${url} answered ${result.status}: ${result.text.slice(0, 300)}`);
  }
  return result.body;
}

// --- Keycloak -----------------------------------------------------------------------------

async function keycloak() {
  const login = () => must(200, 'POST', `${KEYCLOAK_URL}/realms/master/protocol/openid-connect/token`, { form: {
    grant_type: 'password', client_id: 'admin-cli',
    username: setting('KEYCLOAK_ADMIN', 'admin'), password: setting('KEYCLOAK_ADMIN_PASSWORD')
  } });
  let token = (await login()).access_token; // lives for a minute, so it is renewed after a 401
  return async (method, path, body, statuses = [200, 201, 204]) => {
    const url = `${KEYCLOAK_URL}/admin/realms/${REALM}${path}`;
    if ((await call('GET', `${KEYCLOAK_URL}/admin/realms/${REALM}`, { token })).status === 401) token = (await login()).access_token;
    return must(statuses, method, url, { token, body });
  };
}

async function signIn(username, field = 'access_token') {
  const answer = await must(200, 'POST', `${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, { form: {
    grant_type: 'password', client_id: data.client, username, password: PASSWORD, scope: 'openid'
  } });
  return answer[field];
}

const only = async (kc, path, what) => {
  const [found] = await kc('GET', path);
  if (!found) throw new Error(`Keycloak has no ${what} in the realm ${REALM}`);
  return found;
};

// The Canvas creates the roles when it hears about a permission set. This creates any that are missing.
async function clientRole(kc, client, name) {
  const url = `/clients/${client.id}/roles`;
  await kc('POST', url, { name }, [201, 409]);
  return kc('GET', `${url}/${encodeURIComponent(name)}`);
}

async function addUser(kc, client, username, roles) {
  await kc('POST', '/users', {
    username, enabled: true, emailVerified: true, email: `${username}@example.com`, firstName: 'Access', lastName: 'Test'
  }, [201, 409]);
  const user = await only(kc, `/users?exact=true&username=${username}`, `user ${username}`);
  await kc('PUT', `/users/${user.id}/reset-password`, { type: 'password', value: PASSWORD, temporary: false });
  const mappings = [];
  for (const role of roles) mappings.push(await clientRole(kc, client, role));
  if (mappings.length > 0) await kc('POST', `/users/${user.id}/role-mappings/clients/${client.id}`, mappings);
}

// --- Commands -----------------------------------------------------------------------------

const named = (list, prefix) => list.filter(item => (item.name || '').startsWith(prefix));

async function load() {
  const kc = await keycloak();
  const client = await only(kc, `/clients?clientId=${encodeURIComponent(CLIENT_ID)}`, `client ${CLIENT_ID}`);
  await kc('POST', '/clients', {
    clientId: data.client, name: 'Access test sign-in', publicClient: true, directAccessGrantsEnabled: true, standardFlowEnabled: false
  }, [201, 409]);
  await addUser(kc, client, data.administrator, [ADMINISTRATOR_ROLE]);

  const administrator = await signIn(data.administrator);
  if (named(await must(200, 'GET', SETS, { token: administrator }), data.rolePrefix).length > 0) {
    throw new Error('The test data is already there. Run cleanup first.');
  }
  for (const set of data.permissionSets) await must(201, 'POST', SETS, { token: administrator, body: set });
  console.log(`Created ${data.permissionSets.length} permission sets`);

  for (const user of data.users) await addUser(kc, client, user.username, user.roles);
  console.log(`Created ${data.users.length} users`);

  const token = await signIn(`${data.rolePrefix}catalog-admin`);
  await permitted(token);
  const created = {};
  // {"$ref": name} becomes a reference to the resource that was created with that name
  const resolve = value => {
    if (Array.isArray(value)) return value.map(resolve);
    if (!value || typeof value !== 'object') return value;
    const { $ref, ...rest } = value;
    const result = Object.fromEntries(Object.entries(rest).map(([key, item]) => [key, resolve(item)]));
    return $ref ? { id: created[$ref].id, name: $ref, ...result } : result;
  };
  for (const { type, body } of data.catalog) {
    created[body.name] = await must(201, 'POST', collection(type), { token, body: resolve(body) });
  }
  console.log(`Created ${data.catalog.length} catalog resources`);
}

/** Waits until the Service Catalog API has read the new permission sets. */
async function permitted(token) {
  const end = Date.now() + PERMISSIONS_CACHE_MS;
  while ((await call('GET', collection('ServiceCatalog'), { token })).status === 403 && Date.now() < end) await sleep(1000);
}

async function check() {
  let passed = 0;
  const failures = [];
  const same = (what, actual, expected) => {
    if (isDeepStrictEqual(actual, expected)) { passed++; return; }
    failures.push(what);
    console.log(`FAILED ${what}\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(actual)}`);
  };
  const answers = async (what, expected, method, url, options) => {
    const result = await call(method, url, options);
    same(what, result.status, expected);
    return result.body;
  };

  const tokens = {};
  for (const user of data.users) tokens[user.username] = await signIn(user.username);
  const as = name => tokens[data.rolePrefix + name];
  await permitted(as('catalog-admin'));

  const byName = {};
  for (const type of CATALOG_TYPES) {
    for (const item of named(await must(200, 'GET', collection(type), { token: as('catalog-admin') }), data.namePrefix)) {
      byName[item.name.slice(data.namePrefix.length)] = { ...item, url: `${collection(type)}/${item.id}` };
    }
  }
  const item = name => {
    if (!byName[name]) throw new Error(`There is no "${data.namePrefix}${name}". Run load first.`);
    return byName[name];
  };

  console.log('Requests without a valid access token');
  const idToken = await signIn(`${data.rolePrefix}catalog-admin`, 'id_token');
  for (const [api, url] of [['catalog', collection('ServiceCatalog')], ['roles', SETS]]) {
    await answers(`${api} API without a token`, 401, 'GET', url);
    await answers(`${api} API with an altered token`, 401, 'GET', url, { token: as('catalog-admin').replace(/\.[^.]+$/, '.AAAA') });
    await answers(`${api} API with an ID token`, 401, 'GET', url, { token: idToken });
  }
  await answers('creating a permission set without a token', 401, 'POST', SETS, { body: data.permissionSets[0] });

  console.log('What each user sees in the catalogs');
  const seenBy = async (token, type) => {
    const list = await call('GET', collection(type), { token });
    return list.status === 200 ? named(list.body, data.namePrefix).map(entry => entry.name).sort() : list.status;
  };
  for (const user of data.users) {
    for (const type of CATALOG_TYPES) {
      same(`${user.username} lists ${type}`, await seenBy(tokens[user.username], type), user.sees[type]);
    }
    // Asking for one resource must give the same answer as the list
    const type = 'ServiceSpecification';
    for (const { body } of data.catalog.filter(entry => entry.type === type)) {
      const sees = user.sees[type];
      const expected = typeof sees === 'number' ? sees : sees.includes(body.name) ? 200 : 404;
      await answers(`${user.username} gets ${body.name}`, expected, 'GET',
        item(body.name.slice(data.namePrefix.length)).url, { token: tokens[user.username] });
    }
  }
  const related = async name => ((await call('GET', item('Vodafone Specification').url, { token: as(name) })).body
    .serviceSpecRelationship || []).map(relation => relation.name);
  same('vodafone-viewer is not told about the related partner specification', await related('vodafone-viewer'), []);
  same('both-viewer sees the related partner specification', await related('both-viewer'), [`${data.namePrefix}Partner Specification`]);

  console.log('What each user may change in the catalogs');
  const change = async (name, target, expected) => answers(`${name} changes ${target}`, expected, 'PATCH', item(target).url,
    { token: as(name), body: { description: item(target).description } });
  await change('vodafone-editor', 'Vodafone Specification', 200);
  await change('vodafone-editor', 'Vodafone Catalog', 200);
  await change('vodafone-editor', 'Partner Specification', 404);
  await change('vodafone-editor', 'Shared Specification', 403);
  await change('vodafone-editor', 'Orphan Specification', 404);
  await change('partner-editor', 'Partner Draft Specification', 200);
  await change('partner-editor', 'Vodafone Catalog', 404);
  await change('mixed', 'Vodafone Category', 200);
  await change('mixed', 'Partner Category', 403);
  await change('catalog-admin', 'Shared Specification', 200);
  await change('catalog-admin', 'Unowned Catalog', 200);
  for (const name of ['vodafone-viewer', 'both-viewer', 'specification-viewer', 'no-limit', 'roles-admin']) {
    await change(name, 'Vodafone Specification', 403);
  }
  await change('no-role', 'Vodafone Specification', 401);
  await answers('vodafone-viewer deletes a catalog', 403, 'DELETE', item('Vodafone Catalog').url, { token: as('vodafone-viewer') });
  await answers('vodafone-editor deletes the partner catalog', 404, 'DELETE', item('Partner Catalog').url, { token: as('vodafone-editor') });

  const partner = data.catalog.find(entry => entry.body.name === `${data.namePrefix}Partner Catalog`).body.relatedParty;
  const temporary = { name: `${data.namePrefix}Temporary`, description: 'Made and deleted by the check' };
  await answers('vodafone-editor creates a catalog for the partner', 403, 'POST', collection('ServiceCatalog'),
    { token: as('vodafone-editor'), body: { ...temporary, relatedParty: partner } });
  await answers('vodafone-editor creates a catalog without an owner', 403, 'POST', collection('ServiceCatalog'),
    { token: as('vodafone-editor'), body: temporary });
  await answers('vodafone-editor offers a partner specification', 400, 'POST', collection('ServiceCandidate'),
    { token: as('vodafone-editor'), body: { ...temporary, serviceSpecification: { id: item('Partner Specification').id } } });
  const made = await answers('vodafone-editor creates a specification', 201, 'POST', collection('ServiceSpecification'),
    { token: as('vodafone-editor'), body: temporary });
  if (made?.id) {
    const url = `${collection('ServiceSpecification')}/${made.id}`;
    await answers('partner-viewer gets the new Vodafone specification', 404, 'GET', url, { token: as('partner-viewer') });
    await answers('vodafone-viewer gets the new Vodafone specification', 200, 'GET', url, { token: as('vodafone-viewer') });
    await answers('vodafone-editor deletes it', 204, 'DELETE', url, { token: as('vodafone-editor') });
  }

  console.log('Who may read and change the roles');
  const sets = named(await must(200, 'GET', SETS, { token: as('roles-admin') }), data.rolePrefix);
  const setOf = name => sets.find(set => set.name === data.rolePrefix + name);
  const own = setOf('vodafone-viewer');
  const wider = setOf('catalog-admin').permissionSpecification;
  for (const user of data.users) {
    const name = user.username.slice(data.rolePrefix.length);
    const refused = user.roles.length > 0 ? 403 : 401;
    const reads = ['roles-viewer', 'roles-admin'].includes(name) ? 200 : refused;
    await answers(`${name} lists the roles`, reads, 'GET', SETS, { token: as(name) });
    await answers(`${name} gets one role`, reads, 'GET', `${SETS}/${own.id}`, { token: as(name) });
    if (name === 'roles-admin') continue;
    await answers(`${name} widens a role`, refused, 'PATCH', `${SETS}/${own.id}`,
      { token: as(name), body: { '@type': own['@type'], permissionSpecification: wider } });
    await answers(`${name} creates a role`, refused, 'POST', SETS, { token: as(name), body: { ...data.permissionSets[0], name: `${data.rolePrefix}temporary` } });
    await answers(`${name} deletes a role`, refused, 'DELETE', `${SETS}/${own.id}`, { token: as(name) });
  }

  const extra = await answers('roles-admin creates a role', 201, 'POST', SETS,
    { token: as('roles-admin'), body: { ...data.permissionSets[0], name: `${data.rolePrefix}temporary`, involvementRole: `${data.rolePrefix}temporary` } });
  if (extra?.id) await answers('roles-admin deletes it', 204, 'DELETE', `${SETS}/${extra.id}`, { token: as('roles-admin') });

  console.log('A changed role applies to tokens that were already issued (takes about 20 seconds)');
  const viewer = setOf('specification-viewer');
  const setPermissions = permissionSpecification => call('PATCH', `${SETS}/${viewer.id}`,
    { token: as('roles-admin'), body: { '@type': viewer['@type'], permissionSpecification } });
  const partnerPermission = setOf('partner-viewer').permissionSpecification.filter(p => p.function === 'ServiceSpecification');
  const expected = name => data.users.find(user => user.username === data.rolePrefix + name).sees.ServiceSpecification;
  const becomes = async names => {
    const end = Date.now() + PERMISSIONS_CACHE_MS;
    let seen;
    do {
      await sleep(1000);
      seen = await seenBy(as('specification-viewer'), 'ServiceSpecification');
    } while (!isDeepStrictEqual(seen, names) && Date.now() < end);
    return seen;
  };
  try {
    same('roles-admin moves specification-viewer to the partner', (await setPermissions(partnerPermission)).status, 200);
    same('specification-viewer now sees the partner specifications', await becomes(expected('partner-viewer')), expected('partner-viewer'));
  } finally {
    same('roles-admin moves it back', (await setPermissions(viewer.permissionSpecification)).status, 200);
  }
  same('specification-viewer sees the Vodafone specifications again', await becomes(expected('specification-viewer')), expected('specification-viewer'));

  console.log(`${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exitCode = 1;
}

async function cleanup() {
  const kc = await keycloak();
  const client = await only(kc, `/clients?clientId=${encodeURIComponent(CLIENT_ID)}`, `client ${CLIENT_ID}`);
  const [signInClient] = await kc('GET', `/clients?clientId=${data.client}`);
  if (!signInClient) return console.log('There is no test data to remove');

  // The administrator may have been removed by an earlier cleanup that stopped half way
  await addUser(kc, client, data.administrator, [ADMINISTRATOR_ROLE]);
  const administrator = await signIn(data.administrator);
  const sets = named(await must(200, 'GET', SETS, { token: administrator }), data.rolePrefix);

  if (sets.some(set => set.name === `${data.rolePrefix}catalog-admin`)) {
    await addUser(kc, client, `${data.rolePrefix}catalog-admin`, [`${data.rolePrefix}catalog-admin`]);
    const token = await signIn(`${data.rolePrefix}catalog-admin`);
    await permitted(token);
    for (const type of CATALOG_TYPES) {
      for (const { id } of named(await must(200, 'GET', collection(type), { token }), data.namePrefix)) {
        await must(204, 'DELETE', `${collection(type)}/${id}`, { token });
      }
    }
  }
  // The set that the catalog cleanup depends on goes last, so that a failed cleanup can be run again
  sets.sort((a, b) => a.name.endsWith('catalog-admin') - b.name.endsWith('catalog-admin'));
  for (const { id } of sets) await must(204, 'DELETE', `${SETS}/${id}`, { token: administrator });

  // The Canvas deletes these roles too when it hears that the sets are gone. If both do it at the
  // same moment, Keycloak answers 500, so look again until there are none left.
  const roles = `/clients/${client.id}/roles`;
  const remaining = async () => named(await kc('GET', roles), data.rolePrefix);
  for (let attempt = 1; (await remaining()).length > 0; attempt++) {
    if (attempt > 5) throw new Error('Keycloak did not delete the test roles. Run cleanup again.');
    if (attempt > 1) await sleep(1000);
    for (const { name } of await remaining()) await kc('DELETE', `${roles}/${name}`, undefined, [204, 404, 500]);
  }
  for (const username of [...data.users.map(user => user.username), data.administrator]) {
    const [user] = await kc('GET', `/users?exact=true&username=${username}`);
    if (user) await kc('DELETE', `/users/${user.id}`);
  }
  await kc('DELETE', `/clients/${signInClient.id}`);
  console.log('Removed the catalog resources, permission sets, roles, users and sign-in client');
}

await command().catch(error => {
  console.error(error.cause ? `${error.message}: ${error.cause.message || error.cause.code}` : error.message);
  process.exitCode = 1;
});
