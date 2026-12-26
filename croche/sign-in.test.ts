// Sign in with Croche (sign-in.ts) against a fake Croche Cloud that answers as the real one does
// (device grant, token, session GET, development-key list and mint).
import {createServer, type IncomingMessage, type Server} from 'node:http';
import {mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {loadSession, signIn, signOut, SignInError} from './sign-in.js';

type Call = {method: string; path: string; body: string; auth: string | null};
let server: Server, cloud: string, directory: string, calls: Call[];
const now = Date.now();
const tokenExpiry = new Date(now + 29 * 86_400_000).toISOString();
const sessionExpiry = new Date(now + 30 * 86_400_000).toISOString();
const fake = {
  silent: undefined as 'headers' | 'body' | undefined, pauseMint: undefined as (() => Promise<void>) | undefined, issued: 200 as number, polls: [] as Array<[number, Record<string, unknown>]>, sessionStatus: 200, accountStatus: 200, mintStatus: 201,
  keys: [] as Array<{id: string; revoked_at: string | null}>, minted: 0, revoked: false, expiresAt: sessionExpiry, projectKey: 'pk_app' as string | undefined,
  development: {weekly_credits: 1500, model_tiers: ['efficient', 'flagship']} as Record<string, unknown> | undefined,
};
const read = (request: IncomingMessage) => new Promise<string>(done => {let s = ''; request.on('data', c => s += c); request.on('end', () => done(s));});
beforeEach(async () => {
  calls = [];
  Object.assign(fake, {silent: undefined, pauseMint: undefined, issued: 200, polls: [], sessionStatus: 200, accountStatus: 200, mintStatus: 201, keys: [], minted: 0, revoked: false, expiresAt: sessionExpiry, projectKey: 'pk_app', development: {weekly_credits: 1500, model_tiers: ['efficient', 'flagship']}});
  directory = join(await mkdtemp(join(tmpdir(), 'croche-sign-in-')), 'home', 'session');
  server = createServer(async (request, response) => {
    const body = await read(request), path = request.url!, method = request.method!;
    calls.push({method, path, body, auth: request.headers.authorization ?? null});
    const send = (status: number, value: unknown) => {response.writeHead(status, {'Content-Type': 'application/json'}); response.end(JSON.stringify(value));};
    const keys = '/api/studio/projects/prj_app/debug-tokens';
    if (fake.silent === 'headers') return;
    if (fake.silent === 'body') {response.writeHead(200, {'Content-Type': 'application/json'}); response.write('{'); return;}
    if (path === '/oauth/device/code') return fake.issued === 200
      ? send(200, {device_code: 'dc_1', user_code: 'ABCD-EFGH', verification_uri: 'https://studio/activate', verification_uri_complete: 'https://studio/activate?code=ABCD-EFGH', expires_in: 600, interval: 0.01})
      : send(fake.issued, {error: 'invalid_client'});
    if (path === '/oauth/token') {const [status, value] = fake.polls.shift() ?? [200, {
      access_token: 'cs_secret', session: {id: 'cls_1', expires_at: tokenExpiry, account_id: 'acct_1', project_id: 'prj_app', project_key: fake.projectKey}}]; return send(status, value);}
    if (path === '/oauth/revoke') {fake.revoked = true; return send(200, {});}
    if (!['Bearer cs_secret', 'Bearer cs_new'].includes(request.headers.authorization ?? '') || fake.revoked) return send(401, {error: {code: 'session_revoked', message: 'ended'}});
    if (path === '/api/cli/session') return fake.sessionStatus === 200
      ? send(200, {session: {id: 'cls_1', expires_at: fake.expiresAt, project_id: 'prj_app', project_key: fake.projectKey}})
      : send(fake.sessionStatus, {error: {code: 'invalid_scope', message: "Sign in with Croche isn't available for this account."}});
    if (path === '/api/studio/account') return fake.accountStatus === 200
      ? send(200, {account: {id: 'acct_1'}, ...(fake.development ? {development: fake.development} : {})})
      : send(fake.accountStatus, {error: {code: 'unavailable', message: 'no'}});
    if (path === keys && method === 'GET') return send(200, {debug_tokens: fake.keys});
    if (path === keys && method === 'POST') {
      if (fake.mintStatus !== 201) return send(fake.mintStatus, {error: {code: 'development_keys_unavailable', message: 'no'}});
      // As Cloud's view: no expires_at (a session key expires with the session at mint).
      const id = `dbg_${++fake.minted}`, row = {id, revoked_at: null};
      fake.keys.push(row); await fake.pauseMint?.(); return send(201, {debug_token: row, secret: `cdt_secret_${fake.minted}`});
    }
    send(404, {error: {code: 'not_found', message: path}});
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  cloud = `http://127.0.0.1:${(server.address() as {port: number}).port}/`;
});
afterEach(async () => {vi.restoreAllMocks(); server.closeAllConnections(); await new Promise(done => server.close(done)); await rm(join(directory, '..', '..'), {recursive: true, force: true});});
const credentials = async () => JSON.parse(await readFile(join(directory, 'credentials.json'), 'utf8'));
const mode = async (path: string) => (await stat(path)).mode & 0o777;

it('signs in with the plan_usage scope, waits through pending and slow_down, and keeps the session and key 0600 under a 0700 directory', async () => {
  fake.polls = [[400, {error: 'authorization_pending'}], [400, {error: 'slow_down', interval: 0.01}]];
  const shown: unknown[] = [];
  const signed = await signIn({cloud, directory, clientVersion: '0.1.0', deviceName: 'laptop', onDeviceCode: code => shown.push(code)});
  expect(shown).toEqual([expect.objectContaining({userCode: 'ABCD-EFGH', verificationUriComplete: 'https://studio/activate?code=ABCD-EFGH'})]);
  expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({client_id: 'croche-code', scope: 'plan_usage', lifetime: '30d', device_name: 'laptop', client_version: '0.1.0'});
  expect(calls.filter(c => c.path === '/oauth/token')).toHaveLength(3);
  expect(signed).toEqual({accountId: 'acct_1', projectId: 'prj_app', projectKey: 'pk_app', expiresAt: sessionExpiry, developmentKey: 'cdt_secret_1', modelTiers: ['efficient', 'flagship']});
  expect(await readdir(directory)).toEqual(['credentials.json']);
  expect(await mode(directory)).toBe(0o700);
  expect(await mode(join(directory, 'credentials.json'))).toBe(0o600);
  const entry = (await credentials())[new URL(cloud).origin];
  expect(entry.key.expires_at).toBe(fake.expiresAt);
  expect(entry.session.expires_at).toBe(fake.expiresAt);
});

it('ignores a partial temporary file and an old lock during sign-in, refresh and sign-out', async () => {
  await mkdir(directory, {recursive: true});
  const lock = join(directory, 'credentials.json.lock');
  const temp = join(directory, 'credentials.json.123.abandoned');
  for (const path of [temp, lock]) await writeFile(path, '{', {mode: 0o600});
  const past = new Date(Date.now() - 20_000);
  await utimes(lock, past, past);
  await signIn({cloud, directory, onDeviceCode: () => {}});
  fake.sessionStatus = 401;
  expect(await loadSession({cloud, directory})).toBeNull();
  expect(await credentials()).toEqual({});
  fake.sessionStatus = 200;
  await signIn({cloud, directory, onDeviceCode: () => {}});
  expect(await signOut({cloud, directory})).toEqual({revoked: true});
  expect(await credentials()).toEqual({});
  for (const path of [temp, lock]) expect(await readFile(path, 'utf8')).toBe('{');
});

it('removes both legacy files after the first successful write', async () => {
  await mkdir(directory, {recursive: true});
  for (const name of ['session.json', 'development-key.json']) await writeFile(join(directory, name), '{}');
  expect(await loadSession({cloud, directory})).toBeNull();
  expect(await readdir(directory)).toHaveLength(2);
  await signIn({cloud, directory, onDeviceCode: () => {}});
  expect(await readdir(directory)).toEqual(['credentials.json']);
});

it('reuses a live key, and replaces a key revoked in Studio or about to expire, calling only list and mint', async () => {
  // A start that fails makes no key: it would be lost, and each lost one counts against the key limit.
  fake.accountStatus = 500;
  await expect(signIn({cloud, directory, onDeviceCode: () => {}})).rejects.toMatchObject({code: 'unavailable'});
  expect(fake.minted).toBe(0);
  fake.accountStatus = 200;
  await signIn({cloud, directory, onDeviceCode: () => {}});
  expect((await loadSession({cloud, directory}))!.developmentKey).toBe('cdt_secret_1');
  expect(fake.minted).toBe(1);
  // Revoked in Studio: a new key, never the dead one.
  fake.keys[0]!.revoked_at = 'now'; fake.accountStatus = 500;
  await expect(loadSession({cloud, directory})).rejects.toMatchObject({code: 'unavailable'});
  fake.accountStatus = 200;
  expect((await loadSession({cloud, directory}))!.developmentKey).toBe('cdt_secret_2');
  // Minted when the session had a minute left: the key ends then even if the session is extended, so it is replaced
  // rather than handed to Core about to end. It needs no revoke: it ends on its own.
  fake.keys[1]!.revoked_at = 'now'; fake.expiresAt = new Date(Date.now() + 60_000).toISOString();
  expect((await loadSession({cloud, directory}))!.developmentKey).toBe('cdt_secret_3');
  fake.expiresAt = sessionExpiry;
  expect((await loadSession({cloud, directory}))!.developmentKey).toBe('cdt_secret_4');
  expect(fake.minted).toBe(4);
  expect(fake.keys.map(k => [k.id, k.revoked_at !== null])).toEqual([['dbg_1', true], ['dbg_2', true], ['dbg_3', false], ['dbg_4', false]]);
  expect(calls.filter(c => c.path.startsWith('/api/studio/projects/')).every(c => c.method === 'GET' || c.method === 'POST')).toBe(true);
  expect((await loadSession({cloud, directory}))!.developmentKey).toBe('cdt_secret_4');
});

it('keeps a live key through the last ten minutes when the session cannot run later, minting nothing on repeated loads', async () => {
  // A 1h session (or a 30d one at its hard end) with five minutes left: the key minted under it ends with it.
  fake.expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  await signIn({cloud, directory, onDeviceCode: () => {}});
  expect(fake.minted).toBe(1);
  for (let load = 0; load < 25; load++) expect((await loadSession({cloud, directory}))!.developmentKey).toBe('cdt_secret_1');
  expect(fake.minted).toBe(1);
  // A revoke still replaces it inside the margin.
  fake.keys[0]!.revoked_at = 'now';
  expect((await loadSession({cloud, directory}))!.developmentKey).toBe('cdt_secret_2');
  expect(fake.minted).toBe(2);
});

it('answers null and forgets the entry when the session ended, and keeps sessions apart by Cloud', async () => {
  await signIn({cloud, directory, onDeviceCode: () => {}});
  expect(await loadSession({cloud: 'https://api.dev.croche.ai', directory})).toBeNull();
  fake.revoked = true;
  expect(await loadSession({cloud, directory})).toBeNull();
  expect(await credentials()).toEqual({});
});

it('passes Cloud refusals on with their codes, and says so when Cloud cannot be reached or does not answer in time', async () => {
  fake.issued = 401;
  await expect(signIn({cloud, directory, onDeviceCode: () => {}})).rejects.toMatchObject({name: 'SignInError', code: 'invalid_client'});
  fake.issued = 200; fake.polls = [[400, {error: 'access_denied'}]];
  await expect(signIn({cloud, directory, onDeviceCode: () => {}})).rejects.toMatchObject({code: 'access_denied'});
  await signIn({cloud, directory, onDeviceCode: () => {}});
  fake.sessionStatus = 403;
  const refused = await loadSession({cloud, directory}).catch(error => error);
  expect(refused).toBeInstanceOf(SignInError);
  expect(refused).toMatchObject({code: 'invalid_scope', message: "Sign in with Croche isn't available for this account."});
  fake.sessionStatus = 200;
  const limits: number[] = [], timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {limits.push(ms); return timeout(50);});
  const unreachable = {name: 'SignInError', code: 'cloud_unreachable', message: 'Croche Cloud cannot be reached.'};
  const open = () => loadSession({cloud, directory}), start = () => signIn({cloud, directory, onDeviceCode: () => {}});
  for (const silent of ['headers', 'body'] as const) {
    fake.silent = silent;
    for (const call of [open, start]) await expect(call(), silent).rejects.toMatchObject(unreachable);
  }
  expect(new Set(limits)).toEqual(new Set([30_000]));
  server.closeAllConnections(); await new Promise(done => server.close(done));
  for (const call of [open, start]) await expect(call()).rejects.toMatchObject(unreachable);
  // None of these is an ended session, so the entry stays and the person can try again.
  expect(Object.keys(await credentials())).toEqual([new URL(cloud).origin]);
  expect(await mode(join(directory, 'credentials.json'))).toBe(0o600);
});

it('answers the plan model tiers, and efficient only (fail closed) when Cloud does not give a usable list', async () => {
  await signIn({cloud, directory, onDeviceCode: () => {}});
  const plus = ['efficient'], pro = ['efficient', 'flagship'];
  for (const [development, expected] of [[{model_tiers: pro}, pro], [{model_tiers: plus}, plus], [{model_tiers: []}, []],
    [{weekly_credits: 1500}, plus], [undefined, plus], [{model_tiers: null}, plus], [{model_tiers: 'flagship'}, plus], [{model_tiers: ['flagship', 1]}, plus]] as const) {
    fake.development = development as Record<string, unknown> | undefined;
    expect((await loadSession({cloud, directory}))!.modelTiers, JSON.stringify(development)).toEqual(expected);
  }
});

it('refuses clearly when Cloud does not answer the project key, rather than opening Croche without one', async () => {
  fake.projectKey = undefined;
  await expect(signIn({cloud, directory, onDeviceCode: () => {}})).rejects.toMatchObject({code: 'project_key_unavailable'});
  expect(fake.minted).toBe(0);
});

it('stops waiting when aborted', async () => {
  fake.polls = Array.from({length: 1000}, () => [400, {error: 'authorization_pending'}] as [number, Record<string, unknown>]);
  const abort = new AbortController();
  const pending = signIn({cloud, directory, signal: abort.signal, onDeviceCode: () => setTimeout(() => abort.abort(new Error('closed')), 30)});
  await expect(pending).rejects.toThrow('closed');
});

it('signs out: revokes the session at Cloud and removes the entry, even when Cloud cannot be reached', async () => {
  await signIn({cloud, directory, onDeviceCode: () => {}});
  expect(await signOut({cloud, directory})).toEqual({revoked: true});
  expect(Object.fromEntries(new URLSearchParams(calls.find(c => c.path === '/oauth/revoke')!.body))).toEqual({client_id: 'croche-code', token: 'cs_secret'});
  expect(await credentials()).toEqual({});
  fake.revoked = false;
  await signIn({cloud, directory, onDeviceCode: () => {}});
  server.closeAllConnections(); await new Promise(done => server.close(done)); server.listen(0, '127.0.0.1');
  expect(await signOut({cloud, directory})).toEqual({revoked: false});
  expect(await credentials()).toEqual({});
});

it('keeps the saved login when signing out of another origin', async () => {
  await signIn({cloud, directory, onDeviceCode: () => {}});
  expect(await signOut({cloud: 'https://other.example', directory})).toEqual({revoked: false});
  expect(await loadSession({cloud, directory})).not.toBeNull();
});

it('discards a late mint after local sign-out even if Cloud still accepts the session', async () => {
  await signIn({cloud, directory, onDeviceCode: () => {}});
  fake.keys[0]!.revoked_at = 'now';
  let resume!: () => void;
  const paused = new Promise<void>(ready => {
    fake.pauseMint = () => new Promise<void>(resolve => {resume = resolve; ready();});
  });
  const pending = loadSession({cloud, directory});
  await paused;
  await signOut({cloud, directory});
  fake.revoked = false;
  resume();
  expect(await pending).toBeNull();
  expect(await loadSession({cloud, directory})).toBeNull();
});

it('a late 401 cannot remove a replacement login', async () => {
  await signIn({cloud, directory, onDeviceCode: () => {}});
  let release!: (response: Response) => void;
  const started = new Promise<void>(ready => {
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise<Response>(resolve => {
      release = resolve;
      ready();
    }));
  });
  const pending = loadSession({cloud, directory});
  await started;
  fake.polls = [[200, {access_token: 'cs_new', session: {id: 'cls_2', account_id: 'acct_2', project_id: 'prj_app'}}]];
  await signIn({cloud, directory, onDeviceCode: () => {}});
  release(new Response('{}', {status: 401}));
  expect(await pending).toBeNull();
  expect((await loadSession({cloud, directory}))?.accountId).toBe('acct_2');
});

it('leaves a complete credentials map after concurrent sign-outs', async () => {
  await signIn({cloud, directory, onDeviceCode: () => {}});
  const saved = await credentials();
  const origins = Array.from({length: 8}, (_, i) => `https://cloud-${i}.example`);
  const entries = {...saved};
  for (const url of origins) entries[url] = saved[new URL(cloud).origin];
  await writeFile(join(directory, 'credentials.json'), JSON.stringify(entries));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
  await Promise.all(origins.map(url => signOut({cloud: url, directory})));
  const remaining = await credentials();
  expect(remaining).toMatchObject(saved);
  expect(Object.keys(remaining).length).toBeLessThan(Object.keys(entries).length);
  expect(await readdir(directory)).toEqual(['credentials.json']);
});
