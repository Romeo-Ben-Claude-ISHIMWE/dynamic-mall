// Database layer: SQLite via Node's built-in node:sqlite (Node 22.13+), no native build needed.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const dbPath = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'mall.db');
let db;
try {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
} catch (err) {
  console.error(`Cannot open the database at ${dbPath}: ${err.message}`);
  console.error('Check that DATABASE_PATH points to a folder the app can write to (on Render: a disk mounted at /var/data).');
  process.exit(1);
}
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer',          -- customer | vendor | admin
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  phone TEXT,
  address TEXT,
  logo TEXT,
  momo_number TEXT,                                -- where the vendor wants payouts
  status TEXT NOT NULL DEFAULT 'pending',          -- pending | approved | suspended
  commission_rate REAL,                            -- NULL = use platform default
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_rw TEXT,
  name_fr TEXT,
  slug TEXT NOT NULL UNIQUE,
  icon TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT,
  price INTEGER NOT NULL,                          -- RWF, whole francs
  compare_price INTEGER,                           -- old price, shows a sale badge when higher
  image TEXT,
  stock INTEGER NOT NULL DEFAULT 0,
  sizes TEXT,                                      -- comma separated, e.g. "38,39,40"
  colors TEXT,                                     -- comma separated
  active INTEGER NOT NULL DEFAULT 1,
  sales_count INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id);
CREATE INDEX IF NOT EXISTS idx_products_cat ON products(category_id);

CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  address TEXT NOT NULL,
  district TEXT,
  notes TEXT,
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  payment_method TEXT NOT NULL,                    -- flutterwave | cash
  payment_status TEXT NOT NULL DEFAULT 'pending',  -- pending | paid | failed | refunded
  status TEXT NOT NULL DEFAULT 'pending',          -- pending | confirmed | processing | out_for_delivery | delivered | cancelled
  tx_ref TEXT,
  flw_transaction_id TEXT,
  stock_restored INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_txref ON orders(tx_ref);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  image TEXT,
  size TEXT,
  color TEXT,
  price INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  commission_rate REAL NOT NULL,
  vendor_status TEXT NOT NULL DEFAULT 'new'        -- new | preparing | ready
);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_items_store ON order_items(store_id);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  link TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  reference TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`);

const get = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

// Upgrades for databases created by earlier versions
const productCols = all('PRAGMA table_info(products)').map((c) => c.name);
if (!productCols.includes('featured')) db.exec('ALTER TABLE products ADD COLUMN featured INTEGER NOT NULL DEFAULT 0');
if (!productCols.includes('rating_avg')) db.exec('ALTER TABLE products ADD COLUMN rating_avg REAL NOT NULL DEFAULT 0');
if (!productCols.includes('rating_count')) db.exec('ALTER TABLE products ADD COLUMN rating_count INTEGER NOT NULL DEFAULT 0');

db.exec(`
CREATE TABLE IF NOT EXISTS product_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_images_product ON product_images(product_id);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (product_id, user_id)
);

CREATE TABLE IF NOT EXISTS delivery_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  fee INTEGER NOT NULL DEFAULT 0,
  eta TEXT,                                        -- e.g. "Same day"
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
`);

// Recalculate a product's average stars after a review changes
function refreshRating(productId) {
  const r = db.prepare('SELECT COUNT(*) AS n, COALESCE(AVG(rating), 0) AS avg FROM reviews WHERE product_id = ?').get(productId);
  db.prepare('UPDATE products SET rating_avg = ?, rating_count = ? WHERE id = ?').run(Math.round(r.avg * 10) / 10, r.n, productId);
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const DEFAULT_SETTINGS = {
  commission_rate: '10',      // % the platform keeps from each vendor sale
  delivery_fee: '1500',       // RWF
  free_delivery_over: '50000' // RWF, 0 = never free
};

function setting(key) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : DEFAULT_SETTINGS[key];
}
function setSetting(key, value) {
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
}

function notify(userId, message, link) {
  run('INSERT INTO notifications(user_id, message, link) VALUES(?, ?, ?)', userId, message, link || null);
}

// What a store has earned (after commission) on paid, non-cancelled orders, and what is still owed.
function storeBalance(storeId) {
  const earned = get(`
    SELECT COALESCE(SUM(oi.price * oi.qty), 0) AS gross,
           COALESCE(SUM(oi.price * oi.qty * oi.commission_rate / 100.0), 0) AS commission
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.store_id = ? AND o.payment_status = 'paid' AND o.status != 'cancelled'`, storeId);
  const paid = get('SELECT COALESCE(SUM(amount), 0) AS paid FROM payouts WHERE store_id = ?', storeId).paid;
  const gross = Math.round(earned.gross);
  const commission = Math.round(earned.commission);
  const net = gross - commission;
  return { gross, commission, net, paid, balance: net - paid };
}

function slugify(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
}

function uniqueStoreSlug(name) {
  const base = slugify(name);
  let slug = base, i = 2;
  while (get('SELECT 1 FROM stores WHERE slug = ?', slug)) slug = `${base}-${i++}`;
  return slug;
}

module.exports = { db, get, all, run, tx, setting, setSetting, notify, storeBalance, slugify, uniqueStoreSlug, refreshRating };
