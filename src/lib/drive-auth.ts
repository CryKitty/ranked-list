import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";

const SESSION_AGE = 30 * 24 * 60 * 60;
export const SESSION_COOKIE = "sorta_drive_session";
export const STATE_COOKIE = "sorta_drive_state";

export function driveConfig(origin: string) {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const cookieSecret = process.env.DRIVE_COOKIE_SECRET;
  const origins = process.env.DRIVE_ALLOWED_ORIGINS?.split(",").map((value) => value.trim());
  const url = new URL(origin);
  const secure = url.protocol === "https:";
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  if (!clientId || !clientSecret || !cookieSecret || !origins?.includes(origin) || (!secure && !loopback)) {
    return null;
  }
  return {
    clientId,
    clientSecret,
    cookieSecret,
    origin,
    secure,
    redirectUri: origin + "/api/drive/callback",
  };
}

type Config = NonNullable<ReturnType<typeof driveConfig>>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const IV_BYTES = 12;

async function cookieKey(config: Config) {
  const key = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(config.cookieSecret));
  return globalThis.crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(config: Config, purpose: string, payload: object) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(purpose + config.origin) },
    await cookieKey(config),
    encoder.encode(JSON.stringify(payload)),
  );
  // Web Crypto appends the authentication tag to the ciphertext.
  return Buffer.concat([iv, new Uint8Array(encrypted)]).toString("base64url");
}

async function unseal<T>(config: Config, purpose: string, value?: string): Promise<T | null> {
  if (!value) return null;
  try {
    const bytes = Uint8Array.from(Buffer.from(value, "base64url"));
    const decrypted = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(0, IV_BYTES), additionalData: encoder.encode(purpose + config.origin) },
      await cookieKey(config),
      bytes.subarray(IV_BYTES),
    );
    return JSON.parse(decoder.decode(decrypted));
  } catch {
    return null;
  }
}

function setCookie(response: NextResponse, config: Config, name: string, value: string, maxAge: number) {
  response.cookies.set(name, value, {
    httpOnly: true,
    secure: config.secure,
    sameSite: "lax",
    path: "/",
    maxAge,
  });
  return response;
}

export function clearDriveSession(response: NextResponse, config: Config) {
  return setCookie(response, config, SESSION_COOKIE, "", 0);
}

export async function beginDriveLogin(config: Config) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const endpoint = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  endpoint.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: "openid email https://www.googleapis.com/auth/drive",
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return setCookie(NextResponse.redirect(endpoint), config, STATE_COOKIE,
    await seal(config, STATE_COOKIE, { state, verifier, expiresAt: Date.now() + 600_000 }), 600);
}

type Tokens = { scope?: string; access_token: string; expires_in: number; refresh_token?: string };
type Access = { token: string; expiresAt: number };
type Session = Access & { refreshToken: string; email: string | null; sessionExpiresAt: number };

export class DriveAuthError extends Error {}

async function exchange(config: Config, parameters: Record<string, string>): Promise<Tokens> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      ...parameters,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
    cache: "no-store",
  });
  if (response.status === 400 || response.status === 401) throw new DriveAuthError("Google authorization expired.");
  if (!response.ok) throw new Error("Google authorization is unavailable.");
  return response.json();
}

function tokenAccess(tokens: Tokens): Access {
  return { token: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
}

export async function finishDriveLogin(config: Config, query: URLSearchParams, cookie?: string) {
  const pending = await unseal<{ state: string; verifier: string; expiresAt: number }>(config, STATE_COOKIE, cookie);
  const code = query.get("code");
  let session: Session | undefined;
  if (code && pending && pending.expiresAt > Date.now() && pending.state === query.get("state")) {
    try {
      const tokens = await exchange(config, {
        code,
        code_verifier: pending.verifier,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
      });
      if (tokens.refresh_token) {
        const profile = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
          headers: { Authorization: "Bearer " + tokens.access_token },
          cache: "no-store",
        });
        const identity = profile.ok ? await profile.json() as { email?: string; email_verified?: boolean } : null;
        session = {
          ...tokenAccess(tokens),
          refreshToken: tokens.refresh_token,
          email: identity?.email_verified ? identity.email ?? null : null,
          sessionExpiresAt: Date.now() + SESSION_AGE * 1000,
        };
      }
    } catch {
      // Redirect to the local app with a generic failure. Never expose OAuth credentials.
    }
  }
  const response = NextResponse.redirect(new URL(session ? "/" : "/?drive=sign-in-failed", config.origin));
  setCookie(response, config, STATE_COOKIE, "", 0);
  return session
    ? setCookie(response, config, SESSION_COOKIE, await seal(config, SESSION_COOKIE, session), SESSION_AGE)
    : response;
}

export async function readDriveSession(config: Config, value?: string) {
  const session = await unseal<Session>(config, SESSION_COOKIE, value);
  return session && session.sessionExpiresAt > Date.now() ? session : null;
}

// Keep refreshed access tokens and concurrent refresh requests in memory. API responses
// never rewrite the session cookie, so a late response cannot undo sign-out.
const refreshes = new Map<string, Promise<Access>>();

export async function driveAccessToken(config: Config, session: Session) {
  if (session.expiresAt > Date.now() + 60_000) return session.token;

  const key = createHash("sha256").update(config.clientId).update(session.refreshToken).digest("hex");
  const existing = refreshes.get(key);
  if (existing) {
    const access = await existing;
    if (access.expiresAt > Date.now() + 60_000) return access.token;
    if (refreshes.get(key) === existing) refreshes.delete(key);
    return driveAccessToken(config, session);
  }

  const refresh = exchange(config, {
    refresh_token: session.refreshToken,
    grant_type: "refresh_token",
  }).then(tokenAccess);
  if (refreshes.size >= 128) refreshes.delete(refreshes.keys().next().value!);
  refreshes.set(key, refresh);
  try {
    return (await refresh).token;
  } catch (error) {
    if (refreshes.get(key) === refresh) refreshes.delete(key);
    throw error;
  }
}

// Separate state and purpose keep MCP consent independent of editor sessions.
export const MCP_COOKIE = "sorta_mcp_consent";
const MCP_SCOPE = "https://www.googleapis.com/auth/drive";
const MCP_PURPOSE = "sorta-mcp-refresh-v1";
const MCP_ORIGIN = "https://sortapp.online";

function ownerEmail() {
  return process.env.SHARE_LEGACY_OWNER_EMAIL?.trim().toLowerCase();
}

export async function beginMcpConsent(config: Config) {
  const owner = ownerEmail();
  if (!owner || config.origin !== MCP_ORIGIN) {
    return new NextResponse(null, { status: 404 });
  }
  const state = "mcp." + randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri,
    response_type: "code", scope: MCP_SCOPE, access_type: "offline",
    prompt: "consent", include_granted_scopes: "false", login_hint: owner,
    state, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "no-store");
  return setCookie(response, config, MCP_COOKIE,
    await seal(config, MCP_COOKIE, { state, verifier, expiresAt: Date.now() + 600_000 }), 600);
}

async function verifyOwner(tokens: Tokens, requireWrite = true) {
  const owner = ownerEmail();
  if (!owner || !tokens.access_token) throw new DriveAuthError("Missing Drive owner or access token.");
  // OAuth scopes are a space-delimited set. Never match drive.readonly as drive.
  const scopes = new Set(tokens.scope?.split(/\s+/));
  if (!scopes.has(MCP_SCOPE)) {
    if (!scopes.has(MCP_SCOPE + ".readonly")) throw new DriveAuthError("Google did not report a supported Drive scope.");
    if (requireWrite) throw new DriveAuthError("Active Drive grant is read-only. Check the deployed Worker version and write consent.");
  }
  const response = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", {
    headers: { Authorization: "Bearer " + tokens.access_token }, cache: "no-store",
  });
  if (!response.ok) throw new DriveAuthError("Drive owner lookup failed.");
  if ((await response.json()).user?.emailAddress?.trim().toLowerCase() !== owner) {
    throw new DriveAuthError("Drive account does not match the configured owner.");
  }
}

export async function finishMcpConsent(config: Config, query: URLSearchParams, cookie?: string) {
  const reply = (body: string, status = 400) => setCookie(new NextResponse(body, {
    status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" },
  }), config, MCP_COOKIE, "", 0);
  const pending = await unseal<{ state: string; verifier: string; expiresAt: number }>(config, MCP_COOKIE, cookie);
  const code = query.get("code");
  if (config.origin !== MCP_ORIGIN || !pending ||
      pending.state !== query.get("state") || pending.expiresAt <= Date.now() || !code) {
    return reply("Consent cancelled or expired. Restart from Sorta.");
  }
  try {
    const tokens = await exchange(config, {
      code, code_verifier: pending.verifier, redirect_uri: config.redirectUri, grant_type: "authorization_code",
    });
    await verifyOwner(tokens);
    if (!tokens.refresh_token) return reply("Google did not issue an offline token. Restart consent.");
    const value = await seal(config, MCP_PURPOSE, { refresh: tokens.refresh_token });
    return reply("Save the entire next line as Worker secret GOOGLE_DRIVE_REFRESH_TOKEN. Keep it private.\n\nv1." + value, 200);
  } catch {
    return reply("Could not verify Drive write access for the configured owner. Restart consent with the owner account.");
  }
}

export async function mcpDriveAccess(requireWrite = false) {
  const config = driveConfig(MCP_ORIGIN);
  const secret = process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim();
  if (!config || !secret || !ownerEmail()) return null;
  // Accept both a raw secret provisioned by an operator and the encrypted consent output.
  const refresh = secret.startsWith("v1.")
    ? (await unseal<{ refresh: string }>(config, MCP_PURPOSE, secret.slice(3)))?.refresh
    : secret;
  if (!refresh) throw new DriveAuthError("Could not decrypt the v1 Drive credential. Check the complete value and cookie key.");
  const tokens = await exchange(config, { refresh_token: refresh, grant_type: "refresh_token" });
  await verifyOwner(tokens, requireWrite);
  return tokens.access_token;
}
