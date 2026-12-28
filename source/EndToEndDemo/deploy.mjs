#!/usr/bin/env node
// Installs the components and the interfaces of the demo on an ODA Canvas, from the charts in this repository,
// or upgrades the ones that are there. See README.md.
import path from 'node:path';
import { complete, components, connect, interfaces, KEYCLOAK_URL, main, NAMESPACE, REALM, run, setting, until } from './connection.mjs';

const CHARTS = {
  servicecatalogmanagement: 'ServiceCatalogManagement',
  productcatalogmanagement: 'ProductCatalog',
  productordercaptureandvalidation: 'ProductOrderCaptureAndValidation',
  productinventory: 'ProductInventory',
  serviceinventory: 'ServiceInventory',
  servicecatalogui: 'ServiceCatalogUI',
  productcatalogui: 'ProductCatalogUI',
  productordercaptureui: 'ProductOrderCaptureUI',
  inventoryui: 'InventoryUI'
};
const chartOf = kind => path.join(import.meta.dirname, '../../charts', CHARTS[kind]);

// Keycloak as the pods reach it. Browsers reach it at KEYCLOAK_URL, which is also the issuer of their tokens.
const INTERNAL_URL = setting('KEYCLOAK_INTERNAL_URL', 'http://canvas-keycloak.canvas.svc.cluster.local:8083/auth');
const checksTokens = [
  '--set', 'security.authorization.mode=enforce',
  '--set', `security.authorization.issuer=${KEYCLOAK_URL}/realms/${REALM}`,
  '--set', `security.authorization.jwksUrl=${INTERNAL_URL}/realms/${REALM}/protocol/openid-connect/certs`
];
// Istio must not change the host name that Keycloak puts in the tokens
const signsIn = ['--set-string', `podAnnotations.traffic\\.sidecar\\.istio\\.io/excludeOutboundPorts=${new URL(INTERNAL_URL).port || 80}`];

// What the demo needs from the Canvas, by the resource that shows that it is there
const NEEDED = { 'components.oda.tmforum.org': 'an ODA Canvas', 'exposeduis.oda.tmforum.org': 'the user interface operator' };

await main(async () => {
  console.log(`Installing on the cluster ${run('kubectl', ['config', 'current-context']).trim()}, in the namespace ${NAMESPACE}`);
  const resources = run('kubectl', ['get', 'crd', '-o', 'name']);
  for (const [name, what] of Object.entries(NEEDED)) {
    if (!resources.includes(`/${name}\n`)) throw new Error(`The cluster does not have ${what}. README.md lists what the demo needs`);
  }
  const kc = await connect(); // before the changes, so that a wrong password stops here

  const install = ({ name, release, kind }, options) => {
    run('helm', ['upgrade', '--install', release, chartOf(kind), '-n', NAMESPACE, '--create-namespace', ...options]);
    console.log(`${name}: installed`);
  };
  components.forEach(component => install(component, checksTokens));
  interfaces.forEach(each => install(each, signsIn));

  // connect.mjs and setup.mjs give roles on these clients
  for (const { name } of [...components, ...interfaces]) {
    await until(`the Keycloak client ${name}, which the Canvas creates`, async () => (await kc('GET', `/clients?clientId=${encodeURIComponent(name)}`)).length > 0);
  }
  // The others wait for the APIs that they depend on, which connect.mjs connects
  await complete(components.filter(({ kind }) => kind !== 'productordercaptureandvalidation').map(({ name }) => name));
  console.log('Now run connect.mjs');
});
