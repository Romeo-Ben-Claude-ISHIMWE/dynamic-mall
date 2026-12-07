const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { get, all, run, tx, setting, setSetting, storeBalance, slugify, uniqueStoreSlug, notify, refreshRating } = require('../src/db');
const { flash, requireAdmin, csrfCheck } = require('../src/middleware');
const mail = require('../src/mailer');
const { STATUSES, setStatus } = require('../src/orders');
const { upload, uploadProduct, mainFile, discardUploads, galleryOf, saveGallery, removeProductFiles, removeUpload, productForm, validateProduct, categories } = require('../src/catalog');

router.use(requireAdmin);

router.get('/', (req, res) => {
  const stats = {
    users: get(`SELECT COUNT(*) AS n FROM users WHERE role != 'admin'`).n,
    stores: get(`SELECT COUNT(*) AS n FROM stores WHERE status = 'approved'`).n,
    pendingStores: get(`SELECT COUNT(*) AS n FROM stores WHERE status = 'pending'`).n,
    products: get('SELECT COUNT(*) AS n FROM products WHERE active = 1').n,
    openOrders: get(`SELECT COUNT(*) AS n FROM orders WHERE status IN ('confirmed','processing','out_for_delivery')`).n,
    revenue: get(`SELECT COALESCE(SUM(total), 0) AS n FROM orders WHERE payment_status = 'paid' AND status != 'cancelled'`).n,
    commission: Math.round(get(`SELECT COALESCE(SUM(oi.price * oi.qty * oi.commission_rate / 100.0), 0) AS n FROM order_items oi
                                JOIN orders o ON o.id = oi.order_id WHERE o.payment_status = 'paid' AND o.status != 'cancelled'`).n),
    today: get(`SELECT COUNT(*) AS n FROM orders WHERE date(created_at) = date('now')`).n,
  };
  const recent = all('SELECT * FROM orders ORDER BY id DESC LIMIT 10');
  const hasDemo = Boolean(get(`SELECT 1 FROM users WHERE email = 'vendor1@dynamicmall.rw'`));
  res.render('admin/dashboard', { title: 'Admin', stats, recent, hasDemo });
});

// ---------- Vendors ----------
router.get('/vendors', (req, res) => {
  const stores = all(`SELECT s.*, u.name AS owner_name, u.email AS owner_email, u.role AS owner_role,
                      (SELECT COUNT(*) FROM products WHERE store_id = s.id) AS product_count
                      FROM stores s JOIN users u ON u.id = s.user_id
                      ORDER BY CASE s.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, s.id DESC`);
  res.render('admin/vendors', { title: 'Vendors', stores, defaultRate: setting('commission_rate') });
});

router.post('/vendors/:id/status', (req, res) => {
  const status = ['approved', 'suspended', 'pending'].includes(req.body.status) ? req.body.status : null;
  const store = get('SELECT * FROM stores WHERE id = ?', parseInt(req.params.id, 10) || 0);
  if (store && status && get(`SELECT role FROM users WHERE id = ?`, store.user_id).role !== 'admin') {
    run('UPDATE stores SET status = ? WHERE id = ?', status, store.id);
    if (status === 'approved') notify(store.user_id, `Your store "${store.name}" is approved. Start adding products!`, '/vendor');
    if (status === 'approved') mail.sendToUser(store.user_id, `Your store ${store.name} is approved`, 'Your store is live!', `<p>Good news: <strong>${mail.esc(store.name)}</strong> is approved. Customers can now find you. Add your products to start selling.</p>`, { label: 'Open your dashboard', url: `${mail.appUrl()}/vendor` });
    if (status === 'suspended') notify(store.user_id, `Your store "${store.name}" has been suspended. Contact support for details.`, '/vendor');
    flash(req, 'success', `${store.name} is now ${status}.`);
  }
  res.redirect(req.body.back === 'detail' && store ? `/admin/vendors/${store.id}` : '/admin/vendors');
});

router.post('/vendors/:id/commission', (req, res) => {
  const raw = String(req.body.commission_rate || '').trim();
  const rate = raw === '' ? null : Math.min(100, Math.max(0, parseFloat(raw) || 0));
  run('UPDATE stores SET commission_rate = ? WHERE id = ?', rate, parseInt(req.params.id, 10) || 0);
  flash(req, 'success', 'Commission updated (applies to new orders).');
  res.redirect('/admin/vendors');
});

// ---------- Orders ----------
router.get('/orders', (req, res) => {
  const status = STATUSES.includes(req.query.status) ? req.query.status : null;
  const q = String(req.query.q || '').trim();
  let where = 'WHERE 1=1';
  const params = [];
  if (status) { where += ' AND status = ?'; params.push(status); }
  if (q) { where += ' AND (code LIKE ? OR customer_name LIKE ? OR phone LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const orders = all(`SELECT * FROM orders ${where} ORDER BY id DESC LIMIT 200`, ...params);
  res.render('admin/orders', { title: 'Orders', orders, status, q, STATUSES });
});

router.get('/orders/:code', (req, res, next) => {
  const order = get('SELECT * FROM orders WHERE code = ?', req.params.code);
  if (!order) return next();
  const items = all(`SELECT oi.*, s.name AS store_name, s.phone AS store_phone, s.address AS store_address
                     FROM order_items oi JOIN stores s ON s.id = oi.store_id WHERE oi.order_id = ?`, order.id);
  const events = all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id', order.id);
  res.render('admin/order', { title: `Order ${order.code}`, order, items, events, STATUSES });
});

router.post('/orders/:code/status', (req, res, next) => {
  const order = get('SELECT * FROM orders WHERE code = ?', req.params.code);
  if (!order) return next();
  try {
    setStatus(order.id, String(req.body.status), String(req.body.note || '').trim().slice(0, 200) || null);
    flash(req, 'success', 'Order updated and customer notified.');
  } catch (e) {
    flash(req, 'error', e.message);
  }
  res.redirect(`/admin/orders/${order.code}`);
});

router.post('/orders/:code/refunded', (req, res, next) => {
  const order = get('SELECT * FROM orders WHERE code = ?', req.params.code);
  if (!order) return next();
  // Record a refund you made in the Flutterwave dashboard
  if (order.payment_status === 'paid') {
    run(`UPDATE orders SET payment_status = 'refunded', updated_at = datetime('now') WHERE id = ?`, order.id);
    if (order.status !== 'cancelled') setStatus(order.id, 'cancelled', 'Refunded');
    flash(req, 'success', 'Marked as refunded.');
  }
  res.redirect(`/admin/orders/${order.code}`);
});

// ---------- Categories ----------
router.get('/categories', (req, res) => {
  const categories = all('SELECT c.*, (SELECT COUNT(*) FROM products WHERE category_id = c.id) AS product_count FROM categories c ORDER BY sort, name');
  res.render('admin/categories', { title: 'Categories', categories });
});

router.post('/categories', (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (name.length < 2) { flash(req, 'error', 'Enter a category name.'); return res.redirect('/admin/categories'); }
  let slug = slugify(name);
  if (get('SELECT 1 FROM categories WHERE slug = ?', slug)) slug += '-' + Date.now().toString(36);
  run('INSERT INTO categories(name, name_rw, name_fr, slug, icon, sort) VALUES(?, ?, ?, ?, ?, ?)',
    name, String(req.body.name_rw || '').trim() || null, String(req.body.name_fr || '').trim() || null, slug,
    String(req.body.icon || '').trim().slice(0, 4) || '🛍️', parseInt(req.body.sort, 10) || 0);
  flash(req, 'success', 'Category added.');
  res.redirect('/admin/categories');
});

router.post('/categories/:id/delete', (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  if (get('SELECT 1 FROM products WHERE category_id = ?', id)) flash(req, 'error', 'Move or delete the products in this category first.');
  else { run('DELETE FROM categories WHERE id = ?', id); flash(req, 'success', 'Category deleted.'); }
  res.redirect('/admin/categories');
});

// ---------- Payouts to vendors ----------
router.get('/payouts', (req, res) => {
  const stores = all(`SELECT * FROM stores WHERE status != 'pending' ORDER BY name`).map((s) => ({ ...s, ...storeBalance(s.id) }));
  const history = all('SELECT p.*, s.name AS store_name FROM payouts p JOIN stores s ON s.id = p.store_id ORDER BY p.id DESC LIMIT 50');
  res.render('admin/payouts', { title: 'Payouts', stores, history });
});

router.post('/payouts', (req, res) => {
  const store = get('SELECT * FROM stores WHERE id = ?', parseInt(req.body.store_id, 10) || 0);
  const amount = parseInt(req.body.amount, 10) || 0;
  if (!store || amount <= 0) { flash(req, 'error', 'Choose a store and an amount.'); return res.redirect('/admin/payouts'); }
  const { balance } = storeBalance(store.id);
  if (amount > balance) { flash(req, 'error', `Amount is more than what is owed (RWF ${balance}).`); return res.redirect('/admin/payouts'); }
  run('INSERT INTO payouts(store_id, amount, reference) VALUES(?, ?, ?)', store.id, amount, String(req.body.reference || '').slice(0, 100));
  notify(store.user_id, `Payout of RWF ${amount.toLocaleString('en-US')} sent to you.`, '/vendor');
  flash(req, 'success', 'Payout recorded.');
  res.redirect('/admin/payouts');
});

// ---------- Settings ----------
router.get('/settings', (req, res) => {
  res.render('admin/settings', {
    title: 'Settings',
    s: { commission_rate: setting('commission_rate'), delivery_fee: setting('delivery_fee'), free_delivery_over: setting('free_delivery_over') },
  });
});

router.post('/settings', (req, res) => {
  setSetting('commission_rate', Math.min(100, Math.max(0, parseFloat(req.body.commission_rate) || 0)));
  if (req.body.delivery_fee !== undefined) setSetting('delivery_fee', Math.max(0, parseInt(req.body.delivery_fee, 10) || 0));
  setSetting('free_delivery_over', Math.max(0, parseInt(req.body.free_delivery_over, 10) || 0));
  flash(req, 'success', 'Settings saved.');
  res.redirect('/admin/settings');
});

// =====================================================================
// Products: the admin can add, edit, feature, hide or delete any product
// =====================================================================
const allStores = () => all(`SELECT s.id, s.name, s.status, u.role AS owner_role FROM stores s JOIN users u ON u.id = s.user_id
                             ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, s.name`);

// Tell a vendor when the admin changes their catalog (not for the marketplace's own store)
function tellOwner(storeId, message) {
  const s = get(`SELECT s.user_id, u.role FROM stores s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, storeId);
  if (s && s.role !== 'admin') notify(s.user_id, message, '/vendor/products');
}

const PRODUCT_FILTERS = {
  live: ' AND p.active = 1', hidden: ' AND p.active = 0', featured: ' AND p.featured = 1',
  sale: ' AND p.compare_price > p.price', low: ' AND p.stock <= 3',
};

router.get('/products', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const storeId = parseInt(req.query.store, 10) || 0;
  const catId = parseInt(req.query.category, 10) || 0;
  const filter = PRODUCT_FILTERS[req.query.status] ? req.query.status : '';
  let where = 'WHERE 1=1';
  const params = [];
  if (q) { where += ' AND (p.name LIKE ? OR p.description LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  if (storeId) { where += ' AND p.store_id = ?'; params.push(storeId); }
  if (catId) { where += ' AND p.category_id = ?'; params.push(catId); }
  if (filter) where += PRODUCT_FILTERS[filter];
  const total = get(`SELECT COUNT(*) AS n FROM products p ${where}`, ...params).n;
  const size = 50;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const products = all(`SELECT p.*, s.name AS store_name, s.status AS store_status, c.name AS cat_name
                        FROM products p JOIN stores s ON s.id = p.store_id LEFT JOIN categories c ON c.id = p.category_id
                        ${where} ORDER BY p.id DESC LIMIT ? OFFSET ?`, ...params, size, (page - 1) * size);
  res.render('admin/products', {
    title: 'Products', products, total, page, pages: Math.max(1, Math.ceil(total / size)),
    stores: allStores(), categories: categories(), f: { q, store: storeId, category: catId, status: filter },
  });
});

router.get('/products/new', (req, res) => {
  const storeId = parseInt(req.query.store, 10) || (get(`SELECT s.id FROM stores s JOIN users u ON u.id = s.user_id WHERE u.role = 'admin' LIMIT 1`) || {}).id;
  res.render('admin/product-form', { title: 'Add product', product: { active: 1, store_id: storeId }, stores: allStores(), categories: categories(), errors: [] });
});

function adminProductFields(body) {
  return { ...productForm(body), featured: body.featured ? 1 : 0, store_id: parseInt(body.store_id, 10) || 0 };
}

router.post('/products/new', uploadProduct, csrfCheck, (req, res) => {
  const main = mainFile(req);
  const f = adminProductFields(req.body);
  const errors = validateProduct(f);
  if (!get('SELECT 1 FROM stores WHERE id = ?', f.store_id)) errors.push('Choose the store this product belongs to.');
  if (!main) errors.push('Please upload a main product photo (JPG, PNG or WebP, max 3 MB).');
  if (errors.length) {
    discardUploads(req);
    return res.status(400).render('admin/product-form', { title: 'Add product', product: f, gallery: [], stores: allStores(), categories: categories(), errors });
  }
  const ins = run(`INSERT INTO products(store_id, category_id, name, slug, description, price, compare_price, image, stock, sizes, colors, active, featured)
                 VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    f.store_id, f.category_id, f.name, slugify(f.name), f.description, f.price, f.compare_price, '/uploads/' + main.filename,
    f.stock, f.sizes, f.colors, f.active, f.featured);
  saveGallery(Number(ins.lastInsertRowid), req);
  tellOwner(f.store_id, `The admin added "${f.name}" to your store.`);
  flash(req, 'success', `"${f.name}" added.`);
  res.redirect(req.body.again ? `/admin/products/new?store=${f.store_id}` : `/admin/products?store=${f.store_id}`);
});

router.get('/products/:id/edit', (req, res, next) => {
  const product = get('SELECT * FROM products WHERE id = ?', parseInt(req.params.id, 10) || 0);
  if (!product) return next();
  const sold = get('SELECT COALESCE(SUM(oi.qty), 0) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = ? AND o.payment_status = ?', product.id, 'paid').n;
  res.render('admin/product-form', { title: 'Edit product', product, sold, gallery: galleryOf(product.id), stores: allStores(), categories: categories(), errors: [] });
});

router.post('/products/:id/edit', uploadProduct, csrfCheck, (req, res, next) => {
  const product = get('SELECT * FROM products WHERE id = ?', parseInt(req.params.id, 10) || 0);
  if (!product) { discardUploads(req); return next(); }
  const f = adminProductFields(req.body);
  const errors = validateProduct(f);
  if (!get('SELECT 1 FROM stores WHERE id = ?', f.store_id)) errors.push('Choose the store this product belongs to.');
  if (errors.length) {
    discardUploads(req);
    return res.status(400).render('admin/product-form', { title: 'Edit product', product: { ...product, ...f }, gallery: galleryOf(product.id), stores: allStores(), categories: categories(), errors });
  }
  let image = product.image;
  const main = mainFile(req);
  if (main) { removeUpload(product.image); image = '/uploads/' + main.filename; }
  run(`UPDATE products SET store_id = ?, category_id = ?, name = ?, slug = ?, description = ?, price = ?, compare_price = ?, image = ?,
       stock = ?, sizes = ?, colors = ?, active = ?, featured = ? WHERE id = ?`,
    f.store_id, f.category_id, f.name, slugify(f.name), f.description, f.price, f.compare_price, image,
    f.stock, f.sizes, f.colors, f.active, f.featured, product.id);
  saveGallery(product.id, req);
  tellOwner(f.store_id, `The admin updated your product "${f.name}".`);
  if (f.store_id !== product.store_id) tellOwner(product.store_id, `The admin moved "${product.name}" to another store.`);
  flash(req, 'success', 'Product saved.');
  res.redirect('/admin/products' + (req.body.back_store ? `?store=${f.store_id}` : ''));
});

// Delete a product; if it has been ordered, hide it instead so order history stays complete.
function deleteOrHide(product) {
  if (get('SELECT 1 FROM order_items WHERE product_id = ?', product.id)) {
    run('UPDATE products SET active = 0, featured = 0 WHERE id = ?', product.id);
    return 'hidden';
  }
  removeProductFiles(product);
  run('DELETE FROM products WHERE id = ?', product.id);
  return 'deleted';
}

router.post('/products/:id/delete', (req, res) => {
  const product = get('SELECT * FROM products WHERE id = ?', parseInt(req.params.id, 10) || 0);
  if (product) {
    const result = deleteOrHide(product);
    tellOwner(product.store_id, `The admin ${result === 'deleted' ? 'removed' : 'hid'} your product "${product.name}".`);
    flash(req, result === 'deleted' ? 'success' : 'info', result === 'deleted' ? 'Product deleted.' : 'This product has orders, so it was hidden instead of deleted.');
  }
  res.redirect('/admin/products');
});

// Bulk actions on the products list
router.post('/products/bulk', (req, res) => {
  const ids = [].concat(req.body.ids || []).map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 500);
  const action = String(req.body.action || '');
  const back = String(req.body.back || '/admin/products');
  const backUrl = back.startsWith('/admin/products') ? back : '/admin/products';
  if (!ids.length) { flash(req, 'error', 'Tick at least one product first.'); return res.redirect(backUrl); }
  const pct = Math.min(90, Math.max(1, parseInt(req.body.percent, 10) || 0));
  const catId = parseInt(req.body.category_id, 10) || null;
  let done = 0, hidden = 0;
  tx(() => {
    for (const id of ids) {
      const p = get('SELECT * FROM products WHERE id = ?', id);
      if (!p) continue;
      if (action === 'show') run('UPDATE products SET active = 1 WHERE id = ?', id);
      else if (action === 'hide') run('UPDATE products SET active = 0 WHERE id = ?', id);
      else if (action === 'feature') run('UPDATE products SET featured = 1 WHERE id = ?', id);
      else if (action === 'unfeature') run('UPDATE products SET featured = 0 WHERE id = ?', id);
      else if (action === 'category') { if (!catId) continue; run('UPDATE products SET category_id = ? WHERE id = ?', catId, id); }
      else if (action === 'discount') {
        if (!pct) continue;
        const base = p.compare_price && p.compare_price > p.price ? p.compare_price : p.price;
        const price = Math.max(100, Math.round(base * (100 - pct) / 100 / 50) * 50);
        run('UPDATE products SET price = ?, compare_price = ? WHERE id = ?', price, base, id);
      } else if (action === 'end_sale') {
        if (p.compare_price && p.compare_price > p.price) run('UPDATE products SET price = compare_price, compare_price = NULL WHERE id = ?', id);
      } else if (action === 'delete') { if (deleteOrHide(p) === 'hidden') hidden++; }
      else continue;
      done++;
    }
  });
  flash(req, 'success', `${done} product(s) updated.` + (hidden ? ` ${hidden} had orders, so they were hidden instead of deleted.` : ''));
  res.redirect(backUrl);
});

// =====================================================================
// Vendors: full control by the admin
// =====================================================================
router.get('/vendors/new', (req, res) => {
  res.render('admin/vendor-new', { title: 'Add vendor', form: { status: 'approved' }, errors: [], defaultRate: setting('commission_rate') });
});

router.post('/vendors/new', (req, res) => {
  const b = req.body;
  const form = {
    owner_name: String(b.owner_name || '').trim().slice(0, 100), email: String(b.email || '').trim().toLowerCase().slice(0, 120),
    owner_phone: String(b.owner_phone || '').trim().slice(0, 20), name: String(b.name || '').trim().slice(0, 80),
    description: String(b.description || '').trim().slice(0, 1000), phone: String(b.phone || '').trim().slice(0, 20),
    address: String(b.address || '').trim().slice(0, 200), momo_number: String(b.momo_number || '').trim().slice(0, 20),
    commission_rate: String(b.commission_rate || '').trim(), status: ['approved', 'pending'].includes(b.status) ? b.status : 'approved',
  };
  const password = String(b.password || '');
  const errors = [];
  if (form.name.length < 2) errors.push('Enter the store name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errors.push('Enter the owner\'s email.');
  const existing = get('SELECT * FROM users WHERE email = ?', form.email);
  if (existing && get('SELECT 1 FROM stores WHERE user_id = ?', existing.id)) errors.push('That person already has a store.');
  if (!existing && form.owner_name.length < 2) errors.push('Enter the owner\'s name.');
  if (!existing && password.length < 8) errors.push('Set a password of at least 8 characters for the new vendor account.');
  if (errors.length) return res.status(400).render('admin/vendor-new', { title: 'Add vendor', form, errors, defaultRate: setting('commission_rate') });

  const rate = form.commission_rate === '' ? null : Math.min(100, Math.max(0, parseFloat(form.commission_rate) || 0));
  const storeId = tx(() => {
    let userId;
    if (existing) {
      userId = existing.id;
      if (existing.role === 'customer') run(`UPDATE users SET role = 'vendor' WHERE id = ?`, userId);
    } else {
      userId = Number(run(`INSERT INTO users(name, email, phone, password_hash, role) VALUES(?, ?, ?, ?, 'vendor')`,
        form.owner_name, form.email, form.owner_phone, bcrypt.hashSync(password, 10)).lastInsertRowid);
    }
    const r = run(`INSERT INTO stores(user_id, name, slug, description, phone, address, momo_number, status, commission_rate) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, form.name, uniqueStoreSlug(form.name), form.description, form.phone, form.address, form.momo_number, form.status, rate);
    notify(userId, `Your store "${form.name}" has been set up on ${res.locals.siteName}.`, '/vendor');
    return Number(r.lastInsertRowid);
  });
  flash(req, 'success', `Store "${form.name}" created.` + (existing ? ' It was linked to the existing account with that email.' : ' Share the login email and password with the vendor.'));
  res.redirect(`/admin/vendors/${storeId}`);
});

function loadStore(req) {
  return get(`SELECT s.*, u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone, u.role AS owner_role, u.id AS owner_id, u.created_at AS owner_since
              FROM stores s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, parseInt(req.params.id, 10) || 0);
}

router.get('/vendors/:id', (req, res, next) => {
  const store = loadStore(req);
  if (!store) return next();
  const products = all(`SELECT p.*, c.name AS cat_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.store_id = ? ORDER BY p.id DESC`, store.id);
  const orders = all(`SELECT o.code, o.status, o.payment_status, o.created_at, SUM(oi.price * oi.qty) AS amount, SUM(oi.qty) AS qty
                      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.store_id = ?
                      GROUP BY o.id ORDER BY o.id DESC LIMIT 20`, store.id);
  const payouts = all('SELECT * FROM payouts WHERE store_id = ? ORDER BY id DESC LIMIT 10', store.id);
  res.render('admin/vendor', {
    title: store.name, store, products, orders, payouts, balance: storeBalance(store.id),
    defaultRate: setting('commission_rate'), canDelete: store.owner_role !== 'admin' && !get('SELECT 1 FROM order_items WHERE store_id = ?', store.id),
  });
});

router.post('/vendors/:id/edit', upload.single('logo'), csrfCheck, (req, res, next) => {
  const store = loadStore(req);
  if (!store) return next();
  const b = req.body;
  const name = String(b.name || '').trim().slice(0, 80);
  const email = String(b.owner_email || '').trim().toLowerCase();
  const errors = [];
  if (name.length < 2) errors.push('Enter the store name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Enter a valid owner email.');
  else if (get('SELECT 1 FROM users WHERE email = ? AND id != ?', email, store.owner_id)) errors.push('Another account already uses that email.');
  if (errors.length) {
    if (req.file) removeUpload('/uploads/' + req.file.filename);
    flash(req, 'error', errors.join(' '));
    return res.redirect(`/admin/vendors/${store.id}`);
  }
  let logo = store.logo;
  if (b.remove_logo) { removeUpload(logo); logo = null; }
  if (req.file) { removeUpload(store.logo); logo = '/uploads/' + req.file.filename; }
  const raw = String(b.commission_rate || '').trim();
  const rate = raw === '' ? null : Math.min(100, Math.max(0, parseFloat(raw) || 0));
  const status = store.owner_role === 'admin' ? 'approved' : (['approved', 'pending', 'suspended'].includes(b.status) ? b.status : store.status);
  tx(() => {
    run(`UPDATE stores SET name = ?, description = ?, phone = ?, address = ?, momo_number = ?, logo = ?, commission_rate = ?, status = ? WHERE id = ?`,
      name, String(b.description || '').slice(0, 1000), String(b.phone || '').slice(0, 20), String(b.address || '').slice(0, 200),
      String(b.momo_number || '').slice(0, 20), logo, rate, status, store.id);
    run('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?',
      String(b.owner_name || store.owner_name).trim().slice(0, 100) || store.owner_name, email, String(b.owner_phone || '').slice(0, 20), store.owner_id);
  });
  if (status !== store.status && store.owner_role !== 'admin') {
    notify(store.owner_id, status === 'approved' ? `Your store "${name}" is approved.` : status === 'suspended' ? `Your store "${name}" has been suspended. Contact support for details.` : `Your store "${name}" is under review.`, '/vendor');
  }
  flash(req, 'success', 'Vendor saved.');
  res.redirect(`/admin/vendors/${store.id}`);
});

router.post('/vendors/:id/password', (req, res, next) => {
  const store = loadStore(req);
  if (!store) return next();
  const pw = String(req.body.password || '');
  if (store.owner_role === 'admin') flash(req, 'error', 'Change the admin password from your Account page.');
  else if (pw.length < 8) flash(req, 'error', 'The new password must be at least 8 characters.');
  else {
    run('UPDATE users SET password_hash = ? WHERE id = ?', bcrypt.hashSync(pw, 10), store.owner_id);
    run('DELETE FROM sessions WHERE sess LIKE ? OR sess LIKE ?', `%"userId":${store.owner_id},%`, `%"userId":${store.owner_id}}%`); // sign them out everywhere
    flash(req, 'success', 'Password changed. Give the vendor the new password.');
  }
  res.redirect(`/admin/vendors/${store.id}`);
});

router.post('/vendors/:id/delete', (req, res, next) => {
  const store = loadStore(req);
  if (!store) return next();
  if (store.owner_role === 'admin') { flash(req, 'error', 'The marketplace\'s own store cannot be deleted.'); return res.redirect(`/admin/vendors/${store.id}`); }
  if (get('SELECT 1 FROM order_items WHERE store_id = ?', store.id)) {
    flash(req, 'error', 'This store has orders, so it cannot be deleted. Suspend it instead to hide it and all its products.');
    return res.redirect(`/admin/vendors/${store.id}`);
  }
  const images = all(`SELECT image FROM products WHERE store_id = ? UNION ALL
                      SELECT pi.url FROM product_images pi JOIN products p ON p.id = pi.product_id WHERE p.store_id = ?`, store.id, store.id);
  tx(() => {
    run('DELETE FROM stores WHERE id = ?', store.id); // products are removed with it
    run(`UPDATE users SET role = 'customer' WHERE id = ? AND role = 'vendor'`, store.owner_id);
  });
  images.forEach((i) => removeUpload(i.image));
  removeUpload(store.logo);
  notify(store.owner_id, `Your store "${store.name}" was closed by the admin.`, '/');
  flash(req, 'success', `Store "${store.name}" deleted. The owner's account remains as a customer account.`);
  res.redirect('/admin/vendors');
});

// =====================================================================
// Delivery areas and their fees
// =====================================================================
function zoneFields(b) {
  return {
    name: String(b.name || '').trim().slice(0, 80),
    fee: Math.max(0, parseInt(b.fee, 10) || 0),
    eta: String(b.eta || '').trim().slice(0, 40) || null,
    active: b.active ? 1 : 0,
    sort: parseInt(b.sort, 10) || 0,
  };
}

router.get('/delivery', (req, res) => {
  const zones = all(`SELECT z.*, (SELECT COUNT(*) FROM orders o WHERE o.district = z.name) AS order_count FROM delivery_zones z ORDER BY z.sort, z.id`);
  res.render('admin/delivery', { title: 'Delivery areas', zones, freeOver: setting('free_delivery_over') });
});

router.post('/delivery', (req, res) => {
  const z = zoneFields({ ...req.body, active: 1 });
  if (z.name.length < 2) flash(req, 'error', 'Enter the area name.');
  else {
    run('INSERT INTO delivery_zones(name, fee, eta, active, sort) VALUES(?, ?, ?, ?, ?)', z.name, z.fee, z.eta, 1, z.sort);
    flash(req, 'success', `Delivery area "${z.name}" added.`);
  }
  res.redirect('/admin/delivery');
});

router.post('/delivery/:id', (req, res) => {
  const zone = get('SELECT * FROM delivery_zones WHERE id = ?', parseInt(req.params.id, 10) || 0);
  const z = zoneFields(req.body);
  if (zone && z.name.length >= 2) {
    run('UPDATE delivery_zones SET name = ?, fee = ?, eta = ?, active = ?, sort = ? WHERE id = ?', z.name, z.fee, z.eta, z.active, z.sort, zone.id);
    flash(req, 'success', `"${z.name}" saved.`);
  }
  res.redirect('/admin/delivery');
});

router.post('/delivery/:id/delete', (req, res) => {
  const zone = get('SELECT * FROM delivery_zones WHERE id = ?', parseInt(req.params.id, 10) || 0);
  if (zone) {
    run('DELETE FROM delivery_zones WHERE id = ?', zone.id); // past orders keep the area name
    flash(req, 'success', `"${zone.name}" deleted.`);
  }
  res.redirect('/admin/delivery');
});

// =====================================================================
// Reviews: the admin can remove abusive or fake reviews
// =====================================================================
router.get('/reviews', (req, res) => {
  const stars = parseInt(req.query.stars, 10) || 0;
  const reviews = all(`SELECT r.*, u.name AS user_name, u.email AS user_email, p.name AS product_name, p.slug AS product_slug, s.name AS store_name
                       FROM reviews r JOIN users u ON u.id = r.user_id JOIN products p ON p.id = r.product_id JOIN stores s ON s.id = p.store_id
                       ${stars ? 'WHERE r.rating = ?' : ''} ORDER BY r.id DESC LIMIT 200`, ...(stars ? [stars] : []));
  res.render('admin/reviews', { title: 'Reviews', reviews, stars });
});

router.post('/reviews/:id/delete', (req, res) => {
  const r = get('SELECT * FROM reviews WHERE id = ?', parseInt(req.params.id, 10) || 0);
  if (r) {
    run('DELETE FROM reviews WHERE id = ?', r.id);
    refreshRating(r.product_id);
    flash(req, 'success', 'Review removed.');
  }
  res.redirect('/admin/reviews');
});

// =====================================================================
// Remove the demo stores, products, shoppers and their test orders
// =====================================================================
const DEMO_EMAILS = ['vendor1', 'vendor2', 'vendor3', 'vendor4', 'shopper1', 'shopper2', 'shopper3'].map((n) => n + '@dynamicmall.rw');

function demoSummary() {
  const marks = DEMO_EMAILS.map(() => '?').join(',');
  const users = all(`SELECT id FROM users WHERE email IN (${marks})`, ...DEMO_EMAILS).map((u) => u.id);
  if (!users.length) return { users: [], stores: [], products: 0, orders: [] };
  const um = users.map(() => '?').join(',');
  const stores = all(`SELECT id, logo FROM stores WHERE user_id IN (${um})`, ...users);
  const sm = stores.map(() => '?').join(',') || 'NULL';
  const products = stores.length ? get(`SELECT COUNT(*) AS n FROM products WHERE store_id IN (${sm})`, ...stores.map((x) => x.id)).n : 0;
  const orders = stores.length ? all(`SELECT DISTINCT order_id AS id FROM order_items WHERE store_id IN (${sm})`, ...stores.map((x) => x.id)).map((o) => o.id) : [];
  return { users, stores, products, orders };
}

router.get('/demo', (req, res) => {
  res.render('admin/demo', { title: 'Remove demo data', d: demoSummary() });
});

router.post('/demo/remove', (req, res) => {
  const d = demoSummary();
  if (!d.users.length) { flash(req, 'info', 'There is no demo data left.'); return res.redirect('/admin'); }
  const files = d.stores.length
    ? all(`SELECT image AS url FROM products WHERE store_id IN (${d.stores.map(() => '?').join(',')})
           UNION ALL SELECT pi.url FROM product_images pi JOIN products p ON p.id = pi.product_id WHERE p.store_id IN (${d.stores.map(() => '?').join(',')})`,
      ...d.stores.map((x) => x.id), ...d.stores.map((x) => x.id))
    : [];
  tx(() => {
    for (const id of d.orders) run('DELETE FROM orders WHERE id = ?', id); // test orders with demo items
    for (const s of d.stores) {
      run('DELETE FROM payouts WHERE store_id = ?', s.id);
      run('DELETE FROM stores WHERE id = ?', s.id);            // removes their products, photos and reviews
    }
    for (const id of d.users) run('DELETE FROM users WHERE id = ?', id); // removes their reviews, favorites, notifications
  });
  files.forEach((f) => removeUpload(f.url));
  d.stores.forEach((s) => removeUpload(s.logo));
  flash(req, 'success', `Demo data removed: ${d.stores.length} stores, ${d.products} products, ${d.orders.length} test orders.`);
  res.redirect('/admin');
});

module.exports = router;
