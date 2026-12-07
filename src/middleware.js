const crypto = require('crypto');
const session = require('express-session');
const { db, get } = require('./db');
const { LANGS, translate, categoryName } = require('./i18n');

// ---- Session store kept in SQLite so logins and carts survive restarts ----
class SqliteStore extends session.Store {
  constructor() {
    super();
    db.exec('CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expires INTEGER NOT NULL)');
    this.getStmt = db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?');
    this.setStmt = db.prepare('INSERT OR REPLACE INTO sessions (sid, sess, expires) VALUES (?, ?, ?)');
    this.delStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
    setInterval(() => db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()), 3600 * 1000).unref();
  }
  get(sid, cb) {
    try {
      const row = this.getStmt.get(sid);
      if (!row || row.expires < Date.now()) return cb(null, null);
      cb(null, JSON.parse(row.sess));
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try {
      const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 30 * 864e5;
      this.setStmt.run(sid, JSON.stringify(sess), expires);
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { this.delStmt.run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
}

// ---- Helpers available in every view ----
const money = (n) => 'RWF ' + Math.round(Number(n) || 0).toLocaleString('en-US');

function locals(req, res, next) {
  // Language: ?lang=xx, then session, then browser, then English
  if (req.query.lang && LANGS[req.query.lang]) req.session.lang = req.query.lang;
  if (!req.session.lang) {
    const al = (req.headers['accept-language'] || '').slice(0, 2);
    req.session.lang = LANGS[al] ? al : 'en';
  }
  const lang = req.session.lang;

  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  if (!req.session.cart) req.session.cart = [];

  let user = null;
  if (req.session.userId) {
    user = get('SELECT id, name, email, phone, role FROM users WHERE id = ?', req.session.userId) || null;
    if (!user) delete req.session.userId;
  }
  req.user = user;
  if (user) {
    req.store = get('SELECT * FROM stores WHERE user_id = ?', user.id) || null;
  }

  res.locals.user = user;
  res.locals.myStore = req.store || null;
  res.locals.lang = lang;
  res.locals.LANGS = LANGS;
  res.locals.t = (key, vars) => translate(lang, key, vars);
  res.locals.catName = (c) => categoryName(c, lang);
  res.locals.money = money;
  res.locals.csrf = req.session.csrf;
  res.locals.cartCount = req.session.cart.reduce((s, i) => s + i.qty, 0);
  res.locals.unread = user ? get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', user.id).n : 0;
  res.locals.flash = req.session.flash || [];
  req.session.flash = [];
  res.locals.path = req.path;
  res.locals.query = req.query;
  res.locals.siteName = process.env.SITE_NAME || 'Dynamic Mall';
  // Online payment is offered when Flutterwave is set up, or in local testing (demo payments)
  res.locals.onlinePayments = Boolean(process.env.FLW_SECRET_KEY) || process.env.NODE_ENV !== 'production';
  res.locals.supportPhone = process.env.SUPPORT_PHONE || '';
  res.locals.supportEmail = process.env.SUPPORT_EMAIL || '';
  res.locals.urlWithLang = (code) => {
    const u = new URL(req.originalUrl, 'http://x');
    u.searchParams.set('lang', code);
    return u.pathname + u.search;
  };
  next();
}

function flash(req, type, msg) {
  if (!req.session.flash) req.session.flash = [];
  req.session.flash.push({ type, msg });
}

// ---- CSRF protection for every form POST (the payment webhook is excluded in server.js) ----
function csrfCheck(req, res, next) {
  if (req.method !== 'POST') return next();
  const token = (req.body && req.body._csrf) || req.get('x-csrf-token');
  const a = Buffer.from(String(token || ''));
  const b = Buffer.from(String(req.session.csrf || ''));
  if (a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
  res.status(403).render('error', { title: 'Session expired', message: 'Your session expired. Please go back, refresh the page and try again.' });
}

function requireLogin(req, res, next) {
  if (req.user) return next();
  flash(req, 'info', translate(req.session.lang, 'login_to_continue'));
  res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
}

function requireAdmin(req, res, next) {
  if (req.user && req.user.role === 'admin') return next();
  if (!req.user) return requireLogin(req, res, next);
  res.status(403).render('error', { title: 'Not allowed', message: 'This page is for administrators only.' });
}

function requireVendor(req, res, next) {
  if (!req.user) return requireLogin(req, res, next);
  if (!req.store) return res.redirect('/sell');
  if (req.store.status !== 'approved') {
    return res.render('vendor/pending', { title: 'Store under review', store: req.store });
  }
  next();
}

// Simple in-memory rate limit for login/register (per IP)
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    if (req.method !== 'POST') return next();
    const key = req.ip + req.path;
    const now = Date.now();
    const rec = hits.get(key) || { n: 0, reset: now + windowMs };
    if (now > rec.reset) { rec.n = 0; rec.reset = now + windowMs; }
    rec.n++;
    hits.set(key, rec);
    if (rec.n > max) return res.status(429).render('error', { title: 'Too many attempts', message: 'Too many attempts. Please wait a few minutes and try again.' });
    next();
  };
}

module.exports = { SqliteStore, locals, flash, csrfCheck, requireLogin, requireAdmin, requireVendor, rateLimit, money };
