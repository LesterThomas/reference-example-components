#!/usr/bin/env node
// Checks what each demo user can see and change in running components that enforce access. It uses the
// roles that the user has in Keycloak, not the password, and deletes the records that it creates. See README.md.
import { call, only } from '../ServiceCatalogManagement/tests/keycloak.mjs';
import { components, connect, main, withToken } from './connection.mjs';
import { COMPONENTS, MVNO, PARTNER, permissionSet, users, VODAFONE } from './users.mjs';

const LOADER = 'catalog-administrator';
const ORGANIZATIONS = [VODAFONE, PARTNER, MVNO];

let passed = 0;
const failures = [];
function check(what, actual, expected) {
  if (actual === expected) passed += 1;
  else failures.push(`${what}: expected ${expected}, got ${actual}`);
}
const owned = (body, id) => ({ ...body, relatedParty: [{ id, name: id, role: 'Owner', '@referredType': 'Organization' }] });

await main(async () => {
  const kc = await connect();
  /** Gives the function a token with the roles that the user has now. */
  async function as(username, action) {
    const { id } = await only(kc, `/users?exact=true&username=${username}`, `user ${username}. Run setup.mjs first`);
    return withToken(kc, async ({ id: client }) => (await kc('GET', `/users/${id}/role-mappings/clients/${client}`)).map(role => role.name), action);
  }

  await as(LOADER, async loader => {
    const made = [];
    try {
      for (const { name, kind, url } of components) for (const organization of ORGANIZATIONS) {
        const { status, body } = await call('POST', url, { token: loader, body: owned(COMPONENTS[kind].check.body, organization) });
        check(`${name}: ${LOADER} creates a record of ${organization}`, status, 201);
        if (status === 201) made.push({ name, organization, url: `${url}/${body.id}`, id: body.id });
      }
      for (const { name, url, sets } of components) {
        check(`${name}: list without a token`, (await call('GET', url)).status, 401);
        check(`${name}: list with a token that is not valid`, (await call('GET', url, { token: 'not.a.token' })).status, 401);
        check(`${name}: permission sets without a token`, (await call('GET', sets)).status, 401);
      }

      for (const user of users.filter(({ username }) => username !== LOADER)) await as(user.username, async token => {
        for (const { name, kind, url, sets } of components) {
          const who = `${name}: ${user.username}`;
          const status = async (method, target, body) => (await call(method, target, { token, body })).status;
          const level = user.access?.[kind];
          const { body } = COMPONENTS[kind].check;
          const records = made.filter(record => record.name === name);
          const mine = ({ organization }) => ['*', organization].includes(user.organization);

          const list = await call('GET', url, { token });
          check(`${who} lists`, list.status, level ? 200 : 403);
          const seen = level ? (list.body || []).map(({ id }) => id) : [];
          for (const record of records) {
            const visible = Boolean(level) && mine(record);
            check(`${who} sees the record of ${record.organization} in the list`, seen.includes(record.id), visible);
            check(`${who} reads the record of ${record.organization}`, await status('GET', record.url), !level ? 403 : visible ? 200 : 404);
            const change = level !== 'ReadWrite' ? 403 : mine(record) ? 200 : 404;
            // The order API wants the items in every change
            const patch = { description: 'Changed', ...(body.productOrderItem && { productOrderItem: body.productOrderItem }) };
            check(`${who} changes the record of ${record.organization}`, await status('PATCH', record.url, patch), change);
            // A user's own record is still needed, so only the ones that must be refused are deleted here
            if (change !== 200) check(`${who} deletes the record of ${record.organization}`, await status('DELETE', record.url), change);
          }

          for (const organization of ORGANIZATIONS) {
            const allowed = level === 'ReadWrite' && organization === user.organization;
            const created = await call('POST', url, { token, body: owned(body, organization) });
            check(`${who} creates a record for ${organization}`, created.status, allowed ? 201 : 403);
            if (created.status !== 201) continue;
            check(`${who} deletes the record that it created`, await status('DELETE', `${url}/${created.body.id}`), 204);
          }

          // Only the administrator changes permission sets. Everyone else reads only their own
          const { status: listed, body: visibleSets } = await call('GET', sets, { token });
          check(`${who} lists permission sets`, listed, 200);
          const names = (visibleSets || []).map(set => set.name);
          if (user.administrator) check(`${who} sees the permission sets of others`, names.includes('group-auditor'), true);
          else check(`${who} sees only its own permission set`, names.join(), user.username);
          const target = user.administrator ? visibleSets.find(set => set.name === 'group-auditor') : visibleSets?.[0];
          const { description } = permissionSet(users.find(({ username }) => username === target?.name) || user, kind);
          check(`${who} changes a permission set`, await status('PATCH', `${sets}/${target?.id}`, { '@type': 'PermissionSpecificationSet', description }), user.administrator ? 200 : 403);
        }
      });
    } finally {
      for (const { name, organization, url } of made) check(`${name}: ${LOADER} deletes the record of ${organization}`, (await call('DELETE', url, { token: loader })).status, 204);
    }
  });
  failures.forEach(failure => console.error(`FAILED ${failure}`));
  console.log(`${passed} of ${passed + failures.length} checks passed`);
  if (failures.length > 0) process.exitCode = 1;
});
