#!/usr/bin/env node
// Creates the demo users in Keycloak, and a permission set in each component that they may use. See USERS.md.
import crypto from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { only } from '../ServiceCatalogManagement/tests/keycloak.mjs';
import { clientOf, components, connect, giveRoles, interfaces, limitTokens, main, removeEmptySets, setting, storeSets, withToken } from './connection.mjs';
import { ADMINISTRATOR_ROLE, INTERFACES, permissionSet, rolesOf, users } from './users.mjs';

const PASSWORD_FILE = setting('PASSWORD_FILE');

/** The client that people sign in with, for a Service Catalog UI that the Canvas does not set one up for. */
async function addSignInClient(kc, clientId) {
  const url = setting('UI_URL', 'http://localhost:8080');
  const secret = process.env.UI_CLIENT_SECRET;
  const client = {
    clientId, name: 'Service Catalog UI', publicClient: !secret, ...(secret && { secret }),
    standardFlowEnabled: true, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
    redirectUris: [`${url}/auth/callback`], webOrigins: [],
    attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': `${url}/` }
  };
  const [known] = await kc('GET', `/clients?clientId=${encodeURIComponent(clientId)}`);
  await kc(known ? 'PUT' : 'POST', known ? `/clients/${known.id}` : '/clients', client);
  console.log(`${known ? 'Updated' : 'Created'} the sign-in client ${clientId}`);
}

await main(async () => {
  const kc = await connect();
  const find = username => `/users?exact=true&username=${username}`;
  const kept = [];
  for (const { username, keep } of users) if (keep && (await kc('GET', find(username))).length) kept.push(username);
  const wanted = users.filter(({ username }) => !kept.includes(username));

  await withToken(kc, () => [ADMINISTRATOR_ROLE], async token => {
    for (const { name, kind, sets } of components) {
      const [may, mayNot] = [true, false].map(wants => wanted.filter(({ access }) => Boolean(access?.[kind]) === wants));
      await storeSets({ sets }, may.map(user => permissionSet(user, kind)), token);
      for (const removed of await removeEmptySets(kc, { name, sets }, mayNot.map(({ username }) => username), token)) {
        console.log(`${name}: removed ${removed}, which had no permissions`);
      }
      console.log(`${name}: the permission sets are as in users.mjs`);
    }
  });

  if (process.env.UI_CLIENT_ID) await addSignInClient(kc, process.env.UI_CLIENT_ID);

  // Reinstalling an interface removes its roles, so everyone gets those again
  const openInterfaces = async (user, id) => {
    for (const { name, kind } of interfaces) {
      if (user.interfaces.includes(kind)) await giveRoles(kc, id, await clientOf(kc, name), [process.env.UI_ROLE || INTERFACES[kind]]);
    }
  };

  for (const username of kept) {
    await openInterfaces(users.find(user => user.username === username), (await only(kc, find(username), `user ${username}`)).id);
    console.log(`The user ${username} already exists. Only its roles for the interfaces were checked`);
  }
  for (const user of wanted) {
    const { username, firstName, lastName } = user;
    if ((await kc('GET', find(username))).length > 0) {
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
    const { id } = await only(kc, find(username), `user ${username}`);
    for (const { name, kind } of components) await giveRoles(kc, id, await clientOf(kc, name), rolesOf(user, kind));
    await openInterfaces(user, id);
  }
  await limitTokens(kc);
});
