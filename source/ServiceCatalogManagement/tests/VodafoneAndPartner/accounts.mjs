#!/usr/bin/env node
// Sets up accounts for the Service Catalog UI that match this folder's sample data. See README.md.
import crypto from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { administer, clientRole, must, only } from '../keycloak.mjs';

const ADMINISTRATOR = 'catalog-administrator';
const CATALOG_CONTENT = ['ServiceCatalog', 'ServiceCategory', 'ServiceCandidate', 'ServiceSpecification'];
const SERVICE_LEVELS = ['ServiceLevelObjective', 'ServiceLevelSpecification'];
const OWNED = [...CATALOG_CONTENT, ...SERVICE_LEVELS]; // these belong to an organization
const JOBS = ['ImportJob', 'ExportJob'];

function setting(name, fallback) {
  const value = process.env[name] || fallback;
  if (value) return value.replace(/\/$/, '');
  console.error(`Set ${name}. README.md lists the settings.`);
  process.exit(2);
}

const COMPONENT = setting('COMPONENT_NAME', 'r1-servicecatalogmanagement');
const SETS = `${setting('ROLES_URL', `${setting('BASE_URL', 'https://localhost')}/${COMPONENT}/rolesAndPermissionsManagement/v5`)}/permissionSpecificationSet`;
const KEYCLOAK_URL = setting('KEYCLOAK_URL');
const REALM = setting('KEYCLOAK_REALM', 'odari');
const CLIENT_ID = setting('AUTHORIZATION_CLIENT_ID', COMPONENT);
const ADMINISTRATOR_ROLE = setting('ADMINISTRATOR_ROLE', 'permissionsAdministrator');
const UI_CLIENT_ID = setting('UI_CLIENT_ID', 'service-catalog-ui');
const UI_URL = setting('UI_URL', 'http://localhost:8080');
// The interface as an ODA Component. Everyone gets its role, which opens the interface.
const UI_COMPONENT_NAME = (process.env.UI_COMPONENT_NAME || '').trim();
const UI_ROLE = setting('UI_ROLE', 'catalogUIUser');
const PASSWORD_FILE = setting('PASSWORD_FILE');

function permissionSet(name, description, action, organization, functions) {
  return {
    '@type': 'PermissionSpecificationSet', '@baseType': 'PermissionSpecificationSet', name, involvementRole: name, description,
    permissionSpecification: functions.map(fn => ({
      '@type': 'PermissionSpecification', name: `${name}:${fn}:${action}`, function: fn, action,
      ...(OWNED.includes(fn) && { specificationCharacteristic: [{
        '@type': 'CharacteristicSpecification', name: 'organizationId', valueType: 'string',
        characteristicValueSpecification: [{ '@type': 'StringCharacteristicValueSpecification', valueType: 'string', value: organization }]
      }] })
    }))
  };
}

const accounts = [
  {
    username: ADMINISTRATOR, firstName: 'Catalog', lastName: 'Administrator', roles: [ADMINISTRATOR, ADMINISTRATOR_ROLE],
    set: permissionSet(ADMINISTRATOR, 'Reads and changes the catalogs of every organization', 'ReadWrite', '*', [...OWNED, ...JOBS])
  },
  {
    username: 'vodafone-administrator', firstName: 'Vodafone', lastName: 'Administrator', roles: ['vodafone-administrator'],
    set: permissionSet('vodafone-administrator', 'Reads and changes the catalogs of Vodafone', 'ReadWrite', 'vodafone', OWNED)
  },
  {
    username: 'vodafone-user', firstName: 'Vodafone', lastName: 'User', roles: ['vodafone-viewer'],
    set: permissionSet('vodafone-viewer', 'Reads the catalogs of Vodafone', 'Read', 'vodafone', OWNED)
  },
  {
    username: 'partner-user', firstName: 'Partner', lastName: 'User', roles: ['partner-viewer'],
    set: permissionSet('partner-viewer', 'Reads the catalogs of Example Partner Ltd', 'Read', 'example-partner', OWNED)
  }
];

/**
 * What to add to a set that an earlier version of this script created, when service levels were not
 * checked, or null. Everything else in the set stays as it is, because someone may have edited it.
 */
function withServiceLevels(stored, wanted) {
  const current = stored.permissionSpecification || [];
  const limited = permission => (permission.specificationCharacteristic || []).length > 0;
  const missing = SERVICE_LEVELS.filter(fn => !current.some(p => p.function === fn && limited(p)));
  if (missing.length === 0) return null;
  // A permission on service levels without a limit grants nothing
  return current.filter(p => !missing.includes(p.function))
    .concat(wanted.permissionSpecification.filter(p => missing.includes(p.function)));
}

/** Gives the function a token with the administrator role, from a client that exists only for that long. */
async function asAdministrator(kc, component, action) {
  const clientId = `catalog-setup-${crypto.randomUUID()}`;
  const secret = crypto.randomBytes(32).toString('base64url');
  await kc('POST', '/clients', { clientId, secret, publicClient: false, serviceAccountsEnabled: true, standardFlowEnabled: false });
  const client = await only(kc, `/clients?clientId=${clientId}`, `client ${clientId}`);
  try {
    const { id } = await kc('GET', `/clients/${client.id}/service-account-user`);
    await kc('POST', `/users/${id}/role-mappings/clients/${component.id}`, [await clientRole(kc, component, ADMINISTRATOR_ROLE)]);
    const { access_token: token } = await must(200, 'POST', `${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, {
      form: { grant_type: 'client_credentials', client_id: clientId, client_secret: secret }
    });
    return await action(token);
  } finally {
    await kc('DELETE', `/clients/${client.id}`);
  }
}

async function setUp() {
  const kc = await administer({
    url: KEYCLOAK_URL, realm: REALM, username: setting('KEYCLOAK_ADMIN', 'admin'), password: setting('KEYCLOAK_ADMIN_PASSWORD')
  });
  const component = await only(kc, `/clients?clientId=${encodeURIComponent(CLIENT_ID)}`, `client ${CLIENT_ID}`);

  await asAdministrator(kc, component, async token => {
    const existing = await must(200, 'GET', SETS, { token });
    for (const { set } of accounts) {
      const stored = existing.find(({ name }) => name === set.name);
      if (stored) {
        const permissionSpecification = withServiceLevels(stored, set);
        if (permissionSpecification) {
          await must(200, 'PATCH', `${SETS}/${stored.id}`, { token, body: { '@type': stored['@type'] || set['@type'], permissionSpecification } });
        }
        console.log(`The permission set ${set.name} already exists${permissionSpecification ? '. Added its permissions on service levels' : ''}`);
        continue;
      }
      await must(201, 'POST', SETS, { token, body: set });
      console.log(`Created the permission set ${set.name}`);
    }
  });

  const secret = process.env.UI_CLIENT_SECRET;
  const uiClient = {
    clientId: UI_CLIENT_ID, name: 'Service Catalog UI', publicClient: !secret, ...(secret && { secret }),
    standardFlowEnabled: true, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
    redirectUris: [`${UI_URL}/auth/callback`], webOrigins: [],
    attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': `${UI_URL}/` }
  };
  const [known] = await kc('GET', `/clients?clientId=${encodeURIComponent(UI_CLIENT_ID)}`);
  if (known) await kc('PUT', `/clients/${known.id}`, uiClient);
  else await kc('POST', '/clients', uiClient);
  console.log(`${known ? 'Updated' : 'Created'} the sign-in client ${UI_CLIENT_ID}`);

  const ui = UI_COMPONENT_NAME && await only(kc, `/clients?clientId=${encodeURIComponent(UI_COMPONENT_NAME)}`, `client ${UI_COMPONENT_NAME}`);

  for (const { username, firstName, lastName, roles } of accounts) {
    const find = `/users?exact=true&username=${username}`;
    if ((await kc('GET', find)).length > 0) {
      console.log(`The user ${username} already exists, so its password was not changed`);
    } else {
      const password = crypto.randomBytes(12).toString('base64url');
      await kc('POST', '/users', {
        username, firstName, lastName, email: `${username}@example.com`, emailVerified: true, enabled: true,
        credentials: [{ type: 'password', value: password, temporary: false }]
      });
      appendFileSync(PASSWORD_FILE, `${username}  ${password}\n`, { mode: 0o600 });
      console.log(`Created the user ${username}. Its password is in ${PASSWORD_FILE}`);
    }
    const user = await only(kc, find, `user ${username}`);
    const mappings = [];
    for (const role of roles) mappings.push(await clientRole(kc, component, role));
    await kc('POST', `/users/${user.id}/role-mappings/clients/${component.id}`, mappings);
    if (ui) await kc('POST', `/users/${user.id}/role-mappings/clients/${ui.id}`, [await clientRole(kc, ui, UI_ROLE)]);
  }
}

await setUp().catch(error => {
  console.error(error.cause ? `${error.message}: ${error.cause.message || error.cause.code}` : error.message);
  process.exitCode = 1;
});
