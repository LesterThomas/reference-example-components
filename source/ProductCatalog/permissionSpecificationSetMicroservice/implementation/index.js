'use strict';
require("dotenv").config();

var path = require('path');
var http = require('http');
var fs = require('fs');
var jsyaml = require('js-yaml');

var oas3Tools = require('oas3-tools');
const entrypointUtils = require('./utils/entrypoint');
const authorization = require('./utils/authorization');
const express = require('express');
var serverPort = process.env.PORT || 8080;

// Get Component instance name from Environment variable and put it at start of API path
let componentName = process.env.COMPONENT_NAME;
if (!componentName) {
  componentName = 'r1-productcatalogmanagement' // for local testing, if not set
}
console.log('ComponentName:'+componentName);

// Load and modify the OAS3 specification to include component name in the API root
const oasFilePath = path.join(__dirname, 'api/TMF672-Roles_And_Permissions-v5.0.0.oas.yaml');
const oasSpec = jsyaml.load(fs.readFileSync(oasFilePath, 'utf8'));

// Update the apiRoot default to include the component name
if (oasSpec.servers && oasSpec.servers[0] && oasSpec.servers[0].variables && oasSpec.servers[0].variables.apiRoot) {
  const originalApiRoot = oasSpec.servers[0].variables.apiRoot.default;
  oasSpec.servers[0].variables.apiRoot.default = `${componentName}/${originalApiRoot}`;
  console.log(`Updated API root from '${originalApiRoot}' to '${oasSpec.servers[0].variables.apiRoot.default}'`);
}

// Write the modified specification to a temporary file
const modifiedOasPath = path.join(__dirname, 'api/TMF672-Roles_And_Permissions-v5.0.0-modified.oas.yaml');
fs.writeFileSync(modifiedOasPath, jsyaml.dump(oasSpec));

// swaggerRouter configuration
var options = {
    routing: {
        controllers: path.join(__dirname, './controllers')
    },
};

// Create Express app first to add custom middleware
const app = express();

// Add entrypoint route before OAS3 tools configuration
const basePath = `/${oasSpec.servers[0].variables.apiRoot.default}`;
console.log('Adding entrypoint at:', basePath);

// Everything after this needs a token when access is enforced, except the paths that authorization.js leaves open
app.use(authorization.middleware(basePath));

// Create routes for entrypoint
app.get(basePath, authorization.entrypoint(basePath), entrypointUtils.entrypoint);
app.get(basePath + '/', authorization.entrypoint(basePath), entrypointUtils.entrypoint);

var expressAppConfig = oas3Tools.expressAppConfig(modifiedOasPath, options);
var oasApp = expressAppConfig.getApp();

// Mount OAS3 routes on the same app
app.use('/', oasApp);

// Initialize the Swagger middleware
http.createServer(app).listen(serverPort, function () {
    console.log('Your server is listening on port %d (http://localhost:%d)', serverPort, serverPort);
    console.log('Swagger-ui is available on http://localhost:%d/docs', serverPort);
});

// A second port for the component's own services, which have no token. It only reads permission
// sets, and must not be exposed through the gateway.
if (process.env.INTERNAL_PORT) {
    const internalApp = express();
    internalApp.use(authorization.internalOnly(basePath));
    internalApp.use('/', oasApp);
    http.createServer(internalApp).listen(process.env.INTERNAL_PORT, function () {
        console.log('Internal read-only server is listening on port %s', process.env.INTERNAL_PORT);
    });
}
