#!/usr/bin/env node
// Lets the components call each other. In Keycloak, a component gets a role on the client of each component
// that it depends on. The Canvas then gives it the address of that component's APIs. See README.md.
import { clientOf, complete, components, connect, giveRoles, interfaces, main, storeSets, withToken } from './connection.mjs';
import { ADMINISTRATOR_ROLE, connections, permissionSet } from './users.mjs';

await main(async () => {
  const kc = await connect();
  const found = [...components, ...interfaces];

  // The roles of a component that calls others as itself need permissions there
  await withToken(kc, () => [ADMINISTRATOR_ROLE], async token => {
    for (const component of components) {
      const sets = connections.filter(({ access }) => access?.[component.kind]).map(connection => permissionSet(connection, component.kind));
      if (sets.length) await storeSets(component, sets, token);
    }
  });

  for (const { kind, username: role, to } of connections) {
    for (const { name } of found.filter(each => each.kind === kind)) {
      const { id } = await clientOf(kc, name);
      const account = await kc('GET', `/clients/${id}/service-account-user`);
      for (const target of components.filter(each => to.includes(each.kind))) {
        await giveRoles(kc, account.id, await clientOf(kc, target.name), [role]);
        console.log(`${name} has the role ${role} on ${target.name}`);
      }
    }
  }
  await complete(found.map(({ name }) => name));
});
