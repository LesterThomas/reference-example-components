// What the scripts share. The settings are in README.md.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { administer, clientRole, must, only } from '../ServiceCatalogManagement/tests/keycloak.mjs';
import { COMPONENTS, connections, INTERFACES } from './users.mjs';

export function setting(name, fallback) {
  const value = process.env[name] || fallback;
  if (value) return value.replace(/\/$/, '');
  console.error(`Set ${name}. README.md lists the settings.`);
  process.exit(2);
}

export const KEYCLOAK_URL = setting('KEYCLOAK_URL', 'http://localhost:8083/auth');
export const REALM = setting('KEYCLOAK_REALM', 'odari');
export const NAMESPACE = setting('NAMESPACE', 'components');
const BASE_URL = setting('BASE_URL', 'https://localhost');

/** The names in a setting, as { name, release, kind }. The kind is the end of the name, after the release name. */
function named(list, kinds) {
  return list.split(',').map(entry => entry.trim()).filter(Boolean).map(name => {
    const kind = name.split('-').pop();
    if (kinds[kind] && name !== kind) return { name, release: name.slice(0, -kind.length - 1), kind };
    console.error(`${name} is not a release name followed by - and one of: ${Object.keys(kinds).join(', ')}`);
    return process.exit(2);
  });
}

export const components = named(setting('COMPONENT_NAMES', [
  'sc1-servicecatalogmanagement', 'pc1-productcatalogmanagement', 'po1-productordercaptureandvalidation',
  'pi1-productinventory', 'si1-serviceinventory'
].join()), COMPONENTS).map(component => ({
  ...component,
  api: `${BASE_URL}/${component.name}`,
  url: `${BASE_URL}/${component.name}/${COMPONENTS[component.kind].check.path}`,
  sets: `${BASE_URL}/${component.name}/rolesAndPermissionsManagement/v5/permissionSpecificationSet`
}));
// Set it to an empty value to go without interfaces
export const interfaces = named(process.env.UI_COMPONENT_NAMES ?? [
  'scui-servicecatalogui', 'pcui-productcatalogui', 'poui-productordercaptureui', 'iui-inventoryui'
].join(), INTERFACES);

export const connect = () => administer({
  url: KEYCLOAK_URL, realm: REALM, username: setting('KEYCLOAK_ADMIN', 'admin'), password: setting('KEYCLOAK_ADMIN_PASSWORD')
});

export const clientOf = (kc, clientId) => only(kc, `/clients?clientId=${encodeURIComponent(clientId)}`, `client ${clientId}`);

export async function giveRoles(kc, userId, client, names) {
  const mappings = [];
  for (const name of names) mappings.push(await clientRole(kc, client, name));
  if (mappings.length) await kc('POST', `/users/${userId}/role-mappings/clients/${client.id}`, mappings);
}

/** The roles that a user has in one client. */
export const rolesIn = (kc, userId, client) => kc('GET', `/users/${userId}/role-mappings/clients/${client.id}`);

/** Gives the function a token with the roles that rolesFor names for each component, from a client that exists only for that long. */
export async function withToken(kc, rolesFor, action) {
  const clientId = `demo-users-${crypto.randomUUID()}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  await kc('POST', '/clients', { clientId, secret, publicClient: false, serviceAccountsEnabled: true, standardFlowEnabled: false });
  const client = await clientOf(kc, clientId);
  try {
    const { id } = await kc('GET', `/clients/${client.id}/service-account-user`);
    for (const { name } of components) {
      const component = await clientOf(kc, name);
      await giveRoles(kc, id, component, await rolesFor(component));
    }
    const { access_token: token } = await must(200, 'POST', `${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, {
      form: { grant_type: 'client_credentials', client_id: clientId, client_secret: secret }
    });
    return await action(token);
  } finally {
    await kc('DELETE', `/clients/${client.id}`);
  }
}

/** Gives the function a token with the roles that the user has now. It needs no password. */
export async function asUser(kc, username, action) {
  const { id } = await only(kc, `/users?exact=true&username=${username}`, `user ${username}. Run setup.mjs first`);
  return withToken(kc, async client => (await rolesIn(kc, id, client)).map(role => role.name), action);
}

/** Runs a program, and gives what it wrote. */
export function run(command, args, options) {
  const { status, stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (error) throw new Error(`${command} could not be started: ${error.message}`);
  if (status !== 0) throw new Error(`${command} ${args[0]} failed: ${(stderr || stdout || '').trim()}`);
  return stdout;
}

/** Tries until the action gives something, and stops with an error after some minutes. */
export async function until(what, action, minutes = 5) {
  for (const end = Date.now() + minutes * 60000; ;) {
    const found = await action();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Gave up after ${minutes} minutes of waiting for ${what}`);
    await new Promise(done => setTimeout(done, 5000));
  }
}

/** Waits until the Canvas has finished with the components. */
export async function complete(names) {
  let waiting = names;
  await until('the Canvas. "kubectl get components" shows where it is', () => {
    const { items } = JSON.parse(run('kubectl', ['get', 'components.oda.tmforum.org', '-n', NAMESPACE, '-o', 'json']));
    const done = items.filter(({ status }) => status?.['summary/status']?.deployment_status === 'Complete').map(({ metadata }) => metadata.name);
    const left = waiting.filter(name => !done.includes(name));
    waiting.filter(name => !left.includes(name)).forEach(name => console.log(`${name}: Complete`));
    waiting = left;
    return left.length === 0;
  }, 10);
}

/** Creates permission sets in a component, and puts those that exist back as they should be, unless change is false. */
export async function storeSets({ sets }, wanted, token, { change = true } = {}) {
  const existing = await must(200, 'GET', sets, { token });
  for (const set of wanted) {
    const stored = existing.find(each => each.name === set.name);
    if (stored && !change) continue;
    const { description, permissionSpecification } = set;
    if (stored) await must(200, 'PATCH', `${sets}/${stored.id}`, { token, body: { '@type': set['@type'], description, permissionSpecification } });
    else await must(201, 'POST', sets, { token, body: set });
  }
}

/**
 * Removes the permission sets of these names that have no permissions, and their roles. Earlier versions of setup.mjs
 * made them. A set that someone has given permissions is kept.
 */
export async function removeEmptySets(kc, { name, sets }, names, token) {
  const empty = (await must(200, 'GET', sets, { token })).filter(set => names.includes(set.name) && !set.permissionSpecification?.length);
  const { id } = await clientOf(kc, name);
  for (const set of empty) {
    await must(204, 'DELETE', `${sets}/${set.id}`, { token });
    // The Canvas removes the role after its set
    await until(`the Canvas to remove the role ${set.name} of ${name}`, async () => !(await kc('GET', `/clients/${id}/roles`)).some(role => role.name === set.name));
  }
  return empty.map(set => set.name);
}

/**
 * Limits the tokens that people get from each interface to the components that it calls, and to the interface itself.
 * By default, Keycloak puts all of a person's roles in every token, so that each one is good for every component.
 * The limit is a list of roles, so a role that is created later needs this again.
 */
export async function limitTokens(kc) {
  for (const { name, kind } of interfaces) {
    const [signIn] = await kc('GET', `/clients?clientId=${encodeURIComponent(`${name}-ui`)}`); // the Canvas makes it for the ExposedUI
    if (!signIn) {
      console.log(`${name}: the Canvas made no client to sign in with, so its tokens are not limited`);
      continue;
    }
    const { to } = connections.find(connection => connection.kind === kind);
    const called = components.filter(component => to.includes(component.kind)).map(component => component.name);
    for (const target of [name, ...called]) {
      const { id } = await clientOf(kc, target);
      await kc('POST', `/clients/${signIn.id}/scope-mappings/clients/${id}`, await kc('GET', `/clients/${id}/roles`));
    }
    await kc('PUT', `/clients/${signIn.id}`, { ...signIn, fullScopeAllowed: false });
    console.log(`${name}: its tokens are only for ${called.join(', ')}`);
  }
}

export async function main(action) {
  await action().catch(error => {
    console.error(error.cause ? `${error.message}: ${error.cause.message || error.cause.code}` : error.message);
    process.exitCode = 1;
  });
}
