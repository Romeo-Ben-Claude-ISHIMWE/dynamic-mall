const router = require('express').Router();
const { get, all, run, storeBalance, slugify, uniqueStoreSlug, setting } = require('../src/db');
const { flash, requireLogin, requireVendor, csrfCheck } = require('../src/middleware');
const { notifyAdmins } = require('../src/orders');
const mail = require('../src/mailer');
const { upload, uploadProduct, mainFile, discardUploads, galleryOf, saveGallery, removeProductFiles, removeUpload, productForm, validateProduct } = require('../src/catalog');

// ---------- Become a vendor ----------
router.get('/sell', (req, res) => {
  if (req.store) return res.redirect('/vendor');
  res.render('vendor/sell', { title: res.locals.t('sell_on'), form: {}, errors: [] });
});

router.post('/sell', requireLogin, (req, res) => {
  if (req.store) return res.redirect('/vendor');
  const form = {
    name: String(req.body.name || '').trim().slice(0, 80),
    description: String(req.body.description || '').trim().slice(0, 1000),
    phone: String(req.body.phone || '').trim().slice(0, 20),
    address: String(req.body.address || '').trim().slice(0, 200),
    momo_number: String(req.body.momo_number || '').trim().slice(0, 20),
  };
  const errors = [];
  if (form.name.length < 2) errors.push('Please enter a store name.');
  if (form.phone.replace(/\D/g, '').length < 9) errors.push('Please enter a valid phone number.');
  if (!req.body.agree) errors.push('Please accept the seller terms.');
  if (errors.length) return res.status(400).render('vendor/sell', { title: res.locals.t('sell_on'), form, errors });

  const autoApprove = process.env.AUTO_APPROVE_VENDORS === 'true';
  run(`INSERT INTO stores(user_id, name, slug, description, phone, address, momo_number, status) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    req.user.id, form.name, uniqueStoreSlug(form.name), form.description, form.phone, form.address, form.momo_number, autoApprove ? 'approved' : 'pending');
  if (req.user.role === 'customer') run(`UPDATE users SET role = 'vendor' WHERE id = ?`, req.user.id);
  notifyAdmins(`New store application: ${form.name}`, '/admin/vendors');
  const adminEmail = process.env.ADMIN_EMAIL;
  if (adminEmail && !autoApprove) mail.send(adminEmail, `New store application: ${form.name}`, mail.layout('New store waiting for approval', `<p><strong>${mail.esc(form.name)}</strong> applied to sell on your marketplace.</p>`, { label: 'Review vendors', url: `${mail.appUrl()}/admin/vendors` }));
  flash(req, 'success', autoApprove ? 'Your store is open! Add your first product.' : 'Application received. We will review your store shortly.');
  res.redirect('/vendor');
});

// ---------- Dashboard ----------
router.get('/vendor', requireVendor, (req, res) => {
  const s = req.store;
  const stats = {
    products: get('SELECT COUNT(*) AS n FROM products WHERE store_id = ?', s.id).n,
    lowStock: get('SELECT COUNT(*) AS n FROM products WHERE store_id = ? AND active = 1 AND stock <= 3', s.id).n,
    orders: get(`SELECT COUNT(DISTINCT oi.order_id) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
                 WHERE oi.store_id = ? AND o.status != 'cancelled' AND (o.payment_status = 'paid' OR o.payment_method = 'cash')`, s.id).n,
    toPrepare: get(`SELECT COUNT(*) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE oi.store_id = ? AND oi.vendor_status != 'ready' AND o.status IN ('confirmed','processing')`, s.id).n,
  };
  const balance = storeBalance(s.id);
  const recent = all(`SELECT oi.*, o.code, o.status, o.payment_status, o.payment_method, o.created_at FROM order_items oi JOIN orders o ON o.id = oi.order_id
                      WHERE oi.store_id = ? AND (o.payment_status = 'paid' OR o.payment_method = 'cash') ORDER BY oi.id DESC LIMIT 8`, s.id);
  const payouts = all('SELECT * FROM payouts WHERE store_id = ? ORDER BY id DESC LIMIT 5', s.id);
  const rate = s.commission_rate != null ? s.commission_rate : parseFloat(setting('commission_rate'));
  res.render('vendor/dashboard', { title: res.locals.t('vendor_dashboard'), stats, balance, recent, payouts, rate });
});

// ---------- Products ----------
router.get('/vendor/products', requireVendor, (req, res) => {
  const products = all(`SELECT p.*, c.name AS cat_name FROM products p LEFT JOIN categories c ON c.id = p.category_id
                        WHERE p.store_id = ? ORDER BY p.id DESC`, req.store.id);
  res.render('vendor/products', { title: res.locals.t('products'), products });
});

router.get('/vendor/products/new', requireVendor, (req, res) => {
  res.render('vendor/product-form', { title: 'New product', product: { active: 1 }, categories: all('SELECT * FROM categories ORDER BY sort, name'), errors: [] });
});

router.post('/vendor/products/new', requireVendor, uploadProduct, csrfCheck, (req, res) => {
  const f = productForm(req.body);
  const errors = validateProduct(f);
  const main = mainFile(req);
  if (!main) errors.push('Please upload a main product photo (JPG, PNG or WebP, max 3 MB).');
  if (errors.length) {
    discardUploads(req);
    return res.status(400).render('vendor/product-form', { title: 'New product', product: f, gallery: [], categories: all('SELECT * FROM categories ORDER BY sort, name'), errors });
  }
  const r = run(`INSERT INTO products(store_id, category_id, name, slug, description, price, compare_price, image, stock, sizes, colors, active)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    req.store.id, f.category_id, f.name, slugify(f.name), f.description, f.price, f.compare_price, '/uploads/' + main.filename, f.stock, f.sizes, f.colors, f.active);
  saveGallery(Number(r.lastInsertRowid), req);
  flash(req, 'success', 'Product added.');
  res.redirect('/vendor/products');
});

router.get('/vendor/products/:id/edit', requireVendor, (req, res, next) => {
  const product = get('SELECT * FROM products WHERE id = ? AND store_id = ?', parseInt(req.params.id, 10) || 0, req.store.id);
  if (!product) return next();
  res.render('vendor/product-form', { title: 'Edit product', product, gallery: galleryOf(product.id), categories: all('SELECT * FROM categories ORDER BY sort, name'), errors: [] });
});

router.post('/vendor/products/:id/edit', requireVendor, uploadProduct, csrfCheck, (req, res, next) => {
  const product = get('SELECT * FROM products WHERE id = ? AND store_id = ?', parseInt(req.params.id, 10) || 0, req.store.id);
  if (!product) { discardUploads(req); return next(); }
  const f = productForm(req.body);
  const errors = validateProduct(f);
  if (errors.length) {
    discardUploads(req);
    return res.status(400).render('vendor/product-form', { title: 'Edit product', product: { ...product, ...f }, gallery: galleryOf(product.id), categories: all('SELECT * FROM categories ORDER BY sort, name'), errors });
  }
  let image = product.image;
  const main = mainFile(req);
  if (main) { removeUpload(product.image); image = '/uploads/' + main.filename; }
  run(`UPDATE products SET category_id = ?, name = ?, slug = ?, description = ?, price = ?, compare_price = ?, image = ?, stock = ?, sizes = ?, colors = ?, active = ? WHERE id = ?`,
    f.category_id, f.name, slugify(f.name), f.description, f.price, f.compare_price, image, f.stock, f.sizes, f.colors, f.active, product.id);
  saveGallery(product.id, req);
  flash(req, 'success', 'Product saved.');
  res.redirect('/vendor/products');
});

router.post('/vendor/products/:id/delete', requireVendor, (req, res) => {
  const product = get('SELECT * FROM products WHERE id = ? AND store_id = ?', parseInt(req.params.id, 10) || 0, req.store.id);
  if (product) {
    const sold = get('SELECT 1 FROM order_items WHERE product_id = ?', product.id);
    if (sold) {
      run('UPDATE products SET active = 0 WHERE id = ?', product.id); // keep order history intact
      flash(req, 'info', 'This product has orders, so it was hidden instead of deleted.');
    } else {
      removeProductFiles(product);
      run('DELETE FROM products WHERE id = ?', product.id);
      flash(req, 'success', 'Product deleted.');
    }
  }
  res.redirect('/vendor/products');
});

// ---------- Orders ----------
router.get('/vendor/orders', requireVendor, (req, res) => {
  const rows = all(`SELECT oi.*, o.code, o.status, o.payment_status, o.payment_method, o.customer_name, o.phone, o.address, o.district, o.notes, o.created_at
                    FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE oi.store_id = ? AND (o.payment_status = 'paid' OR o.payment_method = 'cash')
                    ORDER BY o.id DESC LIMIT 300`, req.store.id);
  const orders = [];
  const byCode = {};
  for (const r of rows) {
    if (!byCode[r.code]) { byCode[r.code] = { ...r, items: [], total: 0 }; orders.push(byCode[r.code]); }
    byCode[r.code].items.push(r);
    byCode[r.code].total += r.price * r.qty;
  }
  res.render('vendor/orders', { title: res.locals.t('orders'), orders });
});

router.post('/vendor/items/:id/status', requireVendor, (req, res) => {
  const status = ['new', 'preparing', 'ready'].includes(req.body.status) ? req.body.status : null;
  const item = get('SELECT oi.*, o.status AS order_status, o.code FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.id = ? AND oi.store_id = ?',
    parseInt(req.params.id, 10) || 0, req.store.id);
  if (item && status && item.order_status !== 'cancelled') {
    run('UPDATE order_items SET vendor_status = ? WHERE id = ?', status, item.id);
    if (status === 'ready') notifyAdmins(`${req.store.name}: items for order ${item.code} are ready for pickup.`, `/admin/orders/${item.code}`);
  }
  res.redirect('/vendor/orders');
});

// ---------- Store settings ----------
router.get('/vendor/settings', requireVendor, (req, res) => {
  res.render('vendor/settings', { title: 'Store settings', store: req.store, errors: [] });
});

router.post('/vendor/settings', requireVendor, upload.single('logo'), csrfCheck, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  if (name.length < 2) {
    if (req.file) removeUpload('/uploads/' + req.file.filename);
    return res.status(400).render('vendor/settings', { title: 'Store settings', store: req.store, errors: ['Please enter a store name.'] });
  }
  let logo = req.store.logo;
  if (req.file) { removeUpload(logo); logo = '/uploads/' + req.file.filename; }
  run('UPDATE stores SET name = ?, description = ?, phone = ?, address = ?, momo_number = ?, logo = ? WHERE id = ?',
    name, String(req.body.description || '').slice(0, 1000), String(req.body.phone || '').slice(0, 20),
    String(req.body.address || '').slice(0, 200), String(req.body.momo_number || '').slice(0, 20), logo, req.store.id);
  flash(req, 'success', 'Store updated.');
  res.redirect('/vendor/settings');
});

module.exports = router;
