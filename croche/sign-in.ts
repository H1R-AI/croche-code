// Croche Code signs in with the user's Croche account, not a project, and spends the plan's weekly development allowance
// until it is used up. It uses the device grant with scope `plan_usage`. Cloud approves it for the account's app
// project, and the session mints a development key that the app passes to `Croche.open({developmentKey})`.
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'

/** The code the person approves in Croche Studio. */
export interface SignInDeviceCode {
  /** The eight-letter code to show, `ABCD-EFGH`. */
  userCode: string
  /** Where the person enters it. */
  verificationUri: string
  /** The same page with the code filled in. */
  verificationUriComplete: string
  /** When the code stops working. */
  expiresAt: string
}

/** Where the signed-in session lives. */
export interface SignInStore {
  /** Croche Cloud's API origin, for example `https://api.dev.croche.ai`. */
  cloud: string
  /**
   * The directory for credentials.json. It is created 0700 and the file is written 0600. Keep it where
   * tool children cannot read it; for Croche Code, that is under its home.
   */
  directory: string
  /** Cancels the calls in flight. */
  signal?: AbortSignal
}

/** How to sign in: the store, plus what to show and how the app names itself. */
export interface SignInOptions extends SignInStore {
  /** Called once, with the code to show. */
  onDeviceCode: (code: SignInDeviceCode) => void
  /** The app's client id. Cloud knows `croche-code`. */
  clientId?: string
  /** The app's version, shown at approval. */
  clientVersion?: string
  /** The device name, shown at approval. Defaults to the host name. */
  deviceName?: string
  /** `30d` (the default) extends with use, up to 90 days. `1h` never extends. */
  lifetime?: '30d' | '1h'
}

/** A signed-in account, ready for `Croche.open({developmentKey})`. */
export interface CrocheSignedIn {
  /** The Croche account that approved the sign-in. */
  accountId: string
  /** The account's internal project for this app: Cloud made it, and it is never shown to the person. */
  projectId: string
  /** That project's public key, for `Croche.open({projectKey})`. */
  projectKey: string
  /** When the session ends unless it is used. */
  expiresAt: string
  /** The session's development key. It is billed to the plan's weekly development allowance. */
  developmentKey: string
  /**
   * The model classes the plan may use, from the catalog's `tier`: Plus `['efficient']`, Pro and Max
   * `['efficient', 'flagship']`. Pass it to `Croche.open({modelTiers})`. When Cloud does not say, `['efficient']`: a
   * signed-in session never lists a premium model on a guess. Cloud is the gate.
   */
  modelTiers: string[]
}

/** A refusal from Croche Cloud, with Cloud's error code, or no answer from it. */
export class SignInError extends Error {
  /** Cloud's error code, for example `access_denied`, `expired_token` or `invalid_scope`, or `cloud_unreachable`. */
  readonly code: string
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.name = 'SignInError'
  }
}

type SavedSession = { key?: SavedKey; client_id: string; token: string; session: { id: string; account_id: string; project_id: string; project_key: string; expires_at: string } }
type SavedKey = { id: string; secret: string; expires_at: string | null }
const FILE = 'credentials.json'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
/** A key is replaced this long before it expires, so a call never starts on a key about to end. */
const KEY_MARGIN_MS = 10 * 60_000
/** The limit for one request. Behind a proxy that never answers, `fetch` alone waits five minutes. */
const REQUEST_LIMIT_MS = 30_000

const origin = (cloud: string) => new URL(cloud).origin
async function body(response: Response): Promise<Record<string, any>> {
  try {
    const value = await response.json()
    return value && typeof value === 'object' ? value : {}
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}
function refused(answer: Record<string, any>, status: number): SignInError {
  const code = typeof answer.error === 'string' ? answer.error : typeof answer.error?.code === 'string' ? answer.error.code : `http_${status}`
  const message = typeof answer.error?.message === 'string' ? answer.error.message : typeof answer.error_description === 'string' ? answer.error_description : `Croche Cloud refused the sign-in (${code}).`
  return new SignInError(code, message)
}
async function call(store: SignInStore, path: string, init: RequestInit): Promise<{ status: number; answer: Record<string, any> }> {
  const url = origin(store.cloud) + path, limit = AbortSignal.timeout(REQUEST_LIMIT_MS)
  try {
    const response = await fetch(url, { ...init, signal: store.signal ? AbortSignal.any([store.signal, limit]) : limit })
    return { status: response.status, answer: await body(response) }
  } catch (error) {
    if (store.signal?.aborted) throw error
    throw new SignInError('cloud_unreachable', 'Croche Cloud cannot be reached.', { cause: error })
  }
}
const form = (store: SignInStore, path: string, fields: Record<string, string>) => call(store, path, {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields),
})
const api = (store: SignInStore, token: string, path: string, method = 'GET', json?: unknown) => call(store, path, {
  method,
  headers: { Authorization: `Bearer ${token}`, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }) },
  body: json === undefined ? undefined : JSON.stringify(json),
})
async function credentials(store: SignInStore): Promise<Record<string, SavedSession> | null> {
  try {
    const entries = JSON.parse(await readFile(join(store.directory, FILE), 'utf8'))
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Invalid credentials file')
    return entries
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (error instanceof SyntaxError) throw new Error('Invalid credentials file')
    throw error
  }
}

// Recheck the token after Cloud replies so a delayed refresh or refusal skips a changed session.
// As with gh, the last writer wins. Each writer renames only its own complete file.
async function update(store: SignInStore, next: SavedSession | null, expected?: string): Promise<boolean> {
  await mkdir(store.directory, { recursive: true, mode: 0o700 })
  const current = await credentials(store)
  const entries = current ?? {}, name = origin(store.cloud)
  if (expected !== undefined && entries[name]?.token !== expected) return false
  if (next) entries[name] = next
  else delete entries[name]

  const path = join(store.directory, FILE)
  const temp = `${path}.${process.pid}.${randomUUID()}`
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(JSON.stringify(entries))
    } finally {
      await file.close()
    }
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
  if (!current) {
    // Retire the old secrets only once the replacement is safely in place.
    for (const name of ['session.json', 'development-key.json']) {
      await rm(join(store.directory, name), { force: true }).catch(() => {})
    }
  }
  return true
}
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, ms)
    const stop = () => { clearTimeout(timer); reject(signal!.reason) }
    signal?.addEventListener('abort', stop, { once: true })
  })
}

/**
 * Sign in: show a code, wait until the person approves it in Croche Studio, save the session, and return the
 * account with its development key. Throws `SignInError` when the person denies the request, the code expires, or
 * Cloud refuses the request. For example, `invalid_scope` means Sign in with Croche is not available for this
 * account yet.
 */
export async function signIn(options: SignInOptions): Promise<CrocheSignedIn> {
  const clientId = options.clientId ?? 'croche-code', lifetime = options.lifetime ?? '30d'
  const issued = await form(options, '/oauth/device/code', {
    client_id: clientId, scope: 'plan_usage', lifetime, device_name: (options.deviceName ?? hostname()).slice(0, 64),
    ...(options.clientVersion ? { client_version: options.clientVersion.slice(0, 32) } : {}),
  })
  if (issued.status !== 200) throw refused(issued.answer, issued.status)
  const grant = issued.answer
  const deadline = Date.now() + Number(grant.expires_in) * 1000
  options.onDeviceCode({
    userCode: grant.user_code, verificationUri: grant.verification_uri, verificationUriComplete: grant.verification_uri_complete,
    expiresAt: new Date(deadline).toISOString(),
  })
  let interval = Number(grant.interval) || 5
  for (;;) {
    if (Date.now() >= deadline) throw new SignInError('expired_token', 'The sign-in code expired. Sign in again.')
    await wait(interval * 1000, options.signal)
    const polled = await form(options, '/oauth/token', { grant_type: DEVICE_GRANT, device_code: grant.device_code, client_id: clientId })
    if (polled.status === 200) {
      const { access_token: token, session } = polled.answer
      const signedIn = await refresh(options, { client_id: clientId, token, session })
      if (!signedIn) throw new SignInError('session_revoked', 'The new session ended before it could be used. Sign in again.')
      return signedIn
    }
    if (polled.answer.error === 'authorization_pending') continue
    if (polled.answer.error === 'slow_down') { interval = Number(polled.answer.interval) || interval + 5; continue }
    throw refused(polled.answer, polled.status)
  }
}

/**
 * The saved session for `cloud`, with a live development key, or null when there is none, it ended, or it was revoked.
 * An ended session is removed and the app should sign in again. The key is reused while it is live, replaced
 * once it was revoked in Studio, and replaced shortly before it expires only when the session now runs later.
 */
export async function loadSession(store: SignInStore): Promise<CrocheSignedIn | null> {
  const saved = (await credentials(store))?.[origin(store.cloud)]
  if (!saved || typeof saved.token !== 'string') return null
  return refresh(store, saved, saved.token)
}

async function refresh(store: SignInStore, saved: SavedSession, expected?: string): Promise<CrocheSignedIn | null> {
  async function expired() {
    if (expected !== undefined) await update(store, null, expected)
    return null
  }
  const status = await api(store, saved.token, '/api/cli/session')
  if (status.status === 401) return expired()
  if (status.status !== 200) throw refused(status.answer, status.status)
  const live = status.answer.session ?? {}, projectKey = live.project_key ?? saved.session.project_key
  if (typeof projectKey !== 'string') throw new SignInError('project_key_unavailable', 'Croche Cloud did not answer the app project key, so Croche cannot open. Update Croche Cloud, then try again.')
  const session = { ...saved.session, expires_at: String(live.expires_at ?? saved.session.expires_at), project_key: projectKey }
  const keys = `/api/studio/projects/${encodeURIComponent(session.project_id)}/debug-tokens`
  const kept = saved.key
  let key: SavedKey | null = null
  const ends = kept?.expires_at == null ? Infinity : Date.parse(kept.expires_at)
  if (kept && ends > Date.now()) {
    // A key revoked in Studio is replaced rather than handed to Core, where every call would be refused.
    const listed = await api(store, saved.token, keys)
    if (listed.status === 401) return expired()
    if (listed.status !== 200) throw refused(listed.answer, listed.status)
    const row = (listed.answer.debug_tokens as Array<{ id: string; revoked_at: string | null }> | undefined)?.find(r => r.id === kept.id)
    // Near its end a live key is replaced only when the session now runs strictly later. A new key takes the session's
    // expiry, so otherwise it would end no later, and each one stays live and counts against the project's key limit.
    // It is then kept to its real end; past that, the session has ended too and Cloud answers so.
    if (row && !row.revoked_at && (ends - KEY_MARGIN_MS > Date.now() || !(Date.parse(session.expires_at) > ends))) key = kept
  }
  // Before the mint: a new key is saved at once, so a call that fails here cannot lose it.
  const account = await api(store, saved.token, '/api/studio/account')
  if (account.status === 401) return expired()
  if (account.status !== 200) throw refused(account.answer, account.status)
  if (!key) {
    // The old key needs no revoke: one revoked in Studio is dead, and one near its end expires with the session it was
    // minted under. An app login may only list and mint its keys.
    const minted = await api(store, saved.token, keys, 'POST', { name: `${saved.client_id} on ${hostname()}`.slice(0, 80) })
    if (minted.status === 401) return expired()
    if (minted.status !== 201) throw refused(minted.answer, minted.status)
    // Cloud sets a session key's expiry to the session's expiry at mint and never extends it;
    // the key view does not carry it, so the session's expiry read just before the mint is kept, which is never later.
    key = { id: minted.answer.debug_token.id, secret: minted.answer.secret, expires_at: minted.answer.debug_token.expires_at ?? session.expires_at }
  }
  if (!await update(store, { ...saved, session, key }, expected)) return null
  const tiers = account.answer.development?.model_tiers
  return {
    accountId: session.account_id, projectId: session.project_id, projectKey: session.project_key, expiresAt: session.expires_at,
    developmentKey: key.secret,
    modelTiers: Array.isArray(tiers) && tiers.every((t: unknown) => typeof t === 'string') ? [...tiers] : ['efficient'],
  }
}

/**
 * Sign out: revoke the session at Croche Cloud, which revokes its development keys too, and remove its entry.
 * Local credentials are removed even when Cloud cannot be reached. The session then ends at its expiry, or the person
 * revokes it under Account keys in Studio. Answers whether Cloud confirmed the revoke.
 */
export async function signOut(store: SignInStore): Promise<{ revoked: boolean }> {
  const saved = (await credentials(store))?.[origin(store.cloud)]
  if (!saved) return { revoked: false }
  await update(store, null, saved.token)
  try {
    const response = await form(store, '/oauth/revoke', { client_id: saved.client_id, token: saved.token })
    return { revoked: response.status === 200 }
  } catch { return { revoked: false } }
}
