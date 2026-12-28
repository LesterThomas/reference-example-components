// What setup.mjs and check.mjs share. The settings are in README.md.
import crypto from 'node:crypto';
import { administer, clientRole, must, only } from '../ServiceCatalogManagement/tests/keycloak.mjs';
import { COMPONENTS, INTERFACES } from './users.mjs';

export function setting(name, fallback) {
  const value = process.env[name] || fallback;
  if (value) return value.replace(/\/$/, '');
  console.error(`Set ${name}. README.md lists the settings.`);
  process.exit(2);
}

const KEYCLOAK_URL = setting('KEYCLOAK_URL');
const REALM = setting('KEYCLOAK_REALM', 'odari');
const BASE_URL = setting('BASE_URL', 'https://localhost');

/** The names in a setting, as { name, kind }. The kind is the end of the name, after the release name. */
function named(list, kinds) {
  return list.split(',').map(entry => entry.trim()).filter(Boolean).map(name => {
    const kind = name.split('-').pop();
    if (kinds[kind]) return { name, kind };
    console.error(`${name} does not end in one of: ${Object.keys(kinds).join(', ')}`);
    return process.exit(2);
  });
}

export const components = named(setting('COMPONENT_NAMES', [
  'sc1-servicecatalogmanagement', 'pc1-productcatalogmanagement', 'po1-productordercaptureandvalidation',
  'pi1-productinventory', 'si1-serviceinventory'
].join()), COMPONENTS).map(component => ({
  ...component,
  url: `${BASE_URL}/${component.name}/${COMPONENTS[component.kind].check.path}`,
  sets: `${BASE_URL}/${component.name}/rolesAndPermissionsManagement/v5/permissionSpecificationSet`
}));
export const interfaces = named(process.env.UI_COMPONENT_NAMES || '', INTERFACES);

export const connect = () => administer({
  url: KEYCLOAK_URL, realm: REALM, username: setting('KEYCLOAK_ADMIN', 'admin'), password: setting('KEYCLOAK_ADMIN_PASSWORD')
});

export const clientOf = (kc, clientId) => only(kc, `/clients?clientId=${encodeURIComponent(clientId)}`, `client ${clientId}`);

export async function giveRoles(kc, userId, client, names) {
  const mappings = [];
  for (const name of names) mappings.push(await clientRole(kc, client, name));
  if (mappings.length) await kc('POST', `/users/${userId}/role-mappings/clients/${client.id}`, mappings);
}

/** Gives the function a token with the roles that rolesIn names for each component, from a client that exists only for that long. */
export async function withToken(kc, rolesIn, action) {
  const clientId = `demo-users-${crypto.randomUUID()}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  await kc('POST', '/clients', { clientId, secret, publicClient: false, serviceAccountsEnabled: true, standardFlowEnabled: false });
  const client = await clientOf(kc, clientId);
  try {
    const { id } = await kc('GET', `/clients/${client.id}/service-account-user`);
    for (const { name } of components) {
      const component = await clientOf(kc, name);
      await giveRoles(kc, id, component, await rolesIn(component));
    }
    const { access_token: token } = await must(200, 'POST', `${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, {
      form: { grant_type: 'client_credentials', client_id: clientId, client_secret: secret }
    });
    return await action(token);
  } finally {
    await kc('DELETE', `/clients/${client.id}`);
  }
}

export async function main(action) {
  await action().catch(error => {
    console.error(error.cause ? `${error.message}: ${error.cause.message || error.cause.code}` : error.message);
    process.exitCode = 1;
  });
}
