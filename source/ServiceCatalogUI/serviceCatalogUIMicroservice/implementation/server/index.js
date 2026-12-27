import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { createDiscovery, fixedConnection } from './dependencies.js';
import { RESOURCES, createHandler } from './handler.js';

let connection;
let discovery;
if (process.env.CANVAS_INFO_URL) {
  discovery = createDiscovery({
    infoUrl: process.env.CANVAS_INFO_URL,
    componentName: process.env.COMPONENT_NAME,
    // As in the Component resource of the Helm chart.
    names: { catalog: 'servicecatalogmanagement', quality: 'servicequalitymanagement', permissions: 'userrolesandpermissions' },
    localGatewayUrl: process.env.LOCAL_GATEWAY_URL,
  });
  connection = discovery.connection;
} else {
  const release = process.env.CATALOG_RELEASE_NAME || 'r1';
  const component = process.env.CATALOG_COMPONENT_NAME || `${release}-servicecatalogmanagement`;
  connection = fixedConnection(component, {
    catalog: process.env.SERVICE_CATALOG_URL
      || `http://${release}-svcatapi:8080/${component}/tmf-api/serviceCatalogManagement/v4`,
    quality: process.env.SERVICE_QUALITY_URL
      || `http://${release}-svcqualapi:8080/${component}/tmf-api/serviceQualityManagement/v4`,
    permissions: process.env.PERMISSIONS_URL
      || `http://${release}-permissionspecapi:8080/${component}/rolesAndPermissionsManagement/v5`,
  });
}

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
    componentClientId: process.env.CATALOG_CLIENT_ID,
    connection,
    resources: RESOURCES,
  });
}

const handler = createHandler({
  auth,
  connection,
  basePath,
  staticDir: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist'),
});

const port = Number(process.env.PORT || 8080);
const server = http.createServer(handler);
await discovery?.start();
server.listen(port, () => {
  console.log(`Service catalog UI ${connection.component ? `for ${connection.component} ` : ''}is listening on port ${port}`);
  console.log(issuer ? `  sign-in with ${issuer}` : '  no sign-in');
  if (!discovery) for (const [name, url] of Object.entries(connection.upstreams)) console.log(`  /api/${name} -> ${url}`);
});

// Node as PID 1 ignores SIGTERM unless it is handled, which would delay pod shutdown.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  });
}
