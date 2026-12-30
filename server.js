#!/usr/bin/env node
/* UstaCAD 5.8 PRO — yordamchi server (Node 18+, qo'shimcha paketsiz)
 *
 *   GET  /            -> {ok:true,service,version}      (ulanishni tekshirish)
 *   POST /upload      -> stanok fayli (multipart: file, machine, name) UPLOAD_DIR ga saqlanadi
 *   POST /telegram    -> Telegramga uzatish (multipart: chat_id, caption, filename, initData, document)
 *   POST /pro         -> Pro tarif holati (multipart: initData) -> {ok,pro,until,id}
 *
 * Bot tokeni FAQAT shu yerda (muhit o'zgaruvchisi) turadi — brauzerga/HTML ga hech qachon yuborilmaydi.
 *
 * Muhit o'zgaruvchilari:
 *   PORT=8080  HOST=127.0.0.1
 *   ALLOWED_ORIGINS="https://sizning-sayt.uz,null"   (vergul bilan; "*" = hammasi; bo'sh = faqat "null" va localhost)
 *   UPLOAD_DIR=./uploads  MAX_BYTES=20971520  REQUEST_TIMEOUT_MS=30000  RATE_LIMIT_PER_MIN=60
 *   TELEGRAM_BOT_TOKEN=123456:ABC...   TELEGRAM_ALLOWED_CHATS="123456789,-1001234567890"
 *   TELEGRAM_API_BASE=https://api.telegram.org   TELEGRAM_TIMEOUT_MS=20000
 *   PRO_IDS="5023880281,111222333:2026-12-31"   Pro tarif ochilgan Telegram ID'lar (vergul bilan).
 *            "ID:YYYY-MM-DD" = shu sanagacha (shu kun ham kiradi). "*" = hamma uchun Pro (qulf o'chiq).
 *
 *   POST /tg-hook    -> Telegram bot webhook (bot buyruqlari: /start /pro /id, admin: /grant /revoke /list /stats)
 *
 * BOT ORQALI PRO BOSHQARUV (yangi):
 *   ADMIN_IDS="5023880281"          admin Telegram ID'lari (vergul bilan) — faqat ular /grant /revoke /list /stats ishlata oladi
 *   PUBLIC_URL=https://ustacad-server.onrender.com   shu serverning ochiq manzili (webhook avtomatik o'rnatiladi)
 *   WEBAPP_URL=https://sizning-sayt.uz/index.html    Mini App manzili (/start dagi tugma va menyu tugmasi)
 *   PRO_PRICE="50 000 so'm / oy"  PRO_CONTACT="@admin_username"   (/pro javobida ko'rinadi)
 *   PRO_FILE=./pro.json             /grant bilan berilgan Pro'lar shu faylda saqlanadi (Render'da Disk ulang!)
 *   TRIAL_DAYS=3                    3D chizish (modul qo'shish) uchun bepul sinov kunlari (0 = sinov yo'q). TRIAL_FILE=./trials.json
 *   REF_BONUS_DAYS=7                do'sti 1 oylik (30+ kun) obuna olganda taklif qilganga beriladigan bonus kunlar. REF_FILE=./refs.json
 *   USERS_FILE=./users.json         STATISTIKA: noyob foydalanuvchilar shu faylda saqlanadi (faqat Telegram ID, vaqt va sanoq). Disk ulang!
 *   BOT_USERNAME=bot_nomi           ixtiyoriy (bo'sh bo'lsa getMe orqali avtomatik topiladi)
 *   WEBHOOK_SECRET=...              ixtiyoriy; bo'sh bo'lsa tokendan avtomatik hosil qilinadi
 *
 * 5.9 YANGILIKLARI:
 *   Bot (to'lov chekini qabul qilish): /tolov — foydalanuvchi chek rasmini botga yuboradi, adminlarga tugmali xabar boradi
 *            (✅ 30 kun / ✅ 90 kun / ❌ rad), bosilgach Pro avtomatik yoqiladi va foydalanuvchiga xabar ketadi.
 *   Admin:   /broadcast [all|pro|free] MATN (tasdiqlash tugmasi bilan), /user ID, /audit [N], /backup,
 *            /restore (zaxira JSON faylni botga "/restore" izohi bilan yuboring)
 *   Avtomatik: Pro tugashidan 3 kun / 1 kun oldin va tugagach eslatma; eski yuklangan fayllarni tozalash (UPLOAD_KEEP_DAYS)
 *   Yangi muhit o'zgaruvchilari:
 *     PAY_INFO="Karta: 8600 .... .... ...."   /tolov javobida ko'rinadi        PRO_PLAN_DAYS="30,90"  tasdiqlash tugmalari (kun)
 *     TZ_OFFSET_HOURS=5 (Toshkent)  Pro muddati mahalliy sana bo'yicha tugaydi    INITDATA_MAX_AGE_SEC=259200  (standart 3 kun)
 *     UPLOAD_KEEP_DAYS=30 (0 = o'chirmaslik)  MAX_CONCURRENT=4  EXTRA_FILE=./extra.json
 *     TRUST_PROXY_HOPS=N  (ixtiyoriy) proksi ortida haqiqiy IP ni o'ngdan N-chi elementdan oladi; bo'sh = avvalgidek (birinchi element)
 *
 * DIQQAT: server stanokni O'ZI ishga tushirmaydi — faylni qabul qilib saqlaydi, xolos.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = '5.9';
const ALLOWED_EXT = ['.tap', '.nc', '.gcode', '.dxf', '.csv', '.txt', '.json', '.pdf'];
/* /telegram orqali yuborilmaydigan (xavfli) kengaytmalar */
const BLOCKED_TG_EXT = ['.exe', '.bat', '.cmd', '.com', '.scr', '.msi', '.apk', '.jar', '.dll', '.lnk', '.vbs', '.ps1', '.sh', '.js', '.html', '.htm', '.svg'];
/* Bepul fayllar (mijozdagi PRO_FREE_RE bilan mos). OXIRIGACHA tekshiriladi: "ustacad-zaxira-x.dxf" kabi nom bilan Pro'ni aylanib o'tib bo'lmaydi */
const FREE_RE = /^(ustacad-loyiha(?:[_-][\w-]{0,40})?\.(?:png|json|pdf)|ustacad-zaxira-\d{8}\.json|ustacad-jurnal\.json|ustacad-prisadka\.json|(?:ustacad-)?taklif\.pdf)$/i;
let TZ_H = 5; // Toshkent (UTC+5): Pro muddati mahalliy sana bo'yicha tugaydi (avval UTC edi — 05:00 gacha uzaygan)
const ID_RE = /^\d{3,15}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const onlyIds = (o) => { const r = {}; if (o && typeof o === 'object' && !Array.isArray(o)) for (const k of Object.keys(o)) if (ID_RE.test(k)) r[k] = o[k]; return r; }; // "__proto__" kabi kalitlardan himoya

function loadPro(file) {
  try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {}; }
  catch (e) { return {}; }
}
function saveJson(file, obj) {
  scheduleRemote();
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, 1)); fs.renameSync(tmp, file); return true; }
  catch (e) { console.error(path.basename(file) + ' saqlanmadi:', e && e.message); return false; }
}
function savePro(cfg) { return saveJson(cfg.proFile, cfg.dynPro); }

/* ===================== BULUT SAQLASH (Upstash Redis REST) =====================
 * Render'ning bepul tarifida fayllar server qayta ishga tushganda o'chadi. Shuning uchun Pro, sinov, taklif va
 * statistika bulutga ham nusxalanadi va server ishga tushganda qaytariladi.
 *   UPSTASH_REDIS_REST_URL=https://xxxx.upstash.io   UPSTASH_REDIS_REST_TOKEN=...   (upstash.com — bepul)
 */
let ACTIVE = null, remoteTimer = null;
const remoteOn = (cfg) => !!(cfg && cfg.kvUrl && cfg.kvToken);
async function kvCmd(cfg, cmd) {
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), 10000);
  try {
    const r = await fetch(cfg.kvUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.kvToken, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd), signal: ac.signal });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.error) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j.result;
  } finally { clearTimeout(tm); }
}
async function pushRemote(cfg) {
  if (!remoteOn(cfg)) return false;
  // Bulutdan hali o'qilmagan bo'lsa YOZILMAYDI: aks holda bo'sh holat bulutdagi Pro ro'yxatini o'chiradi. Avval tiklash qayta uriniladi.
  if (!cfg.remoteReady) return restoreRemote(cfg);
  try { await kvCmd(cfg, ['SET', cfg.kvKey, JSON.stringify({ v: 2, pro: cfg.dynPro, trials: cfg.trials, refs: cfg.refs, users: cfg.users, extra: cfg.extra })]); return true; }
  catch (e) { console.error('Bulutga saqlanmadi:', e && e.message); return false; }
}
function scheduleRemote() {
  if (!remoteOn(ACTIVE) || remoteTimer) return;
  remoteTimer = setTimeout(() => { remoteTimer = null; pushRemote(ACTIVE); }, 1500);
}
function restoreRemote(cfg) {
  // bir vaqtda faqat bitta tiklash ishlaydi
  if (!cfg.restoring) cfg.restoring = doRestore(cfg).finally(() => { cfg.restoring = null; });
  return cfg.restoring;
}
async function doRestore(cfg) {
  if (!remoteOn(cfg)) { console.log('Bulut saqlash: o\'chiq (UPSTASH_* berilmagan) — Render\'da ma\'lumot yo\'qolishi mumkin!'); return false; }
  try {
    const raw = await kvCmd(cfg, ['GET', cfg.kvKey]);
    if (raw) {
      mergeState(cfg, JSON.parse(raw), 'old'); // diskdagi yangiroq ma'lumot ustun (Render'da disk o'chsa — bulutdagisi tiklanadi)
      persistAll(cfg);
      console.log('Bulutdan tiklandi: Pro ' + Object.keys(cfg.dynPro).length + ', foydalanuvchi ' + Object.keys(cfg.users).length);
    } else console.log('Bulutda ma\'lumot yo\'q — birinchi nusxa yuboriladi');
    cfg.remoteReady = true;
    await pushRemote(cfg);
    return true;
  } catch (e) { console.error('Bulutdan tiklab bo\'lmadi:', e && e.message); return false; }
}

/* ---- holatni birlashtirish (bulutdan tiklash va /restore uchun). prefer: 'old' = mavjudi ustun, 'new' = fayldagi ustun ---- */
function loadExtra(file) {
  const o = loadPro(file);
  return { notes: onlyIds(o.notes), pays: (o.pays && typeof o.pays === 'object' && !Array.isArray(o.pays)) ? o.pays : {}, audit: Array.isArray(o.audit) ? o.audit.slice(-300) : [] };
}
function persistAll(cfg) {
  saveJson(cfg.proFile, cfg.dynPro); saveJson(cfg.trialFile, cfg.trials); saveJson(cfg.refFile, cfg.refs); saveJson(cfg.usersFile, cfg.users); saveJson(cfg.extraFile, cfg.extra);
  cfg._usersDirty = false;
}
function mergeState(cfg, st, prefer) {
  if (!st || typeof st !== 'object') return;
  const put = (dst, id, v) => { if (prefer === 'new' || !Object.prototype.hasOwnProperty.call(dst, id)) dst[id] = v; };
  const P = onlyIds(st.pro);
  for (const id of Object.keys(P)) { const v = P[id]; if (v === '' || (typeof v === 'string' && DATE_RE.test(v))) put(cfg.dynPro, id, v); }
  const T = onlyIds(st.trials);
  for (const id of Object.keys(T)) { const v = Number(T[id]); if (v > 0) put(cfg.trials, id, v); }
  const R = onlyIds(st.refs);
  for (const id of Object.keys(R)) { const r = R[id]; if (r && typeof r === 'object' && ID_RE.test(String(r.by))) { const o = { by: String(r.by), t: Number(r.t) || Date.now(), rewarded: !!r.rewarded }; if (Number(r.rt) > 0) o.rt = Number(r.rt); put(cfg.refs, id, o); } }
  const U = onlyIds(st.users), n = (x) => Number(x) || 0;
  for (const id of Object.keys(U)) {
    const u = U[id]; if (!u || typeof u !== 'object') continue;
    const nu = { first: n(u.first) || Date.now(), last: n(u.last) || Date.now(), bot: n(u.bot), app: n(u.app) };
    if (u.old) nu.old = 1; if (u.blocked) nu.blocked = 1;
    const cur = cfg.users[id];
    if (!cur) cfg.users[id] = nu;
    else { cur.first = Math.min(cur.first || nu.first, nu.first); cur.last = Math.max(cur.last || 0, nu.last); cur.bot = Math.max(cur.bot || 0, nu.bot); cur.app = Math.max(cur.app || 0, nu.app); if (cur.old && !nu.old) delete cur.old; }
  }
  const X = st.extra;
  if (X && typeof X === 'object') {
    const N = onlyIds(X.notes);
    for (const id of Object.keys(N)) if (Array.isArray(N[id])) cfg.extra.notes[id] = Array.from(new Set((cfg.extra.notes[id] || []).concat(N[id].filter((x) => typeof x === 'string')))).slice(-8);
    if (X.pays && typeof X.pays === 'object' && !Array.isArray(X.pays)) {
      for (const pid of Object.keys(X.pays)) {
        const v = X.pays[pid];
        if (/^[0-9a-f]{8}$/.test(pid) && v && typeof v === 'object' && ID_RE.test(String(v.uid)) && !cfg.extra.pays[pid]) cfg.extra.pays[pid] = { uid: String(v.uid), t: Number(v.t) || 0, st: String(v.st || 'new').slice(0, 24), msgs: Array.isArray(v.msgs) ? v.msgs.filter((q) => q && typeof q.m === 'number').slice(0, 10) : [] };
      }
    }
    if (Array.isArray(X.audit) && X.audit.length > cfg.extra.audit.length) cfg.extra.audit = X.audit.slice(-300).filter((e) => e && typeof e === 'object').map((e) => ({ t: n(e.t), by: String(e.by || '').slice(0, 20), a: String(e.a || '').slice(0, 30), d: String(e.d || '').slice(0, 200) }));
  }
  cfg._usersDirty = true;
}

/* ===================== STATISTIKA: noyob foydalanuvchilar ===================== */
/* users.json: { "<telegram_id>": { first, last, bot, app } }  — first/last = vaqt (ms), bot = bot xabarlari soni, app = ilova ochilishlar soni */
function flushUsers(cfg) {
  if (!cfg._usersDirty) return;
  if (saveJson(cfg.usersFile, cfg.users)) cfg._usersDirty = false;
}
function touchUser(cfg, id, src) {
  if (!id || !cfg.users) return;
  id = String(id);
  if (!/^\d{3,15}$/.test(id)) return;
  const now = Date.now();
  let u = cfg.users[id];
  const isNew = !u;
  if (!u) u = cfg.users[id] = { first: now, last: now, bot: 0, app: 0 };
  u.last = now;
  if (src === 'bot' && u.blocked) delete u.blocked; // qaytib yozdi — bloklamagan
  u[src] = (Number(u[src]) || 0) + 1;
  cfg._usersDirty = true;
  if (isNew) flushUsers(cfg); // yangi odam darhol saqlanadi, qolganlari har 60 soniyada
}
function statsOf(cfg) {
  const now = Date.now(), DAY = 864e5, all = Object.values(cfg.users);
  const cnt = (f) => all.filter(f).length;
  const proIds = new Set(Object.keys(cfg.dynPro).concat(cfg.proIds.map(x => x.split(':')[0]).filter(x => /^\d+$/.test(x))));
  let pro = 0; for (const id of proIds) if (proStatus(cfg, id).pro) pro++;
  const refs = Object.values(cfg.refs);
  return {
    total: all.length,
    new24: cnt(u => now - u.first < DAY),
    new7: cnt(u => now - u.first < 7 * DAY),
    act24: cnt(u => now - u.last < DAY),
    act7: cnt(u => now - u.last < 7 * DAY),
    act30: cnt(u => now - u.last < 30 * DAY),
    botUsers: cnt(u => u.bot > 0),
    appUsers: cnt(u => u.app > 0),
    pro,
    trials: Object.keys(cfg.trials).length,
    refs: refs.length,
    refsPaid: refs.filter(r => r && r.rewarded).length,
    blocked: cnt(u => u.blocked)
  };
}
function statsText(cfg) {
  const s = statsOf(cfg);
  return '📊 UstaCAD statistikasi\n\n' +
    '👥 Jami foydalanuvchi: ' + s.total + '\n' +
    '🆕 Yangi: 24 soatda ' + s.new24 + ', 7 kunda ' + s.new7 + '\n' +
    '🔥 Faol: 24 soatda ' + s.act24 + ', 7 kunda ' + s.act7 + ', 30 kunda ' + s.act30 + '\n\n' +
    '🤖 Botga yozganlar: ' + s.botUsers + '\n' +
    '🛠 Ilovani ochganlar: ' + s.appUsers + '\n' +
    '⭐ Faol Pro: ' + s.pro + '\n' +
    '🎁 Bepul sinov boshlaganlar: ' + s.trials + '\n' +
    '🤝 Takliflar: ' + s.refs + ' (obuna olgani: ' + s.refsPaid + ')' +
    '\n🚫 Botni bloklaganlar: ' + s.blocked +
    '\n\n💾 Saqlash: ' + (remoteOn(cfg) ? 'bulut (Upstash) + disk' : '⚠️ faqat disk — Render qayta ishga tushsa Pro/statistika yo\'qoladi!') +
    '\n\nEslatma: sanoq statistika yoqilgandan boshlanadi. Eski foydalanuvchilar faqat sinov/Pro/taklif fayllarida bo\'lsa qo\'shilgan.';
}

/* 3D chizish (modul qo'shish) uchun bepul sinov: birinchi kirgan paytdan TRIAL_DAYS kun (standart 3). Faqat serverda hisoblanadi. */
function trialState(cfg, id, create) {
  if (!cfg.trialDays || !id) return { trial: false, trialUntil: 0 };
  id = String(id);
  let t = Number(cfg.trials[id]);
  if (!(t > 0)) {
    if (!create) return { trial: false, trialUntil: 0 };
    t = cfg.trials[id] = Date.now(); saveJson(cfg.trialFile, cfg.trials);
  }
  const until = t + cfg.trialDays * 864e5;
  return { trial: Date.now() < until, trialUntil: until };
}

function cfgFromEnv(env) {
  env = env || process.env;
  const num = (k, d) => { const v = Number(env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
  const list = (k) => String(env[k] || '').split(',').map(s => s.trim()).filter(Boolean);
  const cfg = {
    port: (env.PORT !== undefined && env.PORT !== '' && Number.isInteger(Number(env.PORT)) && Number(env.PORT) >= 0 && Number(env.PORT) < 65536) ? Number(env.PORT) : 8080,
    host: env.HOST || (env.PORT ? '0.0.0.0' : '127.0.0.1'),
    origins: list('ALLOWED_ORIGINS'),
    uploadDir: path.resolve(env.UPLOAD_DIR || './uploads'),
    maxBytes: num('MAX_BYTES', 20 * 1024 * 1024),
    reqTimeout: num('REQUEST_TIMEOUT_MS', 30000),
    rate: num('RATE_LIMIT_PER_MIN', 60),
    tgToken: String(env.TELEGRAM_BOT_TOKEN || '').trim(),
    tgChats: list('TELEGRAM_ALLOWED_CHATS'),
    proIds: list('PRO_IDS'),
    admins: list('ADMIN_IDS'),
    webappUrl: String(env.WEBAPP_URL || '').trim(),
    publicUrl: String(env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    proFile: path.resolve(env.PRO_FILE || './pro.json'),
    proPrice: String(env.PRO_PRICE || '').trim(),
    proContact: String(env.PRO_CONTACT || '').trim(),
    hookSecret: String(env.WEBHOOK_SECRET || '').trim(),
    dynPro: loadPro(path.resolve(env.PRO_FILE || './pro.json')),
    trialDays: (env.TRIAL_DAYS !== undefined && env.TRIAL_DAYS !== '' && Number.isFinite(Number(env.TRIAL_DAYS)) && Number(env.TRIAL_DAYS) >= 0) ? Number(env.TRIAL_DAYS) : 3,
    trialFile: path.resolve(env.TRIAL_FILE || path.join(path.dirname(path.resolve(env.PRO_FILE || './pro.json')), 'trials.json')),
    refFile: path.resolve(env.REF_FILE || path.join(path.dirname(path.resolve(env.PRO_FILE || './pro.json')), 'refs.json')),
    refs: loadPro(path.resolve(env.REF_FILE || path.join(path.dirname(path.resolve(env.PRO_FILE || './pro.json')), 'refs.json'))),
    refBonusDays: (Number.isInteger(Number(env.REF_BONUS_DAYS)) && Number(env.REF_BONUS_DAYS) > 0) ? Number(env.REF_BONUS_DAYS) : 7,
    botUsername: String(env.BOT_USERNAME || '').trim().replace(/^@/, ''),
    trials: loadPro(path.resolve(env.TRIAL_FILE || path.join(path.dirname(path.resolve(env.PRO_FILE || './pro.json')), 'trials.json'))),
    usersFile: path.resolve(env.USERS_FILE || path.join(path.dirname(path.resolve(env.PRO_FILE || './pro.json')), 'users.json')),
    kvUrl: String(env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, ''),
    kvToken: String(env.UPSTASH_REDIS_REST_TOKEN || '').trim(),
    kvKey: String(env.KV_KEY || 'ustacad:state').trim(),
    tgBase: String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, ''),
    tgTimeout: num('TELEGRAM_TIMEOUT_MS', 20000),
    tzOffset: (env.TZ_OFFSET_HOURS !== undefined && env.TZ_OFFSET_HOURS !== '' && Number.isFinite(Number(env.TZ_OFFSET_HOURS))) ? Number(env.TZ_OFFSET_HOURS) : 5,
    trustHops: (env.TRUST_PROXY_HOPS !== undefined && env.TRUST_PROXY_HOPS !== '' && Number.isInteger(Number(env.TRUST_PROXY_HOPS)) && Number(env.TRUST_PROXY_HOPS) > 0) ? Number(env.TRUST_PROXY_HOPS) : 0,
    maxConcurrent: num('MAX_CONCURRENT', 4),
    keepDays: (env.UPLOAD_KEEP_DAYS !== undefined && env.UPLOAD_KEEP_DAYS !== '' && Number.isFinite(Number(env.UPLOAD_KEEP_DAYS)) && Number(env.UPLOAD_KEEP_DAYS) >= 0) ? Number(env.UPLOAD_KEEP_DAYS) : 30,
    initMaxAge: num('INITDATA_MAX_AGE_SEC', 259200), // Mini App sessiyasi uzoq ochiq tursa initData 24 soatda eskirib, "Ruxsat yo'q" chiqardi
    payInfo: String(env.PAY_INFO || '').trim(),
    planDays: (() => { const a = list('PRO_PLAN_DAYS').map(Number).filter((x) => Number.isInteger(x) && x > 0 && x <= 3650).slice(0, 4); return a.length ? a : [30, 90]; })(),
    extraFile: path.resolve(env.EXTRA_FILE || path.join(path.dirname(path.resolve(env.PRO_FILE || './pro.json')), 'extra.json'))
  };
  ACTIVE = cfg;
  TZ_H = cfg.tzOffset;
  cfg.extra = loadExtra(cfg.extraFile);
  cfg.users = loadPro(cfg.usersFile);
  cfg._usersDirty = false;
  /* Eski foydalanuvchilarni (sinov/Pro/taklif fayllaridan) bir marta qo'shib qo'yamiz, shunda sanoq 0 dan boshlanmaydi */
  const seed = (id, t) => { id = String(id); if (/^\d{3,15}$/.test(id) && !cfg.users[id]) { cfg.users[id] = { first: t, last: t, bot: 0, app: 0, old: 1 }; cfg._usersDirty = true; } };
  for (const [id, t] of Object.entries(cfg.trials)) seed(id, Number(t) || Date.now());
  for (const id of Object.keys(cfg.dynPro)) seed(id, Date.now());
  for (const [id, r] of Object.entries(cfg.refs)) { seed(id, (r && r.t) || Date.now()); if (r && r.by) seed(r.by, r.t || Date.now()); }
  flushUsers(cfg);
  return cfg;
}

class HttpErr extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function originAllowed(cfg, origin) {
  if (!origin) return true; // brauzersiz mijoz (curl) — CORS ishlatmaydi
  if (cfg.origins.includes('*')) return true;
  if (cfg.origins.length) return cfg.origins.includes(origin);
  return origin === 'null' || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
}

/* Telegram Mini App initData tekshiruvi (rasmiy algoritm: HMAC-SHA256, "WebAppData") */
function verifyInitData(initData, token, maxAgeSec) {
  if (!initData || !token) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  const a = Buffer.from(calc, 'hex'), b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const age = Math.floor(Date.now() / 1000) - Number(p.get('auth_date') || 0);
  if (!(age >= 0 && age <= (maxAgeSec || 86400))) return null;
  try { return JSON.parse(p.get('user') || 'null'); } catch (e) { return null; }
}

/* Pro tarif: PRO_IDS ro'yxati bo'yicha. "*" = hamma Pro; "ID:YYYY-MM-DD" = muddatli. Bir necha yozuv bo'lsa: cheksiz > eng kech sana. */
function proStatus(cfg, userId) {
  const envList = (cfg && cfg.proIds) || [], dyn = (cfg && cfg.dynPro) || {};
  if (envList.includes('*') || dyn['*'] === '') return { pro: true, until: null, all: true };
  if (!userId) return { pro: false };
  const id0 = String(userId), today = todayStr();
  const untils = [];
  for (const item of envList) { const i = item.indexOf(':'); const id = i < 0 ? item : item.slice(0, i); if (id === id0) untils.push(i < 0 ? '' : item.slice(i + 1)); }
  if (Object.prototype.hasOwnProperty.call(dyn, id0)) untils.push(dyn[id0] || '');
  let best = null, unlimited = false, expired = null;
  for (const until of untils) {
    if (until && !DATE_RE.test(until)) continue;
    if (!until) unlimited = true;
    else if (until < today) { if (!expired || until > expired) expired = until; }
    else if (!best || until > best) best = until;
  }
  if (unlimited) return { pro: true, until: null };
  if (best) return { pro: true, until: best };
  return expired ? { pro: false, expired } : { pro: false };
}

function readBody(req, limit, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0, done = false;
    const fail = (err) => { if (done) return; done = true; clearTimeout(timer); req.removeAllListeners('data'); reject(err); req.resume(); };
    const timer = setTimeout(() => fail(new HttpErr(408, 'So\'rov vaqti tugadi')), timeoutMs);
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) return fail(new HttpErr(413, 'Fayl juda katta (maks. ' + Math.round(limit / 1048576) + ' MB)'));
    req.on('data', (c) => { size += c.length; if (size > limit) return fail(new HttpErr(413, 'Fayl juda katta (maks. ' + Math.round(limit / 1048576) + ' MB)')); chunks.push(c); });
    req.on('end', () => { if (done) return; done = true; clearTimeout(timer); resolve(Buffer.concat(chunks)); });
    req.on('error', () => fail(new HttpErr(400, 'So\'rov uzildi')));
    req.on('aborted', () => fail(new HttpErr(400, 'So\'rov uzildi')));
  });
}

async function readForm(req, cfg, limit) {
  const ct = String(req.headers['content-type'] || '');
  if (!/^multipart\/form-data;\s*boundary=/i.test(ct)) throw new HttpErr(415, 'multipart/form-data kerak');
  const buf = await readBody(req, limit || (cfg.maxBytes + 65536), cfg.reqTimeout);
  try { return await new Response(buf, { headers: { 'content-type': ct } }).formData(); }
  catch (e) { throw new HttpErr(400, 'multipart noto\'g\'ri'); }
}

function safeName(n) {
  let b = path.basename(String(n || 'fayl')).replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'fayl';
  return b;
}

/* ===================== Telegram bot: Pro boshqaruvi (webhook) ===================== */
const todayStr = () => new Date(Date.now() + TZ_H * 36e5).toISOString().slice(0, 10);
function addDays(base, days) { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
function hookSecret(cfg) { return cfg.hookSecret || crypto.createHash('sha256').update('hook:' + cfg.tgToken).digest('hex').slice(0, 48); }

async function tgCall0(cfg, method, payload) {
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), cfg.tgTimeout);
  try {
    const r = await fetch(cfg.tgBase + '/bot' + cfg.tgToken + '/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), signal: ac.signal });
    return await r.json().catch(() => null);
  } catch (e) { return null; } finally { clearTimeout(tm); }
}
/* 429 (Too Many Requests) bo'lsa retry_after kutib, 2 martagacha qayta uriniladi */
async function tgCall(cfg, method, payload, tries) {
  const j = await tgCall0(cfg, method, payload);
  if (j && j.ok === false && j.error_code === 429 && (tries || 0) < 2) {
    const w = Math.min(10, Number(j.parameters && j.parameters.retry_after) || 1);
    await new Promise((r) => setTimeout(r, w * 1000));
    return tgCall(cfg, method, payload, (tries || 0) + 1);
  }
  return j;
}
const say = (cfg, chat, text, extra) => tgCall(cfg, 'sendMessage', Object.assign({ chat_id: chat, text: String(text).slice(0, 4000), disable_web_page_preview: true }, extra || {}));
/* Foydalanuvchiga xabar: yetib borganini qaytaradi; bloklagan/topilmasa belgilab qo'yadi (ommaviy xabarlarda o'tkazib yuboriladi) */
async function sendUser(cfg, id, text, extra) {
  const r = await say(cfg, id, text, extra);
  if (r && r.ok) return true;
  const u = cfg.users && cfg.users[String(id)];
  if (u && r && (r.error_code === 403 || (r.error_code === 400 && /chat not found/i.test(String(r.description || ''))))) { u.blocked = 1; cfg._usersDirty = true; }
  return false;
}
const redact = (cfg, x) => cfg.tgToken ? String(x).split(cfg.tgToken).join('***') : String(x);

function proLine(cfg, id) {
  const st = proStatus(cfg, id);
  if (st.pro) return st.all ? '⭐ Pro: faol (hamma uchun ochiq)' : (st.until ? '⭐ Pro: faol — ' + st.until + ' gacha' : '⭐ Pro: faol (cheksiz)');
  return st.expired ? '🔒 Pro muddati ' + st.expired + ' kuni tugagan' : '🔒 Pro: yoqilmagan (bepul tarif)';
}
function appButton(cfg) {
  return cfg.webappUrl ? { reply_markup: { inline_keyboard: [[{ text: '🛠 UstaCAD ni ochish', web_app: { url: cfg.webappUrl } }]] } } : {};
}
function proInfo(cfg, id) {
  let t = proLine(cfg, id) + '\n🆔 Sizning ID: ' + id;
  if (!proStatus(cfg, id).pro) {
    const tr = trialState(cfg, id, true);
    if (cfg.trialDays) t += tr.trial ? '\n🎁 Bepul sinov (3D chizish): ' + Math.max(1, Math.ceil((tr.trialUntil - Date.now()) / 864e5)) + ' kun qoldi' : '\n⌛ Bepul sinov tugagan — 3D chizish uchun Pro kerak';
    t += '\n\nPro tarifda: raskroy, DXF, Excel, yorliq, CNC fayllarini yuklab olish ochiladi.';
    if (cfg.proPrice) t += '\n💰 Narxi: ' + cfg.proPrice;
    t += '\n💳 Pro olish: /tolov (to\'lov qilib, chekni shu botga yuboring).' + (cfg.proContact ? ' Savollar: ' + cfg.proContact : '');
  }
  t += '\n\n🤝 Do\'st taklif qiling, +' + cfg.refBonusDays + ' kun Pro oling: /taklif';
  return t;
}

/* ---- Taklif tizimi: do'st 1 oylik obuna olsa, taklif qilgan odamga +REF_BONUS_DAYS kun Pro ---- */
function refLink(cfg, id) { return cfg.botUsername ? 'https://t.me/' + cfg.botUsername + '?start=ref_' + id : null; }
function refStats(cfg, id) {
  let n = 0, ok = 0;
  for (const v of Object.values(cfg.refs)) if (v && v.by === String(id)) { n++; if (v.rewarded) ok++; }
  return { n, ok };
}
function registerRef(cfg, invitee, inviter) {
  invitee = String(invitee); inviter = String(inviter);
  if (invitee === inviter || (cfg.refs[inviter] && cfg.refs[inviter].by === invitee) || cfg.refs[invitee] || cfg.trials[invitee] || proStatus(cfg, invitee).pro) return false; // faqat yangi foydalanuvchi
  cfg.refs[invitee] = { by: inviter, t: Date.now(), rewarded: false };
  saveJson(cfg.refFile, cfg.refs);
  return true;
}
async function rewardRef(cfg, invitee) {
  const r = cfg.refs[String(invitee)];
  if (!r || r.rewarded) return null;
  r.rewarded = true; r.rt = Date.now();
  const inv = r.by, unlimited = cfg.dynPro[inv] === '';
  if (!unlimited) grantPro(cfg, inv, cfg.refBonusDays);
  saveJson(cfg.refFile, cfg.refs);
  const st = proStatus(cfg, inv);
  await sendUser(cfg, inv, '🎁 Taklif bonusi! Siz taklif qilgan do\'stingiz 1 oylik obuna oldi.' + (unlimited ? '' : '\nSizga +' + cfg.refBonusDays + ' kun Pro qo\'shildi' + (st.until ? ' (' + st.until + ' gacha)' : '') + '.'));
  return { inviter: inv, unlimited };
}

function grantPro(cfg, id, days) {
  const cur = cfg.dynPro[id];
  if (cur === '' && days !== null) return true; // cheksiz Pro pasaytirilmaydi
  if (days === null) cfg.dynPro[id] = '';
  else { let base = todayStr(); if (cur && cur > base) base = cur; cfg.dynPro[id] = addDays(base, days); }
  return savePro(cfg);
}

/* ===================== AUDIT (admin harakatlari jurnali) ===================== */
function audit(cfg, who, action, detail) {
  if (!cfg.extra) return;
  cfg.extra.audit.push({ t: Date.now(), by: String(who), a: String(action), d: String(detail || '').slice(0, 200) });
  if (cfg.extra.audit.length > 300) cfg.extra.audit.splice(0, cfg.extra.audit.length - 300);
  saveJson(cfg.extraFile, cfg.extra);
}
const fmtT = (t) => new Date(Number(t) + TZ_H * 36e5).toISOString().replace('T', ' ').slice(0, 16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const daysLeft = (until) => Math.round((Date.parse(until + 'T00:00:00Z') - Date.parse(todayStr() + 'T00:00:00Z')) / 864e5);

/* ===================== Pro tugashi haqida eslatma ===================== */
function proUntilIds(cfg) {
  const ids = new Set(Object.keys(cfg.dynPro).filter((id) => ID_RE.test(id)));
  for (const item of cfg.proIds) { const i = item.indexOf(':'); const id = i < 0 ? item : item.slice(0, i); if (ID_RE.test(id)) ids.add(id); }
  return ids;
}
async function reminderTick(cfg) {
  if (!cfg.tgToken || !cfg.extra) return 0;
  let sent = 0, changed = false;
  for (const id of proUntilIds(cfg)) {
    const st = proStatus(cfg, id);
    let stage = null, until = null, left = 0;
    if (st.pro && st.until) { until = st.until; left = daysLeft(until); if (left >= 0 && left <= 1) stage = '1'; else if (left > 1 && left <= 3) stage = '3'; }
    else if (!st.pro && st.expired) { until = st.expired; left = daysLeft(until); if (left < 0 && left >= -7) stage = 'x'; }
    if (!stage) continue;
    const key = until + '|' + stage, seen = cfg.extra.notes[id] || [];
    if (seen.includes(key)) continue;
    cfg.extra.notes[id] = seen.concat(key).slice(-8); changed = true;
    const txt = stage === 'x' ? '🔒 Pro tarifingiz ' + until + ' kuni tugadi.'
      : stage === '1' ? '⚠️ Pro tarifingiz ' + (left === 0 ? 'bugun' : 'ertaga') + ' tugaydi (' + until + ').'
      : '⏳ Pro tarifingiz ' + until + ' da tugaydi (' + left + ' kun qoldi).';
    if (await sendUser(cfg, id, txt + '\n\nUzaytirish: /tolov' + (cfg.proPrice ? '\n💰 Narxi: ' + cfg.proPrice : ''), appButton(cfg))) sent++;
    await sleep(60);
  }
  if (changed) saveJson(cfg.extraFile, cfg.extra);
  return sent;
}

/* ===================== To'lov cheki oqimi ===================== */
const payCool = new Map(), hintCool = new Map();
function payKb(cfg, pid) {
  return { inline_keyboard: [cfg.planDays.map((d) => ({ text: '✅ ' + d + ' kun', callback_data: 'p:ok:' + pid + ':' + d })), [{ text: '❌ Rad etish', callback_data: 'p:no:' + pid }]] };
}
async function handleReceipt(cfg, m, uid) {
  if (!m.photo && !m.document) return;
  if (!cfg.admins.length) return sendUser(cfg, uid, '⚠️ To\'lovni qabul qiluvchi admin sozlanmagan.' + (cfg.proContact ? ' ' + cfg.proContact + ' ga yozing.' : ''));
  const now = Date.now();
  if (now - (payCool.get(uid) || 0) < 20000) return sendUser(cfg, uid, '⏳ Biroz kuting — oldingi chekingiz yuborilmoqda.');
  payCool.set(uid, now); if (payCool.size > 2000) payCool.clear();
  const pid = crypto.randomBytes(4).toString('hex');
  const rec = cfg.extra.pays[pid] = { uid, t: now, st: 'new', msgs: [] };
  const who = [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') + (m.from.username ? ' (@' + m.from.username + ')' : '');
  const cap = ('💳 To\'lov cheki\n👤 ' + who + '\n🆔 ' + uid + '\n' + proLine(cfg, uid) + (m.caption ? '\n\n' + m.caption : '')).slice(0, 1000);
  for (const a of cfg.admins) {
    const r = await tgCall(cfg, 'copyMessage', { chat_id: a, from_chat_id: m.chat.id, message_id: m.message_id, caption: cap, reply_markup: payKb(cfg, pid) });
    if (r && r.ok && r.result) rec.msgs.push({ c: a, m: r.result.message_id });
  }
  if (!rec.msgs.length) { delete cfg.extra.pays[pid]; return sendUser(cfg, uid, '⚠️ Chekni adminga yuborib bo\'lmadi. Birozdan keyin qayta urinib ko\'ring.'); }
  const keys = Object.keys(cfg.extra.pays).sort((x, y) => cfg.extra.pays[x].t - cfg.extra.pays[y].t);
  while (keys.length > 200) delete cfg.extra.pays[keys.shift()];
  saveJson(cfg.extraFile, cfg.extra);
  return sendUser(cfg, uid, '✅ Chekingiz adminga yuborildi. Tasdiqlangach sizga xabar keladi.');
}
async function closePay(cfg, rec, label) {
  for (const x of rec.msgs || []) await tgCall(cfg, 'editMessageReplyMarkup', { chat_id: x.c, message_id: x.m, reply_markup: { inline_keyboard: [[{ text: label, callback_data: 'noop' }]] } });
}

/* ===================== Ommaviy xabar (admin) ===================== */
const BROADCASTS = new Map();
let bcRunning = false;
function audienceIds(cfg, aud) {
  return Object.keys(cfg.users).filter((id) => { const u = cfg.users[id]; if (!u || u.blocked) return false; if (aud === 'all') return true; const pro = proStatus(cfg, id).pro; return aud === 'pro' ? pro : !pro; });
}
async function runBroadcast(cfg, bc, adminChat, adminId) {
  bcRunning = true; let ok = 0, fail = 0, ids = [];
  try {
    ids = audienceIds(cfg, bc.aud);
    for (const id of ids) { if (await sendUser(cfg, id, bc.text)) ok++; else fail++; await sleep(55); } // Telegram chegarasi ~30 xabar/soniya
    audit(cfg, adminId, 'broadcast', bc.aud + ': ' + ok + '/' + ids.length);
  } finally { bcRunning = false; }
  return say(cfg, adminChat, '📣 Yuborildi: ' + ok + '\nYetmadi/bloklagan: ' + fail + '\nJami: ' + ids.length);
}

/* ===================== Zaxira va tiklash (admin) ===================== */
async function sendBackup(cfg, chat) {
  const snap = JSON.stringify({ v: 2, t: Date.now(), pro: cfg.dynPro, trials: cfg.trials, refs: cfg.refs, users: cfg.users, extra: cfg.extra }, null, 1);
  const fd = new FormData();
  fd.append('chat_id', String(chat));
  fd.append('caption', '💾 UstaCAD zaxira nusxasi (' + todayStr() + ').\nTiklash: shu faylni botga "/restore" izohi bilan yuboring.');
  fd.append('document', new Blob([snap], { type: 'application/json' }), 'ustacad-backup-' + todayStr() + '.json');
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), cfg.tgTimeout);
  try {
    const r = await fetch(cfg.tgBase + '/bot' + cfg.tgToken + '/sendDocument', { method: 'POST', body: fd, signal: ac.signal });
    const j = await r.json().catch(() => null);
    if (!j || j.ok !== true) return say(cfg, chat, '⚠️ Zaxirani yuborib bo\'lmadi: ' + redact(cfg, (j && j.description) || ('HTTP ' + r.status)).slice(0, 160));
  } catch (e) { return say(cfg, chat, '⚠️ Zaxirani yuborib bo\'lmadi (Telegramga ulanmadi).'); }
  finally { clearTimeout(tm); }
}
async function restoreFromDoc(cfg, chat, uid, doc) {
  if (!doc || !doc.file_id) return;
  if (doc.file_size > 5 * 1048576) return say(cfg, chat, '⚠️ Fayl juda katta (maks. 5 MB).');
  const gf = await tgCall(cfg, 'getFile', { file_id: doc.file_id });
  if (!gf || !gf.ok || !gf.result || !gf.result.file_path) return say(cfg, chat, '⚠️ Faylni Telegramdan olib bo\'lmadi.');
  let st = null;
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), cfg.tgTimeout);
  try { const r = await fetch(cfg.tgBase + '/file/bot' + cfg.tgToken + '/' + gf.result.file_path, { signal: ac.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); st = JSON.parse(await r.text()); }
  catch (e) { return say(cfg, chat, '⚠️ Fayl o\'qilmadi yoki JSON emas.'); }
  finally { clearTimeout(tm); }
  if (!st || typeof st !== 'object' || Array.isArray(st) || !(st.pro || st.users || st.trials || st.refs)) return say(cfg, chat, '⚠️ Bu UstaCAD zaxira fayli emas.');
  const sz = () => [cfg.dynPro, cfg.trials, cfg.refs, cfg.users].map((o) => Object.keys(o).length);
  const a = sz(); mergeState(cfg, st, 'new'); persistAll(cfg); const b = sz();
  audit(cfg, uid, 'restore', 'pro ' + a[0] + '>' + b[0] + ', users ' + a[3] + '>' + b[3]);
  return say(cfg, chat, '♻️ Tiklandi.\nPro: ' + a[0] + ' → ' + b[0] + '\nSinov: ' + a[1] + ' → ' + b[1] + '\nTakliflar: ' + a[2] + ' → ' + b[2] + '\nFoydalanuvchilar: ' + a[3] + ' → ' + b[3]);
}

/* ===================== Bot xabarlari ===================== */
async function handleBotMessage(cfg, m) {
  if (!m || !m.from || m.from.is_bot || !m.chat || m.chat.type !== 'private') return;
  const hasText = typeof m.text === 'string';
  if (!hasText && !m.photo && !m.document) return;
  const uid = String(m.from.id), chat = m.chat.id;
  touchUser(cfg, uid, 'bot'); // statistika: botga yozgan har bir odam
  const admin = cfg.admins.includes(uid);

  if (!hasText) { // rasm/fayl: admin "/restore" izohi bilan zaxira yuborsa — tiklash; oddiy foydalanuvchi — to'lov cheki
    if (admin) return (m.document && /^\/restore\b/i.test(String(m.caption || ''))) ? restoreFromDoc(cfg, chat, uid, m.document) : undefined;
    return handleReceipt(cfg, m, uid);
  }
  const parts = m.text.trim().split(/\s+/);
  const cmd = parts[0].split('@')[0].toLowerCase();

  if (cmd === '/start' || cmd === '/id') {
    const mm = /^ref_(\d{4,15})$/.exec(parts[1] || '');
    if (cmd === '/start' && mm && registerRef(cfg, uid, mm[1])) say(cfg, mm[1], '👤 Sizning havolangiz orqali yangi foydalanuvchi qo\'shildi. U 1 oylik obuna olsa, sizga +' + cfg.refBonusDays + ' kun Pro beriladi!');
    return say(cfg, chat, '👋 UstaCAD botiga xush kelibsiz!\n\n' + proInfo(cfg, uid), appButton(cfg));
  }
  if (cmd === '/taklif' || cmd === '/invite') {
    trialState(cfg, uid, true); // botdan foydalangan odam "yangi" hisoblanmaydi
    const l = refLink(cfg, uid), st = refStats(cfg, uid);
    return say(cfg, chat, '🤝 Do\'st taklif qiling!\n\nSizning havolangiz:\n' + (l || '(bot nomi hali aniqlanmadi — birozdan keyin urinib ko\'ring)') + '\n\nTaklif qilgan do\'stingiz 1 oylik obuna olsa, sizga +' + cfg.refBonusDays + ' kun Pro beriladi.\n\n👥 Taklif qilinganlar: ' + st.n + '\n✅ Obuna olganlar: ' + st.ok + '\n🎁 Olingan bonus: ' + st.ok * cfg.refBonusDays + ' kun');
  }
  if (cmd === '/pro' || cmd === '/status') return say(cfg, chat, proInfo(cfg, uid), appButton(cfg));
  if (cmd === '/tolov' || cmd === '/pay') {
    return say(cfg, chat, '💳 Pro tarifga to\'lov\n\n' + (cfg.proPrice ? '💰 Narxi: ' + cfg.proPrice + '\n' : '') + (cfg.payInfo ? cfg.payInfo + '\n' : (cfg.proContact ? 'To\'lov uchun ' + cfg.proContact + ' bilan bog\'laning.\n' : '')) + '\n📸 To\'lov qilgach, chek rasmini (skrinshot) shu botga yuboring — admin tekshirib, Pro ni yoqadi.\n🆔 Sizning ID: ' + uid);
  }
  if (cmd === '/help') {
    return say(cfg, chat, '/start — ilovani ochish\n/pro — Pro holatim va narx\n/tolov — Pro uchun to\'lov va chek yuborish\n/taklif — do\'st taklif qilib bonus olish\n/id — Telegram ID' + (admin ? '\n\nAdmin:\n/stats — statistika\n/user ID — foydalanuvchi ma\'lumoti\n/grant ID KUN — Pro berish (KUN yoki "cheksiz")\n/revoke ID — Pro olib tashlash\n/list — Pro foydalanuvchilar\n/broadcast [all|pro|free] MATN — ommaviy xabar\n/audit [N] — admin harakatlari jurnali\n/backup — zaxira nusxasi\n/restore — zaxira faylini "/restore" izohi bilan yuboring' : ''));
  }
  if (cmd[0] !== '/') { // oddiy matn: kamida 10 daqiqada bir marta yo'l-yo'riq
    if (!admin && Date.now() - (hintCool.get(uid) || 0) > 600000) { hintCool.set(uid, Date.now()); if (hintCool.size > 2000) hintCool.clear(); return say(cfg, chat, 'Buyruqlar: /help\nPro uchun to\'lov: /tolov (chek rasmini shu yerga yuboring).'); }
    return;
  }
  if (!admin) return;

  if (cmd === '/stats') return say(cfg, chat, statsText(cfg));
  if (cmd === '/audit') {
    const n = Math.min(40, Math.max(1, parseInt(parts[1], 10) || 15));
    const rows = cfg.extra.audit.slice(-n).map((e) => fmtT(e.t) + ' · ' + e.by + ' · ' + e.a + ' · ' + e.d);
    return say(cfg, chat, rows.length ? '🧾 Oxirgi harakatlar:\n' + rows.join('\n') : 'Jurnal bo\'sh.');
  }
  if (cmd === '/backup') return sendBackup(cfg, chat);
  if (cmd === '/user') {
    const id = parts[1] || '';
    if (!ID_RE.test(id)) return say(cfg, chat, 'Format: /user ID');
    const u = cfg.users[id], tr = Number(cfg.trials[id]) > 0 ? trialState(cfg, id, false) : null, r = cfg.refs[id], rs = refStats(cfg, id);
    return say(cfg, chat, '👤 ' + id + '\n' + (u ? 'Birinchi: ' + fmtT(u.first) + '\nOxirgi: ' + fmtT(u.last) + '\nBot xabarlari: ' + (u.bot || 0) + ', ilova ochilishi: ' + (u.app || 0) + (u.blocked ? '\n🚫 Botni bloklagan' : '') : 'Statistikada yo\'q') + '\n' + proLine(cfg, id) + '\n' + (tr ? '🎁 Sinov: ' + (tr.trial ? 'faol, ' + fmtT(tr.trialUntil) + ' gacha' : 'tugagan') : '🎁 Sinov: boshlanmagan') + (r ? '\n🤝 Taklif qilgan: ' + r.by + (r.rewarded ? ' (bonus berilgan)' : '') : '') + '\n👥 Taklif qilganlari: ' + rs.n + ' (obuna olgani: ' + rs.ok + ')');
  }
  if (cmd === '/broadcast' || cmd === '/xabar') {
    let rest = m.text.trim().slice(parts[0].length).trim(), aud = 'all';
    const am = /^(all|pro|free)(?:\s+|$)/i.exec(rest);
    if (am) { aud = am[1].toLowerCase(); rest = rest.slice(am[0].length).trim(); }
    if (!rest) return say(cfg, chat, 'Format: /broadcast [all|pro|free] MATN\nall — hamma, pro — faqat Pro, free — Pro bo\'lmaganlar.');
    if (rest.length > 3500) return say(cfg, chat, '⚠️ Matn juda uzun (maks. 3500 belgi).');
    const n = audienceIds(cfg, aud).length, bid = crypto.randomBytes(4).toString('hex');
    BROADCASTS.set(bid, { text: rest, aud, by: uid, t: Date.now() });
    if (BROADCASTS.size > 20) BROADCASTS.delete(BROADCASTS.keys().next().value);
    return say(cfg, chat, '📣 Xabar ko\'rinishi:\n\n' + rest + '\n\n— Auditoriya: ' + aud + ' (' + n + ' ta)', { reply_markup: { inline_keyboard: [[{ text: '✅ Yuborish (' + n + ')', callback_data: 'b:go:' + bid }, { text: '❌ Bekor', callback_data: 'b:no:' + bid }]] } });
  }
  if (cmd === '/grant') {
    const id = parts[1] || '', d = (parts[2] || '').toLowerCase();
    if (!/^\d{4,15}$/.test(id)) return say(cfg, chat, 'Format: /grant ID KUN\nMasalan: /grant 5023880281 30  yoki  /grant 5023880281 cheksiz');
    let days = null;
    if (d !== 'cheksiz') { days = Number(d); if (!Number.isInteger(days) || days < 1 || days > 3650) return say(cfg, chat, 'KUN 1 dan 3650 gacha butun son yoki "cheksiz" bo\'lsin.'); }
    const saved = grantPro(cfg, id, days);
    const st = proStatus(cfg, id);
    const rb = (days !== null && days >= 30) ? await rewardRef(cfg, id) : null; // 1 oylik obuna -> taklif qilgan odamga bonus
    audit(cfg, uid, 'grant', id + ' ' + (days === null ? 'cheksiz' : '+' + days + ' kun'));
    const got = await sendUser(cfg, id, '🎉 Pro tarif yoqildi: ' + (st.until ? st.until + ' gacha' : 'cheksiz') + '.\nIlovani qayta oching.', appButton(cfg));
    return say(cfg, chat, '✅ ' + id + ' ga Pro berildi: ' + (st.until ? st.until + ' gacha' : 'cheksiz') + (saved ? '' : '\n⚠️ Faylga saqlab bo\'lmadi — server qayta ishga tushsa yo\'qoladi.') + (rb ? '\n🎁 Taklif bonusi: ' + rb.inviter + (rb.unlimited ? ' (allaqachon cheksiz Pro)' : ' ga +' + cfg.refBonusDays + ' kun') : '') + (got ? '' : '\n⚠️ Foydalanuvchiga xabar yetmadi (botni ishga tushirmagan yoki bloklagan).'));
  }
  if (cmd === '/revoke') {
    const id = parts[1] || '';
    if (!/^\d{4,15}$/.test(id)) return say(cfg, chat, 'Format: /revoke ID');
    if (!(id in cfg.dynPro)) return say(cfg, chat, id + ' botdan berilgan Pro ro\'yxatida yo\'q' + (cfg.proIds.some(x => x.split(':')[0] === id) ? ' (u PRO_IDS muhit o\'zgaruvchisida — o\'sha yerdan o\'chiring).' : '.'));
    delete cfg.dynPro[id]; savePro(cfg);
    audit(cfg, uid, 'revoke', id);
    await sendUser(cfg, id, '🔒 Pro tarifingiz o\'chirildi. Savol bo\'lsa' + (cfg.proContact ? ' ' + cfg.proContact + ' ga' : ' adminga') + ' yozing.');
    return say(cfg, chat, '🗑 ' + id + ' dan Pro olib tashlandi.');
  }
  if (cmd === '/list') {
    const rows = Object.entries(cfg.dynPro).map(([id, u]) => id + ' — ' + (u ? (u < todayStr() ? u + ' (tugagan)' : u + ' gacha') : 'cheksiz'));
    if (!rows.length) return say(cfg, chat, 'Botdan berilgan Pro yo\'q.');
    let buf = 'Pro foydalanuvchilar (' + rows.length + '):';
    for (const row of rows) { if (buf.length + row.length + 1 > 3500) { await say(cfg, chat, buf); buf = ''; } buf += (buf ? '\n' : '') + row; }
    return buf ? say(cfg, chat, buf) : undefined;
  }
}

/* ===================== Inline tugmalar (faqat adminlar) ===================== */
async function handleCallback(cfg, q) {
  if (!q || !q.from || typeof q.data !== 'string') return;
  const uid = String(q.from.id);
  const ans = (text, alert) => tgCall(cfg, 'answerCallbackQuery', { callback_query_id: q.id, text: text ? String(text).slice(0, 190) : undefined, show_alert: !!alert });
  if (q.data === 'noop') return ans();
  if (!cfg.admins.includes(uid)) return ans('Ruxsat yo\'q', true);
  const p = q.data.split(':'), adminName = q.from.first_name || uid;

  if (p[0] === 'p') { // to'lov chekini tasdiqlash / rad etish
    const rec = cfg.extra.pays[p[2]];
    if (!rec) return ans('Topilmadi (eskirgan)', true);
    if (rec.st !== 'new') return ans('Allaqachon ko\'rib chiqilgan', true);
    if (p[1] === 'ok') {
      const days = Number(p[3]);
      if (!cfg.planDays.includes(days)) return ans('Noto\'g\'ri tarif', true);
      rec.st = 'ok:' + days; rec.by = uid; // await dan OLDIN belgilanadi — ikki admin bir vaqtda bossa, ikki marta berilmaydi
      grantPro(cfg, rec.uid, days);
      const st = proStatus(cfg, rec.uid);
      const rb = days >= 30 ? await rewardRef(cfg, rec.uid) : null;
      audit(cfg, uid, 'pay-ok', rec.uid + ' +' + days + ' kun');
      await sendUser(cfg, rec.uid, '🎉 To\'lov tasdiqlandi! Pro: ' + (st.until ? st.until + ' gacha' : 'cheksiz') + '.\nIlovani qayta oching.', appButton(cfg));
      await closePay(cfg, rec, '✅ ' + days + ' kun — ' + adminName);
      return ans('Pro berildi ✅' + (rb ? ' (+taklif bonusi)' : ''));
    }
    if (p[1] === 'no') {
      rec.st = 'no'; rec.by = uid;
      audit(cfg, uid, 'pay-no', rec.uid);
      await sendUser(cfg, rec.uid, '❌ To\'lovingiz tasdiqlanmadi.' + (cfg.proContact ? ' Savol bo\'lsa ' + cfg.proContact + ' ga yozing.' : ''));
      await closePay(cfg, rec, '❌ Rad etildi — ' + adminName);
      return ans('Rad etildi');
    }
  }
  if (p[0] === 'b') { // ommaviy xabarni tasdiqlash
    const bc = BROADCASTS.get(p[2]);
    if (!bc) return ans('Eskirgan — buyruqni qayta yuboring', true);
    BROADCASTS.delete(p[2]);
    if (q.message) await tgCall(cfg, 'editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (p[1] === 'no') return ans('Bekor qilindi');
    if (bcRunning) return ans('Boshqa xabar yuborilmoqda, kuting', true);
    await ans('Yuborish boshlandi…');
    runBroadcast(cfg, bc, q.message ? q.message.chat.id : uid, uid).catch((e) => console.error('Broadcast xatosi:', redact(cfg, e && e.message)));
    return;
  }
  return ans();
}

/* Serverni ishga tushirganda: webhook, buyruqlar ro'yxati va menyu tugmasini o'rnatadi */
async function setupBot(cfg) {
  if (!cfg.tgToken) return;
  if (!cfg.botUsername) { const me = await tgCall(cfg, 'getMe', {}); if (me && me.ok && me.result && me.result.username) cfg.botUsername = me.result.username; }
  if (cfg.publicUrl) {
    const r = await tgCall(cfg, 'setWebhook', { url: cfg.publicUrl + '/tg-hook', secret_token: hookSecret(cfg), allowed_updates: ['message', 'callback_query'], drop_pending_updates: false });
    console.log('Telegram webhook:', r && r.ok ? 'o\'rnatildi' : 'XATO ' + JSON.stringify(r));
  } else console.log('Telegram webhook: PUBLIC_URL berilmagan — bot buyruqlari ishlamaydi');
  const base = [{ command: 'start', description: 'UstaCAD ni ochish' }, { command: 'pro', description: 'Pro holatim va narx' }, { command: 'tolov', description: 'Pro uchun to\'lov va chek yuborish' }, { command: 'taklif', description: 'Do\'st taklif qilib bonus olish' }, { command: 'id', description: 'Telegram ID' }, { command: 'help', description: 'Yordam' }];
  await tgCall(cfg, 'setMyCommands', { commands: base });
  const adm = [{ command: 'stats', description: 'Statistika' }, { command: 'user', description: 'Foydalanuvchi ma\'lumoti' }, { command: 'grant', description: 'Pro berish' }, { command: 'revoke', description: 'Pro olib tashlash' }, { command: 'list', description: 'Pro foydalanuvchilar' }, { command: 'broadcast', description: 'Ommaviy xabar' }, { command: 'audit', description: 'Harakatlar jurnali' }, { command: 'backup', description: 'Zaxira nusxasi' }];
  for (const a of cfg.admins) if (/^\d+$/.test(a)) await tgCall(cfg, 'setMyCommands', { commands: base.concat(adm), scope: { type: 'chat', chat_id: Number(a) } });
  if (cfg.webappUrl) await tgCall(cfg, 'setChatMenuButton', { menu_button: { type: 'web_app', text: 'UstaCAD', web_app: { url: cfg.webappUrl } } });
}

/* Eski yuklangan fayllarni o'chirish (disk to'lib ketmasin) */
async function cleanupUploads(cfg) {
  if (!cfg.keepDays) return 0;
  let n = 0; const lim = Date.now() - cfg.keepDays * 864e5;
  try {
    for (const f of await fs.promises.readdir(cfg.uploadDir)) {
      const p = path.join(cfg.uploadDir, f), st = await fs.promises.stat(p).catch(() => null);
      if (st && st.isFile() && st.mtimeMs < lim) { await fs.promises.unlink(p).catch(() => {}); n++; }
    }
  } catch (e) { /* papka hali yo'q */ }
  return n;
}

/* Webhook takroriy yetkazilsa (Telegram qayta urinadi), bir xil update ikki marta ishlanmasin */
const seenUpd = new Set(), seenQ = [];
function dupUpdate(id) {
  if (!Number.isInteger(id)) return false;
  if (seenUpd.has(id)) return true;
  seenUpd.add(id); seenQ.push(id); if (seenQ.length > 500) seenUpd.delete(seenQ.shift());
  return false;
}

function createApp(cfg) {
  const hits = new Map();
  function limited(ip, max) {
    const now = Date.now(), w = hits.get(ip) || [];
    const recent = w.filter(t => now - t < 60000); recent.push(now); hits.set(ip, recent);
    if (hits.size > 5000) { // hammasini tozalash o'rniga faqat eskirganlari o'chiriladi (aks holda IP ko'paytirib limitni nolga tushirish mumkin edi)
      for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 60000) hits.delete(k);
      if (hits.size > 20000) hits.clear();
    }
    if (recent.length > (max || cfg.rate) + 1) recent.pop(); // bitta IP yozuvi cheksiz o'smasin
    return recent.length > (max || cfg.rate);
  }
  function clientIp(req) {
    const xf = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
    if (xf.length) return cfg.trustHops > 0 ? xf[Math.max(0, xf.length - cfg.trustHops)] : xf[0];
    return req.socket.remoteAddress || '?';
  }
  /* TRUST_PROXY_HOPS sozlanmaganda birinchi X-Forwarded-For qiymatini mijoz o'zi yozishi mumkin.
     Shuning uchun proksi qo'shgan oxirgi manzilga ham umumiy (20 barobar) chegara qo'yiladi. */
  function spoofFlood(req) {
    if (cfg.trustHops > 0) return false;
    const xf = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
    return xf.length > 0 && limited('last:' + xf[xf.length - 1], cfg.rate * 20);
  }
  let busy = 0; // bir vaqtda katta fayl qabul qilish soni (xotira: har biri ~maxBytes)
  async function slot(fn) {
    if (busy >= cfg.maxConcurrent) throw new HttpErr(503, 'Server band, bir ozdan keyin urinib ko\'ring');
    busy++; try { return await fn(); } finally { busy--; }
  }
  function send(res, status, obj, extra) {
    const body = JSON.stringify(obj);
    const close = (status === 408 || status === 413) ? { 'Connection': 'close' } : {};
    res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) }, close, extra || {}));
    res.end(body);
  }

  async function handleUpload(req, res, cors) {
    const form = await readForm(req, cfg);
    if (cfg.tgToken) {
      const u = verifyInitData(String(form.get('initData') || ''), cfg.tgToken, cfg.initMaxAge);
      if (!u || !proStatus(cfg, u.id).pro) throw new HttpErr(403, 'Ruxsat yo\'q (Telegram orqali kiring, Pro kerak)');
    }
    const f = form.get('file');
    if (!f || typeof f === 'string' || typeof f.arrayBuffer !== 'function') throw new HttpErr(400, '"file" maydoni yo\'q');
    const name = safeName(form.get('name') || f.name);
    const ext = path.extname(name).toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) throw new HttpErr(400, 'Fayl turi ruxsat etilmagan (' + (ext || 'kengaytmasiz') + ')');
    const data = Buffer.from(await f.arrayBuffer());
    if (!data.length) throw new HttpErr(400, 'Fayl bo\'sh');
    if (data.length > cfg.maxBytes) throw new HttpErr(413, 'Fayl juda katta');
    await fs.promises.mkdir(cfg.uploadDir, { recursive: true });
    const saved = new Date().toISOString().replace(/[:.]/g, '-') + '_' + crypto.randomBytes(3).toString('hex') + '_' + name;
    await fs.promises.writeFile(path.join(cfg.uploadDir, saved), data, { flag: 'wx' });
    send(res, 200, { ok: true, saved, bytes: data.length }, cors);
  }

  async function handleTelegram(req, res, cors) {
    if (!cfg.tgToken) throw new HttpErr(503, 'Telegram serverda sozlanmagan (TELEGRAM_BOT_TOKEN yo\'q)');
    const form = await readForm(req, cfg);
    const chat = String(form.get('chat_id') || '').trim();
    if (!/^-?\d+$|^@\w+$/.test(chat)) throw new HttpErr(400, 'chat_id noto\'g\'ri');
    const doc = form.get('document');
    if (!doc || typeof doc === 'string' || typeof doc.arrayBuffer !== 'function') throw new HttpErr(400, '"document" maydoni yo\'q');
    if (doc.size > cfg.maxBytes) throw new HttpErr(413, 'Fayl juda katta');
    /* TUZATISH: avval TELEGRAM_ALLOWED_CHATS dagi chatga initData'siz, Pro'siz istalgan odam fayl yubora olardi. Endi har doim imzolangan initData shart. */
    const user = verifyInitData(String(form.get('initData') || ''), cfg.tgToken, cfg.initMaxAge);
    if (!user) throw new HttpErr(403, 'Ilovani Telegram bot orqali oching (initData yaroqsiz yoki eskirgan)');
    if (!(String(user.id) === chat || cfg.tgChats.includes(chat))) throw new HttpErr(403, 'Bu chatga yuborishga ruxsat yo\'q');
    const fname = safeName(form.get('filename') || doc.name);
    if (BLOCKED_TG_EXT.includes(path.extname(fname).toLowerCase())) throw new HttpErr(400, 'Fayl turi ruxsat etilmagan');
    if (!FREE_RE.test(fname) && !proStatus(cfg, user.id).pro) throw new HttpErr(402, 'Bu fayl Pro tarifda');
    const fd = new FormData();
    fd.append('chat_id', chat);
    fd.append('caption', String(form.get('caption') || '').slice(0, 1000));
    fd.append('document', new Blob([await doc.arrayBuffer()]), fname);
    const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), cfg.tgTimeout);
    let r, j;
    try {
      r = await fetch(cfg.tgBase + '/bot' + cfg.tgToken + '/sendDocument', { method: 'POST', body: fd, signal: ac.signal });
      j = await r.json().catch(() => null);
    } catch (e) {
      console.warn('[TG-FETCH]', e && e.name, redact(cfg, e && e.message), e && e.cause && e.cause.code);
      throw new HttpErr(e && e.name === 'AbortError' ? 504 : 502, e && e.name === 'AbortError' ? 'Telegram javob bermadi (vaqt tugadi)' : 'Telegramga ulanib bo\'lmadi');
    } finally { clearTimeout(tm); }
    if (!r.ok || !j || j.ok !== true) throw new HttpErr(502, 'Telegram: ' + redact(cfg, (j && j.description) || ('HTTP ' + r.status)).slice(0, 160));
    send(res, 200, { ok: true }, cors);
  }

  async function handlePro(req, res, cors) {
    const form = await readForm(req, cfg, 65536); // faqat initData keladi — 20 MB kerak emas
    const user = verifyInitData(String(form.get('initData') || ''), cfg.tgToken, cfg.initMaxAge);
    if (user) touchUser(cfg, user.id, 'app'); // statistika: ilovani ochgan (imzosi tekshirilgan) foydalanuvchi
    const pro = proStatus(cfg, user && user.id);
    const tr = (!pro.pro && user) ? trialState(cfg, user.id, true) : { trial: false, trialUntil: 0 };
    send(res, 200, Object.assign({ ok: true, now: Date.now(), id: user ? String(user.id) : null }, pro, tr), cors);
  }

  /* 3D modellar buluti: har bir Telegram foydalanuvchisi faqat o'z bo'laklarini ko'radi (Upstash) */
  async function handleModels(req, res, cors) {
    const form = await readForm(req, cfg, 262144);
    const user = verifyInitData(String(form.get('initData') || ''), cfg.tgToken, cfg.initMaxAge);
    if (!user) throw new HttpErr(403, 'Telegram ichidan qayta oching');
    if (!remoteOn(cfg)) throw new HttpErr(503, 'Serverda bulut (Upstash) sozlanmagan');
    const op = String(form.get('op') || ''), doc = String(form.get('doc') || ''), val = String(form.get('val') || '');
    const m = /^(m3d|m3c_[a-z0-9]{1,12}_(\d{1,3}))$/.exec(doc);
    if (!m || Number(m[2] || 0) >= 100) throw new HttpErr(400, "Noto'g'ri nom yoki modellar juda katta");
    const key = 'ustacad:m3:' + String(user.id) + ':' + doc;
    let result = null;
    if (op === 'set' && val && val.length <= 200000) await kvCmd(cfg, ['SET', key, val]);
    else if (op === 'get') result = await kvCmd(cfg, ['GET', key]);
    else if (op === 'del') await kvCmd(cfg, ['DEL', key]);
    else throw new HttpErr(400, "Noto'g'ri so'rov");
    send(res, 200, { ok: true, val: result }, cors);
  }

  async function handleHook(req, res) {
    if (!cfg.tgToken) throw new HttpErr(503, 'Bot sozlanmagan');
    const got = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] || '')), want = Buffer.from(hookSecret(cfg));
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new HttpErr(403, 'Ruxsat yo\'q');
    const buf = await readBody(req, 200000, 10000);
    let u = null; try { u = JSON.parse(buf.toString('utf8')); } catch (e) { throw new HttpErr(400, 'JSON noto\'g\'ri'); }
    send(res, 200, { ok: true });
    if (!u || dupUpdate(u.update_id)) return;
    const job = u.callback_query ? handleCallback(cfg, u.callback_query) : handleBotMessage(cfg, u.message);
    Promise.resolve(job).catch((e) => console.error('Bot xatosi:', redact(cfg, e && e.message)));
  }

  return async function app(req, res) {
    const origin = req.headers.origin;
    const cors = {};
    try {
      const ip = clientIp(req);
      if (!originAllowed(cfg, origin)) throw new HttpErr(403, 'Origin ruxsat etilmagan');
      if (origin) { cors['Access-Control-Allow-Origin'] = cfg.origins.includes('*') ? '*' : origin; cors['Vary'] = 'Origin'; }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, Object.assign({ 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' }, cors));
        return res.end();
      }
      const url = new URL(req.url, 'http://x'); const p = url.pathname.replace(/\/+$/, '') || '/';
      if (p !== '/tg-hook' && (spoofFlood(req) || limited(ip))) throw new HttpErr(429, 'Juda ko\'p so\'rov');
      const routes = { '/tg-hook': ['POST'], '/': ['GET'], '/health': ['GET'], '/upload': ['GET', 'POST'], '/telegram': ['GET', 'POST'], '/pro': ['GET', 'POST'], '/models': ['POST'] };
      if (!routes[p]) throw new HttpErr(404, 'Topilmadi');
      if (!routes[p].includes(req.method)) { cors['Allow'] = routes[p].join(', '); throw new HttpErr(405, 'Usul ruxsat etilmagan'); }
      if (req.method === 'GET') return send(res, 200, { ok: true, service: 'ustacad-server', version: VERSION, telegram: !!cfg.tgToken, uptime: Math.round(process.uptime()) }, cors);
      if (p === '/tg-hook') return await handleHook(req, res);
      if (p === '/upload') return await slot(() => handleUpload(req, res, cors));
      if (p === '/pro') return await handlePro(req, res, cors);
      if (p === '/models') return await slot(() => handleModels(req, res, cors));
      return await slot(() => handleTelegram(req, res, cors));
    } catch (e) {
      const status = e instanceof HttpErr ? e.status : 500;
      if (!(e instanceof HttpErr)) console.error('Ichki xato:', redact(cfg, e && e.message));
      console.warn('[REQ]', req.method, req.url, status, redact(cfg, e && e.message), '| origin:', origin || '-');
      if (status === 429 || status === 503) cors['Retry-After'] = status === 429 ? '30' : '5';
      send(res, status, { ok: false, error: e instanceof HttpErr ? e.message : 'Ichki server xatosi' }, cors);
    }
  };
}

function start(cfg) {
  cfg = cfg || cfgFromEnv();
  const server = http.createServer(createApp(cfg));
  server.requestTimeout = cfg.reqTimeout + 5000;
  server.headersTimeout = Math.min(cfg.reqTimeout, 15000);
  server.keepAliveTimeout = 5000;
  const timers = [
    setInterval(() => { if (remoteOn(cfg) && !cfg.remoteReady) restoreRemote(cfg); }, 30000),                // tiklash muvaffaqiyatsiz bo'lgan bo'lsa qayta urinish
    setInterval(() => flushUsers(cfg), 60000),                                                               // statistikani har daqiqada diskka yozish
    setInterval(() => reminderTick(cfg).catch((e) => console.error('Eslatma xatosi:', redact(cfg, e && e.message))), 6 * 3600e3), // Pro tugashi eslatmasi
    setInterval(() => cleanupUploads(cfg).catch(() => {}), 24 * 3600e3),                                      // eski fayllarni tozalash
    setTimeout(() => reminderTick(cfg).catch(() => {}), 90000),
    setTimeout(() => cleanupUploads(cfg).catch(() => {}), 5000)
  ];
  timers.forEach((t) => t.unref && t.unref());
  server.on('close', () => timers.forEach((t) => { clearInterval(t); clearTimeout(t); }));
  return new Promise((resolve, reject) => {
    server.once('error', reject); // masalan EADDRINUSE — avval va'da hech qachon tugamasdi
    server.listen(cfg.port, cfg.host, () => { server.removeListener('error', reject); server.on('error', (e) => console.error('Server xatosi:', e && e.message)); resolve(server); });
  });
}

module.exports = { setupBot, handleBotMessage, handleCallback, grantPro, cfgFromEnv, createApp, start, verifyInitData, originAllowed, proStatus, statsOf, touchUser, restoreRemote, pushRemote, reminderTick, cleanupUploads, mergeState, FREE_RE };

if (require.main === module) {
  const cfg = cfgFromEnv();
  let server = null, closing = false;
  const bye = (code) => { // Render qayta ishga tushirganda sanoq va Pro yo'qolmasin
    if (closing) return; closing = true;
    try { if (server) server.close(); } catch (e) { /* yopilgan */ }
    flushUsers(cfg); saveJson(cfg.extraFile, cfg.extra);
    Promise.race([pushRemote(cfg), new Promise((r) => setTimeout(r, 4000))]).then(() => process.exit(code || 0));
  };
  process.on('SIGTERM', () => bye(0)); process.on('SIGINT', () => bye(0));
  process.on('unhandledRejection', (e) => console.error('unhandledRejection:', redact(cfg, (e && e.message) || e)));
  process.on('uncaughtException', (e) => { console.error('uncaughtException:', redact(cfg, (e && e.stack) || e)); bye(1); });
  restoreRemote(cfg).catch(() => false)
    .then(() => start(cfg))
    .then((s) => { server = s; setupBot(cfg).catch((e) => console.error('Bot sozlash xatosi:', redact(cfg, e && e.message))); console.log('UstaCAD server ' + VERSION + ' http://' + cfg.host + ':' + s.address().port + '  (telegram: ' + (cfg.tgToken ? 'yoqilgan' : 'sozlanmagan') + ')'); })
    .catch((e) => { console.error('Server ishga tushmadi:', e && e.message); process.exit(1); });
}
