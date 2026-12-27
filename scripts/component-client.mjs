#!/usr/bin/env node
// Lets a component sign in to Keycloak with the client that the Canvas created for it.
//
// The Canvas creates one client per component, with a service account, but gives the component
// neither the client's secret nor a role for that account. This script does both, for components
// that check tokens (security.authorization in their chart), which use it to look up what the
// listeners of their events may see:
//   1. gives the client's service account the role READER_ROLE on the component;
//   2. stores the client's secret in the Kubernetes Secret that the chart reads;
//   3. restarts the deployments that read it, if it is new or has changed.
// It never prints the secret. Running it again changes nothing.
//
// Needs Node.js 18 or later and kubectl. Settings, from the environment:
//   KEYCLOAK_URL             address of Keycloak, for example http://localhost:8083/auth
//   KEYCLOAK_ADMIN_PASSWORD  password of its administrator
//   COMPONENT_NAMES          the components, separated by commas, as <release name>-<component name>
//   KEYCLOAK_ADMIN           default admin
//   KEYCLOAK_REALM           default odari
//   READER_ROLE              default permissionsReader (security.authorization.readerRole)
//   NAMESPACE                default components
//   KUBE_CONTEXT             default: the current context of kubectl
import { spawnSync } from 'node:child_process';
import { administer, clientRole, only } from '../source/ServiceCatalogManagement/tests/keycloak.mjs';

function setting(name, fallback) {
  const value = process.env[name] || fallback;
  if (value) return value.replace(/\/$/, '');
  console.error(`Set ${name}. The start of this script lists the settings.`);
  process.exit(2);
}

const NAMESPACE = setting('NAMESPACE', 'components');
const READER_ROLE = setting('READER_ROLE', 'permissionsReader');

function kubectl(args, input) {
  const context = process.env.KUBE_CONTEXT ? ['--context', process.env.KUBE_CONTEXT] : [];
  const { status, stdout, stderr, error } = spawnSync('kubectl', [...context, '-n', NAMESPACE, ...args], { input, encoding: 'utf8' });
  if (error) throw error;
  // Not the arguments or the input: they can hold the secret
  if (status !== 0) throw new Error(`kubectl ${args[0]} failed: ${stderr.trim()}`);
  return stdout;
}

/** The deployments that read the Secret. No others are restarted, and above all not the database. */
function readersOf(secretName) {
  const { items } = JSON.parse(kubectl(['get', 'deployments', '-o', 'json']));
  return items.filter(item => item.spec.template.spec.containers.some(container =>
    (container.env || []).some(({ valueFrom }) => valueFrom?.secretKeyRef?.name === secretName))).map(item => item.metadata.name);
}

async function setUp(kc, component) {
  const client = await only(kc, `/clients?clientId=${encodeURIComponent(component)}`, `client ${component}`);
  if (client.publicClient || !client.serviceAccountsEnabled) throw new Error(`the client ${component} has no service account, so it cannot sign in`);

  const account = await kc('GET', `/clients/${client.id}/service-account-user`);
  await kc('POST', `/users/${account.id}/role-mappings/clients/${client.id}`, [await clientRole(kc, client, READER_ROLE)]);
  console.log(`${component}: its own client has the role ${READER_ROLE}`);

  const { value } = await kc('GET', `/clients/${client.id}/client-secret`);
  if (!value) throw new Error(`the client ${component} has no secret`);
  const name = `${component}-keycloak-client`;
  const data = { 'client-secret': Buffer.from(value).toString('base64') };
  const found = kubectl(['get', 'secret', name, '--ignore-not-found', '-o', 'json']);
  if (found && JSON.parse(found).data?.['client-secret'] === data['client-secret']) {
    console.log(`${component}: the Secret ${name} is up to date`);
    return;
  }
  // "create" and "replace" keep no copy of the content in an annotation, as "apply" does
  kubectl([found ? 'replace' : 'create', '-f', '-'], JSON.stringify({
    apiVersion: 'v1', kind: 'Secret', type: 'Opaque', data,
    metadata: { name, namespace: NAMESPACE, labels: { 'oda.tmforum.org/componentName': component } }
  }));
  console.log(`${component}: the Secret ${name} was ${found ? 'updated' : 'created'}`);
  for (const deployment of readersOf(name)) {
    kubectl(['rollout', 'restart', `deployment/${deployment}`]);
    console.log(`${component}: restarted ${deployment}`);
  }
}

try {
  const components = setting('COMPONENT_NAMES').split(',').map(name => name.trim()).filter(Boolean);
  const kc = await administer({
    url: setting('KEYCLOAK_URL'), realm: setting('KEYCLOAK_REALM', 'odari'),
    username: setting('KEYCLOAK_ADMIN', 'admin'), password: setting('KEYCLOAK_ADMIN_PASSWORD')
  });
  for (const component of components) await setUp(kc, component);
} catch (error) {
  console.error(error.cause ? `${error.message}: ${error.cause.message || error.cause.code}` : error.message);
  process.exitCode = 1;
}
