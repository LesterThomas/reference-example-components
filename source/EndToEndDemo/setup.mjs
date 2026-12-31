#!/usr/bin/env node
// Creates the demo users in Keycloak, and a permission set in each component that they may use. See USERS.md.
import crypto from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { only } from '../ServiceCatalogManagement/tests/keycloak.mjs';
import { clientOf, components, connect, giveRoles, interfaces, limitTokens, main, removeEmptySets, rolesIn, setting, storeSets, withToken } from './connection.mjs';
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
  // A user to keep is left alone in the components where it has roles. Reinstalling a component removes those, so it gets the usual ones there
  const kept = new Map();
  for (const { username, keep } of users) {
    const [known] = keep ? await kc('GET', find(username)) : [];
    if (!known) continue;
    const names = [];
    for (const { name } of components) if ((await rolesIn(kc, known.id, await clientOf(kc, name))).length) names.push(name);
    kept.set(username, names);
  }

  await withToken(kc, () => [ADMINISTRATOR_ROLE], async token => {
    for (const { name, kind, sets } of components) {
      const [may, mayNot] = [true, false].map(wants => users.filter(({ username, access }) => !kept.has(username) && Boolean(access?.[kind]) === wants));
      await storeSets({ sets }, may.map(user => permissionSet(user, kind)), token);
      const again = users.filter(({ username, access }) => access?.[kind] && kept.has(username) && !kept.get(username).includes(name));
      await storeSets({ sets }, again.map(user => permissionSet(user, kind)), token, { change: false });
      for (const removed of await removeEmptySets(kc, { name, sets }, mayNot.map(({ username }) => username), token)) {
        console.log(`${name}: removed ${removed}, which had no permissions`);
      }
      console.log(`${name}: the permission sets are as in users.mjs`);
    }
  });

  if (process.env.UI_CLIENT_ID) await addSignInClient(kc, process.env.UI_CLIENT_ID);

  for (const user of users) {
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
    for (const { name, kind } of components) {
      if (kept.get(username)?.includes(name)) {
        console.log(`${name}: ${username} keeps the roles that it has`);
        continue;
      }
      await giveRoles(kc, id, await clientOf(kc, name), rolesOf(user, kind));
      if (kept.has(username)) console.log(`${name}: ${username} had no roles, so it was given them`);
    }
    // Reinstalling an interface removes its roles, so everyone gets those again
    for (const { name, kind } of interfaces) {
      if (user.interfaces.includes(kind)) await giveRoles(kc, id, await clientOf(kc, name), [process.env.UI_ROLE || INTERFACES[kind]]);
    }
  }
  await limitTokens(kc);
});
