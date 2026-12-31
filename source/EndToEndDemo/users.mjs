// The demo users, and what each may do in each component. USERS.md has the same as a table.

export const ADMINISTRATOR_ROLE = process.env.ADMINISTRATOR_ROLE || 'permissionsAdministrator';
export const LOADER = 'catalog-administrator'; // loads the sample data
export const VODAFONE = 'vodafone', PARTNER = 'example-partner', MVNO = 'example-mvno'; // the owners in the sample data
export const ORDERED_BY = { [VODAFONE]: 'vodafone-sales-agent', [MVNO]: 'mvno-buyer' }; // who places the orders in the sample data
const EVERYONE = '*';

// The components, by the end of their names. "owned" are the resources that belong to an organization.
// The others belong to nobody, so only a role for all organizations reaches them. "check" is a resource
// that names its owner itself, with the least that the API accepts.
export const COMPONENTS = {
  servicecatalogmanagement: {
    owned: ['ServiceCatalog', 'ServiceCategory', 'ServiceCandidate', 'ServiceSpecification', 'ServiceLevelObjective', 'ServiceLevelSpecification'],
    others: ['ImportJob', 'ExportJob'],
    check: { path: 'tmf-api/serviceCatalogManagement/v4/serviceCatalog', body: { name: 'Access check' } }
  },
  productcatalogmanagement: {
    owned: ['Catalog', 'Category', 'ProductOffering', 'ProductSpecification', 'ProductOfferingPrice'],
    others: ['Promotion', 'ImportJob', 'ExportJob'],
    check: { path: 'tmf-api/productCatalogManagement/v4/catalog', body: { name: 'Access check' } }
  },
  productordercaptureandvalidation: {
    owned: ['ProductOrder', 'CancelProductOrder'],
    others: [],
    // Without an offering, the component creates no product for it
    check: { path: 'tmf-api/productOrderingManagement/v4/productOrder', body: { description: 'Access check', productOrderItem: [{ id: '1', action: 'add' }] } }
  },
  productinventory: {
    owned: ['Product'],
    others: [],
    check: { path: 'tmf-api/productInventory/v4/product', body: { name: 'Access check', status: 'active' } }
  },
  serviceinventory: {
    owned: ['Service'],
    others: [],
    check: { path: 'tmf-api/serviceInventory/v4/service', body: { name: 'Access check', state: 'active', serviceSpecification: { id: 'access-check' } } }
  }
};

// The user interfaces, by the end of their names, with the role that opens each one
export const INTERFACES = {
  servicecatalogui: 'catalogUIUser',
  productcatalogui: 'productCatalogUIUser',
  productordercaptureui: 'productOrderCaptureUIUser',
  inventoryui: 'inventoryUIUser'
};

const VIEW = 'Read', CHANGE = 'ReadWrite';
const ALL_INTERFACES = Object.keys(INTERFACES);

// "access" leaves out the components where the user may do nothing
export const users = [
  {
    username: 'vodafone-product-manager', firstName: 'Vodafone', lastName: 'Product Manager', organization: VODAFONE,
    description: 'Defines and prices the products that Vodafone sells',
    access: { servicecatalogmanagement: VIEW, productcatalogmanagement: CHANGE },
    interfaces: ['servicecatalogui', 'productcatalogui']
  },
  {
    username: 'vodafone-service-designer', firstName: 'Vodafone', lastName: 'Service Designer', organization: VODAFONE,
    description: 'Defines the services that Vodafone\'s products are made of',
    access: { servicecatalogmanagement: CHANGE, productcatalogmanagement: VIEW, serviceinventory: VIEW },
    interfaces: ['servicecatalogui', 'productcatalogui', 'inventoryui']
  },
  {
    username: 'vodafone-sales-agent', firstName: 'Vodafone', lastName: 'Sales Agent', organization: VODAFONE,
    description: 'Orders products for Vodafone\'s customers',
    access: { productcatalogmanagement: VIEW, productordercaptureandvalidation: CHANGE, productinventory: VIEW },
    interfaces: ['productcatalogui', 'productordercaptureui', 'inventoryui']
  },
  {
    username: 'vodafone-operations', firstName: 'Vodafone', lastName: 'Operations', organization: VODAFONE,
    description: 'Looks after the products and services that Vodafone\'s customers have',
    access: { servicecatalogmanagement: VIEW, productcatalogmanagement: VIEW, productordercaptureandvalidation: VIEW, productinventory: CHANGE, serviceinventory: CHANGE },
    interfaces: ALL_INTERFACES
  },
  {
    username: 'partner-service-manager', firstName: 'Partner', lastName: 'Service Manager', organization: PARTNER,
    description: 'Defines the services that Example Partner Ltd provides',
    access: { servicecatalogmanagement: CHANGE, serviceinventory: VIEW },
    interfaces: ['servicecatalogui', 'inventoryui']
  },
  {
    username: 'mvno-buyer', firstName: 'MVNO', lastName: 'Buyer', organization: MVNO,
    description: 'Orders wholesale products for Example MVNO Ltd',
    access: { productcatalogmanagement: VIEW, productordercaptureandvalidation: CHANGE, productinventory: VIEW },
    interfaces: ['productcatalogui', 'productordercaptureui', 'inventoryui']
  },
  {
    username: 'group-auditor', firstName: 'Group', lastName: 'Auditor', organization: EVERYONE,
    description: 'Reads the data of every organization, and changes nothing',
    access: Object.fromEntries(Object.keys(COMPONENTS).map(kind => [kind, VIEW])),
    interfaces: ALL_INTERFACES
  },
  {
    // Has no permission set, so it sees no business data
    username: 'security-administrator', firstName: 'Security', lastName: 'Administrator', administrator: true, access: null,
    interfaces: ['servicecatalogui']
  },
  {
    // Not for demos: loads the sample data. One that already exists keeps the roles that it has in a component,
    // and gets these only where it has none.
    username: LOADER, firstName: 'Catalog', lastName: 'Administrator', organization: EVERYONE, administrator: true, keep: true,
    description: 'Loads the sample data of every organization',
    // Orders belong to the organization of the user who places them, so the users in ORDERED_BY place those
    access: { ...Object.fromEntries(Object.keys(COMPONENTS).map(kind => [kind, CHANGE])), productordercaptureandvalidation: VIEW },
    interfaces: ALL_INTERFACES
  }
];

// Which components call which others, with the role that lets them. An interface sends the token of the person
// who is signed in, so its own role allows nothing, and only connects the two. Product Order Capture adds
// products as itself, so its role has a permission set there. It reads the catalog with the token of the person
// too, and as itself only when it does not check tokens.
export const connections = [
  { kind: 'servicecatalogui', username: 'service-catalog-ui', to: ['servicecatalogmanagement'] },
  { kind: 'productcatalogui', username: 'product-catalog-ui', to: ['productcatalogmanagement', 'servicecatalogmanagement'] },
  { kind: 'productordercaptureui', username: 'product-order-ui', to: Object.keys(COMPONENTS) },
  { kind: 'inventoryui', username: 'inventory-ui', to: ['productinventory', 'serviceinventory'] },
  {
    kind: 'productordercaptureandvalidation', username: 'product-order-capture', to: ['productcatalogmanagement', 'productinventory'],
    organization: EVERYONE, ownedOnly: true, description: 'Product Order Capture reads the catalogs, and adds products to the inventory',
    access: { productcatalogmanagement: VIEW, productinventory: CHANGE }
  }
];

/** A user's permission set in one kind of component, where the user has access. */
export function permissionSet({ username: name, description, organization, access, ownedOnly }, kind) {
  const action = access[kind];
  const { owned, others } = COMPONENTS[kind];
  const functions = [...owned, ...(organization === EVERYONE && !ownedOnly ? others : [])];
  // The others belong to no organization, so permissions on them take no limit
  const limitOf = fn => owned.includes(fn) && { specificationCharacteristic: [{
    '@type': 'CharacteristicSpecification', name: 'organizationId', valueType: 'string',
    characteristicValueSpecification: [{ '@type': 'StringCharacteristicValueSpecification', valueType: 'string', value: organization }]
  }] };
  return {
    '@type': 'PermissionSpecificationSet', '@baseType': 'PermissionSpecificationSet', name, involvementRole: name, description,
    permissionSpecification: functions.map(fn => ({
      '@type': 'PermissionSpecification', name: `${name}:${fn}:${action}`, function: fn, action, ...limitOf(fn)
    }))
  };
}

/** The roles that a user needs in one kind of component. There is none where the user may do nothing. */
export const rolesOf = (user, kind) => [...(user.access?.[kind] ? [user.username] : []), ...(user.administrator ? [ADMINISTRATOR_ROLE] : [])];
