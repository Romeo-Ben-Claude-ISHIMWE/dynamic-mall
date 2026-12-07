require('dotenv').config({ quiet: true });
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');

const { setting, setSetting } = require('./src/db');
const { SqliteStore, locals, csrfCheck } = require('./src/middleware');
const { seed } = require('./src/seed');

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Session secret: use SESSION_SECRET if set; otherwise create one once and keep it in the database,
// so logins survive restarts even when the host has no environment variables set up yet.
let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  sessionSecret = setting('session_secret');
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(32).toString('hex');
    setSetting('session_secret', sessionSecret);
  }
  if (isProd) console.log('Note: SESSION_SECRET is not set, so a generated one stored in the database is used.');
}

const { UPLOAD_DIR } = require('./src/catalog');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
seed();
require('./src/catalog-import').importCatalog(UPLOAD_DIR);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      formAction: ["'self'", 'https://checkout.flutterwave.com', 'https://*.flutterwave.com'],
      upgradeInsecureRequests: isProd ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));

// Installable app: the service worker must be served from the site root to control every page
app.get('/sw.js', (req, res) => {
  res.set({ 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json').sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
});
app.get('/offline', (req, res) => res.render('offline', { siteName: process.env.SITE_NAME || 'Dynamic Mall' }));

app.use('/public', express.static(path.join(__dirname, 'public'), { maxAge: isProd ? '7d' : 0 }));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: isProd ? '7d' : 0 }));

// Flutterwave webhook: JSON body, no session or CSRF (verified by secret hash instead)
app.use('/payments/webhook', express.json({ limit: '1mb' }), require('./routes/webhook'));

app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(session({
  store: new SqliteStore(),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: true,
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 30 * 864e5 },
}));
app.use(locals);

// Multipart forms (image uploads) check CSRF inside their routes, after the file is parsed.
app.use((req, res, next) => (req.is('multipart/form-data') ? next() : csrfCheck(req, res, next)));

app.use(require('./routes/auth'));
app.use(require('./routes/shop'));
app.use(require('./routes/cart'));
app.use(require('./routes/payments'));
app.use(require('./routes/vendor'));
app.use('/admin', require('./routes/admin'));

app.get('/health', (req, res) => res.json({ ok: true }));

app.use((req, res) => res.status(404).render('error', { title: 'Page not found', message: 'We could not find that page.' }));

app.use((err, req, res, next) => {
  console.error(err);
  const message = err.code === 'LIMIT_FILE_SIZE' ? 'That image is too big (max 3 MB).' : (err.expose ? err.message : 'Something went wrong. Please try again.');
  res.status(err.status || 500).render('error', { title: 'Error', message });
});

app.listen(PORT, () => {
  console.log(`Dynamic Mall running on http://localhost:${PORT}`);
  if (!process.env.FLW_SECRET_KEY) {
    console.log(isProd
      ? 'Payments: cash on delivery only (add FLW_SECRET_KEY to turn on MoMo and card payments)'
      : 'Payments: DEMO mode (add FLW_SECRET_KEY to .env for real Flutterwave payments)');
  }
  if (!process.env.SMTP_HOST) console.log('Email alerts: off (add SMTP settings to turn them on)');
});
