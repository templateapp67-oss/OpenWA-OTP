import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TEMPLATE } from './store.js';

const DEFAULT_MAX_ATTEMPTS = Math.min(5, Math.max(1, Number.parseInt(process.env.OTP_MAX_ATTEMPTS || '5', 10) || 5));
const DATA_DIR = process.env.OPENWA_STATE_DIR
  ? path.resolve(process.env.OPENWA_STATE_DIR, 'data')
  : fileURLToPath(new URL('../data', import.meta.url));
const STATE_PATH = path.join(DATA_DIR, 'otp-state.json');
const SECRET_PATH = path.join(DATA_DIR, '.otp-secret');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

// Single-instance gateway: filesystem must be a persistent, private volume.
function readSecret() {
  if (fs.existsSync(SECRET_PATH)) {
    const secret = fs.readFileSync(SECRET_PATH);
    if (secret.length !== 32) throw new Error('OTP state secret is invalid');
    return secret;
  }
  const secret = crypto.randomBytes(32);
  fs.writeFileSync(SECRET_PATH, secret, { mode: 0o600, flag: 'wx' });
  return secret;
}
const SECRET = readSecret();
function digest(...parts) {
  return crypto.createHmac('sha256', SECRET).update(JSON.stringify(parts)).digest('hex');
}
function loadState() {
  if (!fs.existsSync(STATE_PATH)) return { codes: [], cooldowns: [] };
  const value = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  if (!Array.isArray(value.codes) || !Array.isArray(value.cooldowns)) {
    throw new Error('Invalid OTP state; refusing startup');
  }
  return value;
}
const state = loadState();
const otpStore = new Map(state.codes);
const recipientCooldowns = new Map(state.cooldowns);
const inFlight = new Set();
function prune() {
  const now = Date.now();
  for (const [key, record] of otpStore) if (record.expiresAt <= now) otpStore.delete(key);
  for (const [key, until] of recipientCooldowns) if (until <= now) recipientCooldowns.delete(key);
}
function persist() {
  prune();
  const tempPath = STATE_PATH + '.tmp';
  fs.writeFileSync(tempPath, JSON.stringify({
    codes: [...otpStore], cooldowns: [...recipientCooldowns],
  }), { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tempPath, STATE_PATH);
}
prune();
const cleanup = setInterval(() => {
  try { persist(); } catch { console.error('OTP state persistence unavailable'); }
}, 60_000);
cleanup.unref();

const FOOTNOTE_VARIATIONS = [
  'Do not share this code with anyone.',
  'Please keep this verification code private.',
  'For your security, never share this OTP.',
  'If you did not request this, you can safely ignore this message.',
];

const INTRO_VARIATIONS = [
  'Your one-time password (OTP) is:',
  'Here is your verification code:',
  'Use this one-time code to continue:',
];

export function normalizePhone(raw) {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function generateOtp(length = 6) {
  const len = Number(length) === 4 ? 4 : 6;
  const max = 10 ** len;
  const min = 10 ** (len - 1);
  return String(crypto.randomInt(min, max));
}

export function formatOtpValue(otp, style = 'spaced_grouped', bold = true) {
  const clean = String(otp || '');
  let formatted = clean;

  if (style === 'spaced_grouped') {
    if (clean.length === 6) {
      formatted = `${clean.slice(0, 3).split('').join(' ')}  ${clean.slice(3).split('').join(' ')}`;
    } else if (clean.length === 4) {
      formatted = `${clean.slice(0, 2).split('').join(' ')}  ${clean.slice(2).split('').join(' ')}`;
    } else {
      formatted = clean.split('').join(' ');
    }
  } else if (style === 'spaced') {
    formatted = clean.split('').join(' ');
  } else {
    formatted = clean;
  }

  return bold ? `*${formatted}*` : formatted;
}

function pickRandom(items) {
  return items[crypto.randomInt(0, items.length)];
}

// Resolve inline {opt1|opt2|opt3} spin-tax blocks
function applyInlineSpintax(text) {
  return text.replace(/\{([^{}]+)\}/g, (match, group) => {
    if (!group.includes('|')) return match;
    const options = group.split('|').map((s) => s.trim()).filter(Boolean);
    if (options.length === 0) return match;
    return pickRandom(options);
  });
}

export function renderOtpMessage({
  template,
  appName,
  otp,
  ttlSeconds = 300,
  otpStyle = 'spaced_grouped',
  boldOtp = true,
  spintaxEnabled = false,
}) {
  let body = (template || DEFAULT_TEMPLATE).trim();
  const formattedOtp = formatOtpValue(otp, otpStyle, boldOtp);
  const expiryMinutes = Math.max(1, Math.round(ttlSeconds / 60));

  if (spintaxEnabled) {
    body = applyInlineSpintax(body);
    // Subtle anti-fingerprint variation on standard default phrases
    if (body.includes('Your one-time password (OTP) is:')) {
      body = body.replace('Your one-time password (OTP) is:', pickRandom(INTRO_VARIATIONS));
    }
    if (body.includes('Do not share this code with anyone.')) {
      body = body.replace('Do not share this code with anyone.', pickRandom(FOOTNOTE_VARIATIONS));
    }
  }

  return body
    .replaceAll('{{appName}}', String(appName || 'App'))
    .replaceAll('{{otp}}', formattedOtp)
    .replaceAll('{{expiry}}', String(expiryMinutes));
}

function recipientKey(phone) { return digest('recipient', phone); }
function codeKey(appId, phone) { return digest('challenge', appId, phone); }

export function checkRecipientCooldown(phone) {
  const key = recipientKey(phone);
  const until = recipientCooldowns.get(key);
  if (inFlight.has(key)) return { limited: true, retryAfter: Math.max(1, Math.ceil(((until || Date.now()) - Date.now()) / 1000)) };
  if (until && until > Date.now()) return { limited: true, retryAfter: Math.ceil((until - Date.now()) / 1000) };
  return { limited: false, retryAfter: 0 };
}
export function reserveRecipientSend(phone, cooldownSeconds = 60) {
  const check = checkRecipientCooldown(phone);
  if (check.limited) return check;
  const key = recipientKey(phone);
  inFlight.add(key);
  try {
    const seconds = Math.min(600, Math.max(60, Number(cooldownSeconds) || 60));
    recipientCooldowns.set(key, Date.now() + seconds * 1000);
    persist();
  } catch (error) {
    inFlight.delete(key);
    throw error;
  }
  return check;
}
export function finishRecipientSend(phone) {
  inFlight.delete(recipientKey(phone));
}
export function invalidateOtp(appId, phone) {
  otpStore.delete(codeKey(appId, phone));
  persist();
}
export function saveOtp(appId, phone, otp, ttlSeconds = 300) {
  const key = codeKey(appId, phone);
  const expiresAt = Date.now() + ttlSeconds * 1000;
  otpStore.set(key, { hash: digest('otp', appId, phone, otp), expiresAt, attempts: 0 });
  try { persist(); } catch (error) { otpStore.delete(key); throw error; }
  return expiresAt;
}
export function verifyOtp(appId, phone, otp, maxAttempts = DEFAULT_MAX_ATTEMPTS) {
  const key = codeKey(appId, phone);
  const record = otpStore.get(key);
  if (!record) return { ok: false, status: 400, error: 'OTP not found or already used.' };
  if (Date.now() >= record.expiresAt) {
    otpStore.delete(key); persist();
    return { ok: false, status: 400, error: 'OTP expired. Request a new one.' };
  }
  if (record.attempts >= maxAttempts) {
    otpStore.delete(key); persist();
    return { ok: false, status: 429, error: 'Too many invalid attempts. Request a new OTP.' };
  }
  record.attempts += 1;
  const candidate = Buffer.from(digest('otp', appId, phone, otp), 'hex');
  const expected = Buffer.from(record.hash, 'hex');
  if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
    if (record.attempts >= maxAttempts) {
      otpStore.delete(key); persist();
      return { ok: false, status: 429, error: 'Too many invalid attempts. Request a new OTP.', attemptsLeft: 0 };
    }
    persist();
    return { ok: false, status: 400, error: 'Invalid OTP.', attemptsLeft: maxAttempts - record.attempts };
  }
  otpStore.delete(key); persist();
  return { ok: true };
}
