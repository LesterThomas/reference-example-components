// What accounts.mjs and check.mjs share. The settings are in README.md.
import crypto from 'node:crypto';
import { administer, clientRole, must, only } from '../../../ServiceCatalogManagement/tests/keycloak.mjs';

export function setting(name, fallback) {
  const value = process.env[name] || fallback;
  if (value) return value.replace(/\/$/, '');
  console.error(`Set ${name}. README.md lists the settings.`);
  process.exit(2);
}

const KEYCLOAK_URL = setting('KEYCLOAK_URL');
const REALM = setting('KEYCLOAK_REALM', 'odari');
const BASE_URL = setting('BASE_URL', 'https://localhost');
const ADMINISTRATOR_ROLE = setting('ADMINISTRATOR_ROLE', 'permissionsAdministrator');
export const VODAFONE = 'vodafone', PARTNER = 'example-partner'; // the ids in the sample catalogs

// The two components, by the end of their names. "body" is the least that each API accepts.
const KINDS = {
  productinventory: { type: 'Product', path: 'tmf-api/productInventory/v4/product', body: { name: 'Access check', status: 'active' } },
  serviceinventory: { type: 'Service', path: 'tmf-api/serviceInventory/v4/service', body: { name: 'Access check', state: 'active', serviceSpecification: { id: 'access-check' } } }
};
export const components = setting('COMPONENT_NAMES', 'r1-productinventory,r1-serviceinventory').split(',').map(entry => {
  const name = entry.trim();
  const kind = KINDS[name.split('-').pop()];
  if (!kind) throw new Error(`${name} is not a Product Inventory or Service Inventory component`);
  return { name, ...kind, url: `${BASE_URL}/${name}/${kind.path}`, sets: `${BASE_URL}/${name}/rolesAndPermissionsManagement/v5/permissionSpecificationSet` };
});

// The roles of each component, with the sample accounts that get them
export const roles = [
  { name: 'inventory-administrator', users: ['catalog-administrator'], administrator: true, action: 'ReadWrite', organization: '*', description: 'Reads and changes the inventory of every organization' },
  { name: 'vodafone-viewer', users: ['vodafone-user'], action: 'Read', organization: VODAFONE, description: 'Reads the inventory of Vodafone' },
  { name: 'partner-viewer', users: ['partner-user'], action: 'Read', organization: PARTNER, description: 'Reads the inventory of Example Partner Ltd' }
];
/** The Keycloak roles that a role's accounts need: only one of them may change permission sets. */
export const rolesOf = role => (role.administrator ? [role.name, ADMINISTRATOR_ROLE] : [role.name]);

export function permissionSet({ name, action, organization, description }, type) {
  return {
    '@type': 'PermissionSpecificationSet', '@baseType': 'PermissionSpecificationSet', name, involvementRole: name, description,
    permissionSpecification: [{
      '@type': 'PermissionSpecification', name: `${name}:${type}:${action}`, function: type, action,
      specificationCharacteristic: [{
        '@type': 'CharacteristicSpecification', name: 'organizationId', valueType: 'string',
        characteristicValueSpecification: [{ '@type': 'StringCharacteristicValueSpecification', valueType: 'string', value: organization }]
      }]
    }]
  };
}

export const connect = () => administer({
  url: KEYCLOAK_URL, realm: REALM, username: setting('KEYCLOAK_ADMIN', 'admin'), password: setting('KEYCLOAK_ADMIN_PASSWORD')
});

export const clientOf = (kc, clientId) => only(kc, `/clients?clientId=${encodeURIComponent(clientId)}`, `client ${clientId}`);

export async function giveRoles(kc, user, client, names) {
  const mappings = [];
  for (const name of names) mappings.push(await clientRole(kc, client, name));
  await kc('POST', `/users/${user.id}/role-mappings/clients/${client.id}`, mappings);
}

/** Gives the function a token with these roles on every component, from a client that exists only for that long. */
export async function withToken(kc, names, action) {
  const clientId = `inventory-setup-${crypto.randomUUID()}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  await kc('POST', '/clients', { clientId, secret, publicClient: false, serviceAccountsEnabled: true, standardFlowEnabled: false });
  const client = await clientOf(kc, clientId);
  try {
    const user = await kc('GET', `/clients/${client.id}/service-account-user`);
    for (const component of components) await giveRoles(kc, user, await clientOf(kc, component.name), names);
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

export { ADMINISTRATOR_ROLE };
