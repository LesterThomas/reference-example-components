#!/usr/bin/env node
// Checks two running inventories that enforce access, with a token for each sample role. It deletes
// the records that it creates. See README.md.
import { call } from '../../../ServiceCatalogManagement/tests/keycloak.mjs';
import { components, connect, main, PARTNER, roles, rolesOf, VODAFONE, withToken } from './setup.mjs';

let passed = 0;
const failures = [];
function check(what, actual, expected) {
  if (actual === expected) passed += 1;
  else failures.push(`${what}: expected ${expected}, got ${actual}`);
}
const owned = (body, id) => ({ ...body, relatedParty: [{ id, name: id, role: 'Owner', '@referredType': 'Organization' }] });

await main(async () => {
  const kc = await connect();
  const as = Object.fromEntries(roles.map(role => [role.name, action => withToken(kc, rolesOf(role), action)]));

  await as['inventory-administrator'](admin => as['vodafone-viewer'](vodafone => as['partner-viewer'](async partner => {
    for (const { name, url, sets, body } of components) {
      const status = async (method, target, options) => (await call(method, target, options)).status;
      const made = {};
      try {
        for (const org of [VODAFONE, PARTNER]) {
          const res = await call('POST', url, { token: admin, body: owned(body, org) });
          check(`${name}: the administrator creates a record of ${org}`, res.status, 201);
          made[org] = res.body?.id;
        }
        check(`${name}: list without a token`, await status('GET', url), 401);
        check(`${name}: list with a token that is not valid`, await status('GET', url, { token: 'not.a.token' }), 401);
        check(`${name}: create without a token`, await status('POST', url, { body: owned(body, VODAFONE) }), 401);
        check(`${name}: permission sets without a token`, await status('GET', sets), 401);

        for (const [who, token, own, other] of [['vodafone-viewer', vodafone, VODAFONE, PARTNER], ['partner-viewer', partner, PARTNER, VODAFONE]]) {
          const list = await call('GET', url, { token });
          check(`${name}: ${who} lists`, list.status, 200);
          const seen = (list.body || []).map(({ id }) => id);
          check(`${name}: ${who} sees its own record`, seen.includes(made[own]), true);
          check(`${name}: ${who} does not see the other record`, seen.includes(made[other]), false);
          check(`${name}: ${who} is told the count of what it sees`, list.headers.get('x-total-count'), String(seen.length));
          check(`${name}: ${who} reads its own record`, await status('GET', `${url}/${made[own]}`, { token }), 200);
          check(`${name}: ${who} reads the other record`, await status('GET', `${url}/${made[other]}`, { token }), 404);
          check(`${name}: ${who} creates`, await status('POST', url, { token, body: owned(body, own) }), 403);
          check(`${name}: ${who} changes`, await status('PATCH', `${url}/${made[own]}`, { token, body: { description: 'x' } }), 403);
          check(`${name}: ${who} deletes`, await status('DELETE', `${url}/${made[own]}`, { token }), 403);
        }
        check(`${name}: the administrator changes a record`, await status('PATCH', `${url}/${made[PARTNER]}`, { token: admin, body: { description: 'x' } }), 200);
      } finally {
        for (const id of Object.values(made).filter(Boolean)) check(`${name}: the administrator deletes`, await status('DELETE', `${url}/${id}`, { token: admin }), 204);
      }
    }
  })));
  failures.forEach(failure => console.error(`FAILED ${failure}`));
  console.log(`${passed} of ${passed + failures.length} checks passed`);
  if (failures.length > 0) process.exitCode = 1;
});
