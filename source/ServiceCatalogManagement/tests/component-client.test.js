'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

// How the component calls other components as itself (utils/componentClient.js and downstreamAPI.js), with
// a stand-in for Keycloak, for the Canvas's inventory of dependent APIs and for another component.
const root = path.join(__dirname, '../../..');
const utils = path.join(__dirname, '../serviceCatalogMicroservice/implementation/utils');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'component-client-'));
const log = [];
let server, url, tokens, calls, accepted, lifetime, componentClient, downstream;

const credentials = secret => Object.entries({ client_id: 'c1', client_secret: secret }).forEach(([name, value]) => fs.writeFileSync(path.join(dir, name), value + '\n'));
const load = () => {
  for (const name of ['componentClient', 'downstreamAPI']) delete require.cache[path.join(utils, name + '.js')];
  componentClient = require(path.join(utils, 'componentClient.js'));
  downstream = require(path.join(utils, 'downstreamAPI.js'));
};

before(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      const answer = (status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
      if (req.url === '/token') {
        const form = Object.fromEntries(new URLSearchParams(data));
        if (form.grant_type !== 'client_credentials' || form.client_id !== 'c1' || form.client_secret !== 's1') return answer(401, {});
        tokens++;
        return answer(200, { access_token: 'token-' + tokens, expires_in: lifetime });
      }
      calls.push({ url: req.url, authorization: req.headers.authorization });
      if (req.url === '/info/service') {
        return answer(200, [{ serviceCharacteristic: [{ name: 'dependencyName', value: 'downstreamproductcatalog' },
          { name: 'componentName', value: 'c1' }, { name: 'url', value: url + '/other' }] }]);
      }
      if (accepted && !accepted.includes(req.headers.authorization)) return answer(401, {});
      return answer(200, req.url.endsWith('/thing') ? [{ id: '1' }] : { id: '1' });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port;
  Object.assign(process.env, { COMPONENT_NAME: 'c1', COMPONENT_CLIENT_DIR: dir, CANVAS_INFO_HOST_PORT: url.slice(7), CANVAS_INFO_BASEPATH: '/info/', NO_PROXY: '127.0.0.1' });
  console.log = (...args) => { log.push(args.map(arg => typeof arg === 'string' ? arg : require('node:util').inspect(arg, { depth: 9 })).join(' ')); };
});

beforeEach(() => {
  tokens = 0; calls = []; accepted = undefined; lifetime = 300;
  process.env.COMPONENT_CLIENT_TOKEN_URL = url + '/token';
  credentials('s1');
  load();
});

after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true }); });

const toOther = () => calls.filter(call => call.url.startsWith('/other')).map(call => call.authorization);

test('calls to other components carry one token, and the Canvas\'s inventory gets none', async () => {
  const [list, one] = await Promise.all([downstream.listFromDownstreamAPI('thing'), downstream.retrieveFromDownstreamAPI('thing', '1')]);
  assert.deepEqual([list, one], [[{ id: '1' }], { id: '1' }]);
  assert.deepEqual(toOther(), ['Bearer token-1', 'Bearer token-1']);
  assert.deepEqual(calls.filter(call => call.url === '/info/service').map(call => call.authorization), [undefined, undefined]);
});

test('a token that is about to expire is replaced', async () => {
  lifetime = 20;
  await componentClient.request({ url: url + '/other' });
  await componentClient.request({ url: url + '/other' });
  assert.deepEqual(toOther(), ['Bearer token-1', 'Bearer token-2']);
});

test('a refused token is replaced once, so that a new role applies at once', async () => {
  accepted = ['Bearer token-2'];
  assert.equal((await componentClient.request({ url: url + '/other' })).status, 200);
  accepted = [];
  await assert.rejects(componentClient.request({ url: url + '/other' }), error => error.response.status === 401);
  assert.equal(tokens, 3);
});

test('a Secret that appears later is used, and calls have no token until then', async () => {
  for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
  await componentClient.request({ url: url + '/other' });
  credentials('s1');
  load(); // instead of waiting for the next attempt
  await componentClient.request({ url: url + '/other' });
  assert.deepEqual(toOther(), [undefined, 'Bearer token-1']);
});

test('without a token endpoint, calls have no token', async () => {
  delete process.env.COMPONENT_CLIENT_TOKEN_URL;
  load();
  assert.equal((await downstream.listFromDownstreamAPI('thing')).length, 1);
  assert.deepEqual(toOther(), [undefined]);
  await assert.rejects(componentClient.authorization());
});

test('neither the secret nor a token is logged when a call fails', async () => {
  accepted = [];
  credentials('a-wrong-secret');
  await downstream.retrieveFromDownstreamAPI('thing', '1');
  credentials('s1');
  load();
  await downstream.retrieveFromDownstreamAPI('thing', '1');
  assert.ok(log.some(line => line.includes('could not sign in')));
  for (const line of log) assert.doesNotMatch(line, /a-wrong-secret|token-\d|\bs1\b/);
});

// These have the version for any OpenID Connect provider, which the other components do not have yet
const GENERIC = ['source/ProductOrderCaptureAndValidation/', 'source/ProductCatalog/permissionSpecificationSetMicroservice/'];

test('every component has the same copy', () => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'source', 'skills'], { cwd: root, encoding: 'utf8' }).split('\n').filter(file => file.endsWith('/componentClient.js'));
  assert.ok(files.length > 9);
  const expected = fs.readFileSync(path.join(utils, 'componentClient.js'), 'utf8');
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const generic = files.filter(file => GENERIC.some(start => file.startsWith(start)));
  assert.equal(generic.length, GENERIC.length);
  assert.equal(read(generic[1]), read(generic[0]));
  for (const file of files) if (!generic.includes(file)) assert.equal(read(file), expected, file);
});
