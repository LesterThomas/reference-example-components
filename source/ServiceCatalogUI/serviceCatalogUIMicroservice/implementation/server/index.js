import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { RESOURCE_TYPES, createHandler } from './handler.js';

const release = process.env.CATALOG_RELEASE_NAME || 'r1';
const component = process.env.CATALOG_COMPONENT_NAME || `${release}-servicecatalogmanagement`;

const upstreams = {
  catalog: process.env.SERVICE_CATALOG_URL
    || `http://${release}-svcatapi:8080/${component}/tmf-api/serviceCatalogManagement/v4`,
  quality: process.env.SERVICE_QUALITY_URL
    || `http://${release}-svcqualapi:8080/${component}/tmf-api/serviceQualityManagement/v4`,
  permissions: process.env.PERMISSIONS_URL
    || `http://${release}-permissionspecapi:8080/${component}/rolesAndPermissionsManagement/v5`,
};

const basePath = process.env.BASE_PATH || '';
const issuer = process.env.OIDC_ISSUER;

// Without an issuer there is no sign-in, and the interface passes on the Authorization header it receives.
let auth;
if (issuer) {
  if (!process.env.PUBLIC_URL) throw new Error('PUBLIC_URL is required when OIDC_ISSUER is set');
  auth = createAuth({
    issuer,
    internalUrl: process.env.OIDC_INTERNAL_URL,
    clientId: process.env.OIDC_CLIENT_ID || 'service-catalog-ui',
    clientSecret: process.env.OIDC_CLIENT_SECRET,
    publicUrl: process.env.PUBLIC_URL,
    prefix: basePath.replace(/^\/*|\/*$/g, '').replace(/^(?=.)/, '/'),
    componentClientId: process.env.CATALOG_CLIENT_ID || component,
    administratorRole: process.env.ADMINISTRATOR_ROLE || 'permissionsAdministrator',
    permissionsUrl: process.env.PERMISSIONS_INTERNAL_URL
      || `http://${release}-permissionspecapi-internal:8081/${component}/rolesAndPermissionsManagement/v5/permissionSpecificationSet`,
    types: RESOURCE_TYPES,
  });
}

const handler = createHandler({
  auth,
  upstreams,
  component,
  basePath,
  staticDir: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist'),
});

const port = Number(process.env.PORT || 8080);
const server = http.createServer(handler);
server.listen(port, () => {
  console.log(`Service catalog UI for ${component} is listening on port ${port}`);
  console.log(issuer ? `  sign-in with ${issuer}` : '  no sign-in');
  for (const [name, url] of Object.entries(upstreams)) console.log(`  /api/${name} -> ${url}`);
});

// Node as PID 1 ignores SIGTERM unless it is handled, which would delay pod shutdown.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  });
}
