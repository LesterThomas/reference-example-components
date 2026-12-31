#!/usr/bin/env node
// Loads the sample data of the demo with the Postman collections of the components, in the order that their
// links need. Add --reload to delete the data first. See README.md.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { must } from '../ServiceCatalogManagement/tests/keycloak.mjs';
import { asUser, components, connect, main, run } from './connection.mjs';
import { LOADER, MVNO, ORDERED_BY, VODAFONE } from './users.mjs';

const reload = process.argv.includes('--reload');
const api = kind => {
  const found = components.find(component => component.kind === kind);
  if (!found) throw new Error(`The data needs a component that ends in ${kind}. See COMPONENT_NAMES in README.md`);
  return found.api;
};
const catalog = `${api('servicecatalogmanagement')}/tmf-api/serviceCatalogManagement/v4`;
const products = `${api('productcatalogmanagement')}/tmf-api/productCatalogManagement/v4`;
const orders = `${api('productordercaptureandvalidation')}/tmf-api/productOrderingManagement/v4`;
const inventory = `${api('productinventory')}/tmf-api/productInventory/v4`;
const services = `${api('serviceinventory')}/tmf-api/serviceInventory/v4`;
const permissions = kind => `${api(kind)}/rolesAndPermissionsManagement/v5`;

// Each finds what it refers to in the ones before it
const COLLECTIONS = [
  { what: 'service catalog', folder: 'ServiceCatalogManagement/tests/VodafoneAndPartner', name: 'VodafoneAndPartner', list: `${catalog}/serviceCatalog`, variables: { baseUrl: catalog } },
  { what: 'product catalog', folder: 'ProductCatalog/tests/RetailandWholesale', name: 'RetailandWholesale', list: `${products}/catalog`,
    variables: { baseUrl: products, permBaseUrl: permissions('productcatalogmanagement'), sc1BaseUrl: catalog } },
  { what: 'orders', buyers: true, folder: 'ProductOrderCaptureAndValidation/tests/RetailandWholesale', name: 'RetailandWholesale', list: `${orders}/productOrder`,
    variables: { baseUrl: orders, permBaseUrl: permissions('productordercaptureandvalidation'), pc1BaseUrl: products } },
  { what: 'services', folder: 'ServiceInventory/tests/VodafoneAndPartner', name: 'VodafoneAndPartner', list: `${services}/service`, variables: { baseUrl: services, sc1BaseUrl: catalog } }
];

await main(async () => {
  const kc = await connect();
  // A token lasts some minutes, so each collection gets its own
  const asLoader = action => asUser(kc, LOADER, action);

  const temporary = mkdtempSync(path.join(os.tmpdir(), 'end-to-end-demo-'));
  /** Runs a collection. The token goes through a file, so that it is not in the list of processes. */
  const newman = async (collection, suffix = '') => {
    if (!collection.buyers) return asLoader(accessToken => runCollection(collection, suffix, { accessToken }));
    return asLoader(accessToken => asUser(kc, ORDERED_BY[VODAFONE], salesAgentToken => asUser(kc, ORDERED_BY[MVNO],
      mvnoBuyerToken => runCollection(collection, suffix, { accessToken, salesAgentToken, mvnoBuyerToken }))));
  };
  const runCollection = ({ folder, name, variables }, suffix, tokens) => {
    const environment = path.join(temporary, 'environment.json');
    const values = Object.entries({ ...variables, ...tokens }).map(([key, value]) => ({ key, value, enabled: true }));
    writeFileSync(environment, JSON.stringify({ name: 'End-to-end demo', values }), { mode: 0o600 });
    const collection = path.join(import.meta.dirname, '..', folder, `${name}${suffix}.postman_collection.json`);
    // A shell, because npx is a script on Windows
    run(`npx --yes newman@6 run "${collection}" -e "${environment}" --insecure --reporter-cli-no-banner --color off`, [], { shell: true, maxBuffer: 1e8 });
  };

  try {
    if (reload) {
      for (const collection of [...COLLECTIONS].reverse()) {
        await newman(collection, '_Cleanup');
        console.log(`Deleted the ${collection.what}`);
      }
      // The products that the orders created stay when the orders go
      await asLoader(async token => {
        for (const { id } of await must(200, 'GET', `${inventory}/product`, { token })) await must(204, 'DELETE', `${inventory}/product/${id}`, { token });
      });
      console.log('Deleted the products');
    }
    for (const collection of COLLECTIONS) {
      const existing = await asLoader(token => must(200, 'GET', collection.list, { token }));
      if (existing.length) {
        console.log(`Kept the ${collection.what}, because there is data already. Use --reload to start again`);
      } else {
        await newman(collection);
        console.log(`Loaded the ${collection.what}`);
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
