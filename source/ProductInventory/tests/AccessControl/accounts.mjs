#!/usr/bin/env node
// Gives the sample accounts of the Service Catalog their roles in the two inventories. See README.md.
import { must, only } from '../../../ServiceCatalogManagement/tests/keycloak.mjs';
import { ADMINISTRATOR_ROLE, clientOf, components, connect, giveRoles, main, permissionSet, roles, rolesOf, withToken } from './setup.mjs';

const UI_COMPONENT_NAME = (process.env.UI_COMPONENT_NAME || '').trim();
const UI_ROLE = process.env.UI_ROLE || 'inventoryUIUser';

await main(async () => {
  const kc = await connect();
  await withToken(kc, [ADMINISTRATOR_ROLE], async token => {
    for (const { name, type, sets } of components) {
      const existing = await must(200, 'GET', sets, { token });
      for (const role of roles) {
        const known = existing.some(set => set.name === role.name);
        if (!known) await must(201, 'POST', sets, { token, body: permissionSet(role, type) });
        console.log(`${name}: the permission set ${role.name} ${known ? 'already exists' : 'was created'}`);
      }
    }
  });
  const ui = UI_COMPONENT_NAME && await clientOf(kc, UI_COMPONENT_NAME);
  for (const role of roles) for (const username of role.users) {
    const user = await only(kc, `/users?exact=true&username=${username}`, `user ${username}. Create it first, as README.md says`);
    for (const { name } of components) await giveRoles(kc, user, await clientOf(kc, name), rolesOf(role));
    if (ui) await giveRoles(kc, user, ui, [UI_ROLE]);
    console.log(`Gave ${username} the role ${role.name}${ui ? ', and access to the user interface' : ''}`);
  }
});
