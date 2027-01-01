// A throwaway Stalwart on this machine with test accounts and mail, for development
// and the integration tests. Needs STALWART and STALWART_CLI (see ci/tools.sh).
// Nothing here is for a real server: it writes mail and resets nothing safely.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { seed } from './seed.mjs';

const run = promisify(execFile);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** The recovery listener's port is fixed, so only one test server can be starting at a time. */
const RECOVERY = 'http://127.0.0.1:8080';

const portFree = (port) =>
  new Promise((done) => {
    const probe = createServer().once('error', () => done(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)));
  });

async function ready(url, child) {
  for (let tries = 0; tries < 600; tries += 1) {
    if (child.exitCode !== null) break;
    try {
      if ((await fetch(`${url}/healthz/live`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(200);
  }
  throw new Error(`Stalwart did not start at ${url}. Its log is above.`);
}

/**
 * Sets up and starts a server. `publicUrl` is the address the browser uses (a proxy in
 * front of Stalwart), and `redirectUris` are where sign-in may return to.
 */
export async function startStalwart({ port = 8080, publicUrl = `http://127.0.0.1:${port}`, redirectUris = [`${publicUrl}/`], bulk = 1200, webUi = true, relayPort = 0 } = {}) {
  const binary = process.env.STALWART;
  const cli = process.env.STALWART_CLI;
  if (!binary || !cli) throw new Error('Set STALWART and STALWART_CLI to the 1.3.2 server and 2.0.2 cli (see ci/tools.sh).');
  for (const wanted of new Set([8080, port])) {
    if (!(await portFree(wanted))) throw new Error(`Port ${wanted} is in use.`);
  }

  const dir = await mkdtemp(join(tmpdir(), 'parewa-stalwart-'));
  const config = join(dir, 'config.json');
  await writeFile(config, JSON.stringify({ '@type': 'RocksDb', path: `${dir}/db/` }));
  // Made up for this run only, and never written to the repository.
  const password = () => `T-${randomBytes(12).toString('base64url')}`;
  const recovery = randomBytes(24).toString('hex');
  const accounts = {
    asha: { name: 'asha', email: 'asha@example.test', password: password() },
    bikash: { name: 'bikash', email: 'bikash@example.test', password: password() },
  };

  let child = null;
  let log = '';
  const launch = async (url, env) => {
    child = spawn(binary, ['--config', config], {
      env: { ...process.env, STALWART_HOSTNAME: 'mail.example.test', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (log = (log + data).slice(-8000)));
    try {
      await ready(url, child);
    } catch (error) {
      process.stderr.write(log);
      throw error;
    }
  };
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((done) => child.once('exit', done));
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await gone;
    clearTimeout(force);
  };

  // Stalwart downloads its sign-in pages before it listens. Tests that don't need them
  // point that at a closed port, so a slow or missing internet connection costs nothing.
  const offline = webUi ? {} : { HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1' };

  await launch(RECOVERY, { ...offline, STALWART_RECOVERY_MODE: '1', STALWART_RECOVERY_ADMIN: `admin:${recovery}` });
  const user = (account, quota) => ({
    '@type': 'User', name: account.name, domainId: '#d',
    credentials: { 0: { '@type': 'Password', secret: account.password } },
    quotas: { maxDiskQuota: quota },
  });
  const plan = [
    { '@type': 'upsert', object: 'Domain', matchOn: ['name'], value: { d: { name: 'example.test', certificateManagement: { '@type': 'Manual' }, dkimManagement: { '@type': 'Manual' }, dnsManagement: { '@type': 'Manual' } } } },
    { '@type': 'create', object: 'Account', value: { a: user(accounts.asha, 1024 ** 3), b: user(accounts.bikash, 1024 ** 3) } },
    { '@type': 'create', object: 'NetworkListener', value: { h: { name: 'http', bind: { [`127.0.0.1:${port}`]: true }, protocol: 'http', useTls: false } } },
    { '@type': 'update', object: 'SystemSettings', value: { defaultHostname: 'mail.example.test', defaultDomainId: '#d' } },
    // Seeding uploads more messages at once than a person would.
    { '@type': 'update', object: 'Jmap', value: { maxUploadCount: 100000, uploadQuota: 1024 ** 3 } },
    // The tests sign in wrongly on purpose and read a lot from one address.
    { '@type': 'update', object: 'Security', value: { authBanRate: { count: 100000, period: 60000 } } },
    { '@type': 'update', object: 'Http', value: { rateLimitAnonymous: { count: 100000, period: 60000 }, rateLimitAuthenticated: { count: 100000, period: 60000 } } },
    {
      '@type': 'create', object: 'OAuthClient', value: { o: {
        clientId: 'parewa-webmail', description: 'Parewa Mail webmail',
        redirectUris: Object.fromEntries(redirectUris.map((uri) => [uri, true])),
        grantTypes: { authorizationCode: true, refreshToken: true }, scopes: { mail: true },
      } },
    },
    // For tests: mail for other domains goes to a stand-in on this machine, never further.
    ...(relayPort ? [
      { '@type': 'create', object: 'MtaRoute', value: { r: { '@type': 'Relay', name: 'stand-in', host: '127.0.0.1', port: relayPort, protocol: 'smtp', implicitTls: false, allowInvalidCerts: true } } },
      { '@type': 'update', object: 'MtaOutboundStrategy', value: { route: { match: { 0: { if: "is_local_domain(rcpt_domain)", then: "'local'" } }, else: "'stand-in'" } } },
    ] : []),
  ];
  const planFile = join(dir, 'plan.ndjson');
  await writeFile(planFile, plan.map((step) => JSON.stringify(step)).join('\n'));
  await run(cli, ['apply', '--file', planFile, '--quiet'], { env: { ...process.env, STALWART_URL: RECOVERY, STALWART_USER: 'admin', STALWART_PASSWORD: recovery } });
  await stop();

  const url = `http://127.0.0.1:${port}`;
  const start = () => launch(url, { ...offline, STALWART_PUBLIC_URL: publicUrl });
  try {
    await start();
    await seed(url, accounts, { bulk });
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    url,
    accounts,
    log: () => log,
    start,
    stop,
    async destroy() {
      await stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
