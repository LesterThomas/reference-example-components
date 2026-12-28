#!/usr/bin/env node
// Checks what each demo user can see and change in running components that enforce access. It uses the
// roles that the user has in Keycloak, not the password, and deletes the records that it creates. See USERS.md.
import { call } from '../ServiceCatalogManagement/tests/keycloak.mjs';
import { asUser, components, connect, main } from './connection.mjs';
import { COMPONENTS, LOADER, MVNO, ORDERED_BY, PARTNER, permissionSet, users, VODAFONE } from './users.mjs';

const ORGANIZATIONS = [VODAFONE, PARTNER, MVNO];

let passed = 0;
const failures = [];
function check(what, actual, expected) {
  if (actual === expected) passed += 1;
  else failures.push(`${what}: expected ${expected}, got ${actual}`);
}
const ORDERS = 'productordercaptureandvalidation';
const owned = (body, id) => ({ ...body, relatedParty: [{ id, name: id, role: 'Owner', '@referredType': 'Organization' }] });

await main(async () => {
  const kc = await connect();
  const as = (username, action) => asUser(kc, username, action);

  await as(LOADER, async loader => {
    const made = [];
    try {
      for (const { name, kind, url } of components) for (const organization of ORGANIZATIONS) {
        const create = async (username, token, expected) => {
          const { status, body } = await call('POST', url, { token, body: owned(COMPONENTS[kind].check.body, organization) });
          check(`${name}: ${username} creates a record of ${organization}`, status, expected);
          if (status === 201) made.push({ name, organization, username, url: `${url}/${body.id}`, id: body.id });
        };
        if (kind !== ORDERS) {
          await create(LOADER, loader, 201);
        } else {
          await create(LOADER, loader, 403); // it covers every organization, and an order belongs to the one of its user
          const buyer = ORDERED_BY[organization];
          if (buyer) await as(buyer, token => create(buyer, token, 201));
        }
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
          // Without a role in the component, the token is not meant for it
          const none = user.administrator ? 403 : 401;
          const { body } = COMPONENTS[kind].check;
          const records = made.filter(record => record.name === name);
          const mine = ({ organization }) => ['*', organization].includes(user.organization);

          const list = await call('GET', url, { token });
          check(`${who} lists`, list.status, level ? 200 : none);
          const seen = level ? (list.body || []).map(({ id }) => id) : [];
          for (const record of records) {
            const visible = Boolean(level) && mine(record);
            check(`${who} sees the record of ${record.organization} in the list`, seen.includes(record.id), visible);
            check(`${who} reads the record of ${record.organization}`, await status('GET', record.url), !level ? none : visible ? 200 : 404);
            const change = !level ? none : level !== 'ReadWrite' ? 403 : mine(record) ? 200 : 404;
            // The order API wants the items in every change
            const patch = { description: 'Changed', ...(body.productOrderItem && { productOrderItem: body.productOrderItem }) };
            check(`${who} changes the record of ${record.organization}`, await status('PATCH', record.url, patch), change);
            // A user's own record is still needed, so only the ones that must be refused are deleted here
            if (change !== 200) check(`${who} deletes the record of ${record.organization}`, await status('DELETE', record.url), change);
          }

          if (kind === ORDERS && level === 'ReadWrite') {
            const customer = { id: 'access-check', name: 'Access check', role: 'Customer', '@referredType': 'Individual' };
            const { status: placed, body: order } = await call('POST', url, { token, body: { ...body, relatedParty: [customer] } });
            check(`${who} places an order without naming an owner`, placed, 201);
            const parties = (order?.relatedParty || []).map(({ role, id }) => `${role} ${id}`).sort().join();
            check(`${who} is the reason for the owner of the order`, parties, `Customer access-check,Owner ${user.organization}`);
            if (placed === 201) check(`${who} deletes that order`, await status('DELETE', `${url}/${order.id}`), 204);
          }

          for (const organization of ORGANIZATIONS) {
            const allowed = level === 'ReadWrite' && organization === user.organization;
            const created = await call('POST', url, { token, body: owned(body, organization) });
            check(`${who} creates a record for ${organization}`, created.status, allowed ? 201 : level ? 403 : none);
            if (created.status !== 201) continue;
            check(`${who} deletes the record that it created`, await status('DELETE', `${url}/${created.body.id}`), 204);
          }

          // Only the administrator changes permission sets. Everyone else reads only their own
          const { status: listed, body: visibleSets } = await call('GET', sets, { token });
          check(`${who} lists permission sets`, listed, level || user.administrator ? 200 : 401);
          if (listed !== 200) continue;
          const names = (visibleSets || []).map(set => set.name);
          if (user.administrator) check(`${who} sees the permission sets of others`, names.includes('group-auditor'), true);
          else check(`${who} sees only its own permission set`, names.join(), user.username);
          const target = user.administrator ? visibleSets.find(set => set.name === 'group-auditor') : visibleSets?.[0];
          const { description } = permissionSet(users.find(({ username }) => username === target?.name) || user, kind);
          check(`${who} changes a permission set`, await status('PATCH', `${sets}/${target?.id}`, { '@type': 'PermissionSpecificationSet', description }), user.administrator ? 200 : 403);
        }
      });
    } finally {
      for (const { name, organization, username, url } of made) {
        const remove = async token => check(`${name}: ${username} deletes the record of ${organization}`, (await call('DELETE', url, { token })).status, 204);
        await (username === LOADER ? remove(loader) : as(username, remove));
      }
    }
  });
  failures.forEach(failure => console.error(`FAILED ${failure}`));
  console.log(`${passed} of ${passed + failures.length} checks passed`);
  if (failures.length > 0) process.exitCode = 1;
});
