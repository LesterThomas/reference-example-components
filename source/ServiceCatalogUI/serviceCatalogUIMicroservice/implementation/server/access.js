// What a signed-in person may do, worked out from the component's permission sets (TMF672).
//
// The component's own APIs enforce catalog permissions. This copy of the rules lets the
// interface hide what a role does not allow, and covers the service level API, which does not
// check tokens itself. The rules are in the Service Catalog Management source README.
const ORGANIZATION_LIMIT = 'organizationId';
const CATALOG_CONTENT = ['serviceCatalog', 'serviceCategory', 'serviceCandidate', 'serviceSpecification'];
const PERMISSION_SETS = 'permissionSpecificationSet';
const CACHE_MS = 10000;
const TIMEOUT_MS = 3000;

function allows(permission, type) {
  const limits = permission.specificationCharacteristic || [];
  if (limits.some((limit) => limit.name !== ORGANIZATION_LIMIT)) return false;
  const values = limits.flatMap((limit) => limit.characteristicValueSpecification || [])
    .map((value) => value.value).filter((value) => typeof value === 'string' && value !== '');
  if (CATALOG_CONTENT.includes(type)) return values.length > 0;
  if (type === PERMISSION_SETS) return limits.length === 0;
  return limits.length === 0 || values.includes('*');
}

/** The access of a list of roles, as { type: 'Read' | 'ReadWrite' }. A type without access is left out. */
export function accessOf(roles, sets, types, administratorRole) {
  const access = {};
  const permissions = sets.filter((set) => roles.includes(set.involvementRole || set.name))
    .flatMap((set) => set.permissionSpecification || []);
  for (const type of types) {
    const name = type[0].toUpperCase() + type.slice(1);
    const actions = permissions.filter((p) => p.function === name && allows(p, type)).map((p) => String(p.action).toLowerCase());
    if (actions.includes('readwrite')) access[type] = 'ReadWrite';
    else if (actions.includes('read')) access[type] = 'Read';
  }
  // Only the administrator role can change permission sets, whatever the sets themselves say.
  if (roles.includes(administratorRole)) access[PERMISSION_SETS] = 'ReadWrite';
  else if (access[PERMISSION_SETS]) access[PERMISSION_SETS] = 'Read';
  return access;
}

/** Reads the permission sets from the component's internal port, which needs no token. A read is shared for 10 seconds, and logged for whoever caused it. */
export function createSetReader(url) {
  let loading = null;
  let expires = 0;
  return (log) => {
    if (!loading || Date.now() > expires) {
      expires = Date.now() + CACHE_MS;
      const started = Date.now();
      const call = { to: 'component', method: 'GET', path: new URL(url).pathname, started };
      let status;
      const current = fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }).then(async (response) => {
        ({ status } = response);
        const sets = response.ok && await response.json();
        if (!Array.isArray(sets)) throw new Error(`status ${response.status}`);
        log?.add({ ...call, status, text: 'The interface read the permission sets, to work out what your role allows. This internal port needs no token.' });
        return sets;
      });
      current.catch(() => log?.add({ ...call, status, result: 'No answer', rejected: true, text: 'The interface could not read the permission sets.' }));
      // A failed read is not kept.
      current.catch(() => { if (loading === current) loading = null; });
      loading = current;
    }
    return loading;
  };
}
