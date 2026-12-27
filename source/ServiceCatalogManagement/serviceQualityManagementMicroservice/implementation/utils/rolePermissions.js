'use strict';

const axios = require('axios');

const {TError, TErrorEnum} = require('./errorUtils');

/**
 * Looks up what a role may do in the component's TMF672 permission specification sets.
 * This is the only file that knows how a permission is written down.
 *
 * "function" is the class name of a resource and "action" is Read or ReadWrite. Permissions on
 * catalog content and service levels also need a characteristic that lists the ids of the
 * organizations whose catalogs the role covers, or "*" for every catalog.
 */
const ORGANIZATION_LIMIT = 'organizationId';
const ALL_ORGANIZATIONS = '*';

const LIMITED_BY_ORGANIZATION = ['ServiceCatalog', 'ServiceCategory', 'ServiceCandidate', 'ServiceSpecification',
  'ServiceLevelSpecification', 'ServiceLevelObjective'];
const CACHE_MS = 10000;
const TIMEOUT_MS = 3000;

/** What a set of roles allows, combined. Organizations are "*" or an array of ids. */
class Grants {
  constructor(permissions) {
    this.permissions = permissions;
  }

  /** The organizations that the action covers, or null if it is not allowed at all. */
  organizations(resource, action) {
    const matching = this.permissions.filter(p => p.resource === resource && (action === 'Read' || p.write));
    if (matching.length === 0) return null;
    if (matching.some(p => p.organizations === ALL_ORGANIZATIONS)) return ALL_ORGANIZATIONS;
    return [...new Set([].concat(...matching.map(p => p.organizations)))];
  }

  /** Whether anything at all can be changed. */
  canWrite() {
    return this.permissions.some(p => p.write);
  }

  isEmpty() {
    return this.permissions.length === 0;
  }
}

/** One stored permission in the form that Grants uses, or null if it grants nothing. */
function parsePermission(permission) {
  const resource = permission.function;
  const action = String(permission.action || '').toLowerCase();
  if (!resource || !['read', 'readwrite'].includes(action)) return null;

  // A limit that this component cannot apply must not be read as "no limit"
  const limits = permission.specificationCharacteristic || [];
  if (limits.some(limit => limit.name !== ORGANIZATION_LIMIT)) return null;

  const values = [].concat(...limits.map(limit => limit.characteristicValueSpecification || []))
    .map(value => value.value).filter(value => typeof value === 'string' && value !== '');
  const all = values.includes(ALL_ORGANIZATIONS);

  if (LIMITED_BY_ORGANIZATION.includes(resource)) {
    if (values.length === 0) return null;
  } else if (limits.length > 0 && !all) {
    return null; // jobs belong to no organization, so they cannot be limited to one
  }
  const organizations = all || !LIMITED_BY_ORGANIZATION.includes(resource) ? ALL_ORGANIZATIONS : values;
  return { resource, write: action === 'readwrite', organizations };
}

/**
 * @param {string} url - the permissionSpecificationSet collection of the TMF672 API
 * @returns a function that gives the Grants of a list of role names
 */
function createRoleLookup(url) {
  let loading = null;
  let expires = 0;

  // A failed load is not kept, and an old answer is never reused after it expires,
  // so that a permission that was taken away does not come back.
  function permissionSets() {
    if (!loading || Date.now() > expires) {
      expires = Date.now() + CACHE_MS;
      const current = axios.get(url, { timeout: TIMEOUT_MS }).then(response => {
        if (!Array.isArray(response.data)) throw new Error('the answer is not a list');
        return response.data;
      });
      current.catch(() => { if (loading === current) loading = null; });
      loading = current;
    }
    return loading;
  }

  return async function grantsFor(roles) {
    if (roles.length === 0) return new Grants([]);
    let sets;
    try {
      sets = await permissionSets();
    } catch (error) {
      console.log('rolePermissions: could not read ' + url + ': ' + error.message);
      throw new TError(TErrorEnum.SERVICE_UNAVAILABLE, 'The permissions of the role could not be read');
    }
    const permissions = [].concat(...sets
      .filter(set => roles.includes(set.involvementRole || set.name))
      .map(set => set.permissionSpecification || []));
    return new Grants(permissions.map(parsePermission).filter(Boolean));
  };
}

module.exports = { createRoleLookup, Grants, parsePermission, ALL_ORGANIZATIONS };
