// What a signed-in person may do, as { type: 'Read' | 'ReadWrite' }. A type without access is left out.
//
// The entry points of the TMF633 and TMF672 APIs list the operations that the person's token
// allows. The TMF657 API does not check tokens, so its entry point is the same for everyone. For
// its resources, the interface applies the permission sets (TMF672) of the person's roles itself.

/** The access that an API's entry point shows. */
export function accessInLinks(links, types) {
  const access = {};
  for (const type of types) {
    const methods = Object.values(links).filter(({ href }) => String(href).endsWith(`/${type}`)).map(({ method }) => method);
    if (methods.includes('POST')) access[type] = 'ReadWrite';
    else if (methods.includes('GET')) access[type] = 'Read';
  }
  return access;
}

/** The access that permission sets give a list of roles, on resources that belong to no organization. */
export function accessInSets(sets, types, roles) {
  const access = {};
  const permissions = sets.filter((set) => roles.includes(set.involvementRole || set.name))
    .flatMap((set) => set.permissionSpecification || []).filter(coversEveryOrganization);
  for (const type of types) {
    const name = type[0].toUpperCase() + type.slice(1);
    const actions = permissions.filter((p) => p.function === name).map((p) => String(p.action).toLowerCase());
    if (actions.includes('readwrite')) access[type] = 'ReadWrite';
    else if (actions.includes('read')) access[type] = 'Read';
  }
  return access;
}

/** A permission with a limit grants nothing here, unless the limit is "*". The component's APIs have the same rule. */
function coversEveryOrganization({ specificationCharacteristic: limits = [] }) {
  return limits.every(({ name }) => name === 'organizationId')
    && (limits.length === 0 || limits.some((limit) => (limit.characteristicValueSpecification || []).some(({ value }) => value === '*')));
}
