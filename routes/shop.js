const router = require('express').Router();
const { get, all, run, refreshRating, notify } = require('../src/db');
const { galleryOf } = require('../src/catalog');
const { requireLogin, flash } = require('../src/middleware');

const PAGE_SIZE = 24;

// Only products from approved stores are visible to shoppers.
const BASE = `
  FROM products p
  JOIN stores s ON s.id = p.store_id AND s.status = 'approved'
  LEFT JOIN categories c ON c.id = p.category_id
  WHERE p.active = 1`;
const COLS = `p.*, s.name AS store_name, s.slug AS store_slug, c.slug AS cat_slug`;

const SORTS = {
  best: 'p.sales_count * 3 + p.views DESC, p.id DESC',
  popular: 'p.sales_count DESC, p.views DESC',
  price_asc: 'p.price ASC',
  price_desc: 'p.price DESC',
  new: 'p.id DESC',
  rating: 'p.rating_avg DESC, p.rating_count DESC, p.sales_count DESC',
};

function listProducts(req, { where = '', params = [], defaultSort = 'best', limit } = {}) {
  const q = req.query;
  let sql = where;
  const p = [...params];
  if (q.sale === '1') sql += ' AND p.compare_price > p.price';
  const min = parseInt(q.min, 10), max = parseInt(q.max, 10);
  if (min > 0) { sql += ' AND p.price >= ?'; p.push(min); }
  if (max > 0) { sql += ' AND p.price <= ?'; p.push(max); }
  const sort = SORTS[q.sort] ? q.sort : defaultSort;
  const total = get(`SELECT COUNT(*) AS n ${BASE} ${sql}`, ...p).n;
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const size = limit || PAGE_SIZE;
  const products = all(`SELECT ${COLS} ${BASE} ${sql} ORDER BY ${SORTS[sort]} LIMIT ? OFFSET ?`, ...p, size, (page - 1) * size);
  return { products, total, page, pages: Math.max(1, Math.ceil(total / size)), sort };
}

function favIds(req) {
  if (!req.user) return new Set();
  return new Set(all('SELECT product_id FROM favorites WHERE user_id = ?', req.user.id).map((r) => r.product_id));
}

router.get('/', (req, res) => {
  const categories = all('SELECT * FROM categories ORDER BY sort, name');
  const featured = all(`SELECT ${COLS} ${BASE} AND p.featured = 1 ORDER BY p.id DESC LIMIT 8`);
  const offers = all(`SELECT ${COLS} ${BASE} AND p.compare_price > p.price ORDER BY (p.compare_price - p.price) * 1.0 / p.compare_price DESC LIMIT 8`);
  const newest = all(`SELECT ${COLS} ${BASE} ORDER BY p.id DESC LIMIT 8`);
  const trending = all(`SELECT ${COLS} ${BASE} ORDER BY p.sales_count DESC, p.views DESC LIMIT 8`);
  const stores = all(`SELECT s.*, (SELECT COUNT(*) FROM products WHERE store_id = s.id AND active = 1) AS product_count
                      FROM stores s WHERE s.status = 'approved' ORDER BY product_count DESC LIMIT 8`);
  res.render('shop/home', { title: res.locals.siteName, categories, featured, offers, newest, trending, stores, favs: favIds(req) });
});

router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  let where = '', params = [];
  if (q) {
    const words = q.split(/\s+/).filter(Boolean).slice(0, 6);
    for (const w of words) {
      where += ` AND (p.name LIKE ? OR p.description LIKE ? OR s.name LIKE ? OR c.name LIKE ? OR c.name_rw LIKE ? OR c.name_fr LIKE ?)`;
      const like = `%${w}%`;
      params.push(like, like, like, like, like, like);
    }
  }
  if (req.query.category) { where += ' AND c.slug = ?'; params.push(String(req.query.category)); }
  const result = listProducts(req, { where, params });
  const matchingStores = q ? all(`SELECT * FROM stores WHERE status = 'approved' AND name LIKE ? LIMIT 6`, `%${q}%`) : [];
  res.render('shop/list', {
    title: q ? `${res.locals.t('results_for')} "${q}"` : res.locals.t('search'),
    heading: q ? `${res.locals.t('results_for')} "${q}"` : res.locals.t('search'),
    ...result, favs: favIds(req), stores: matchingStores, showSearchSorts: true,
  });
});

router.get('/categories', (req, res) => {
  const categories = all(`SELECT c.*, (SELECT COUNT(*) FROM products p JOIN stores s ON s.id = p.store_id AND s.status = 'approved'
                          WHERE p.category_id = c.id AND p.active = 1) AS product_count FROM categories c ORDER BY c.sort, c.name`);
  res.render('shop/categories', { title: res.locals.t('categories'), categories });
});

router.get('/category/:slug', (req, res, next) => {
  const cat = get('SELECT * FROM categories WHERE slug = ?', req.params.slug);
  if (!cat) return next();
  const result = listProducts(req, { where: ' AND p.category_id = ?', params: [cat.id] });
  res.render('shop/list', { title: res.locals.catName(cat), heading: res.locals.catName(cat), ...result, favs: favIds(req), stores: [] });
});

router.get('/offers', (req, res) => {
  const result = listProducts(req, { where: ' AND p.compare_price > p.price' });
  res.render('shop/list', { title: res.locals.t('offers'), heading: res.locals.t('offers'), ...result, favs: favIds(req), stores: [] });
});
router.get('/new', (req, res) => {
  const result = listProducts(req, { defaultSort: 'new' });
  res.render('shop/list', { title: res.locals.t('new_arrivals'), heading: res.locals.t('new_arrivals'), ...result, favs: favIds(req), stores: [] });
});
router.get('/trending', (req, res) => {
  const result = listProducts(req, { defaultSort: 'popular' });
  res.render('shop/list', { title: res.locals.t('trending'), heading: res.locals.t('trending'), ...result, favs: favIds(req), stores: [] });
});

router.get('/stores', (req, res) => {
  const stores = all(`SELECT s.*, (SELECT COUNT(*) FROM products WHERE store_id = s.id AND active = 1) AS product_count
                      FROM stores s WHERE s.status = 'approved' ORDER BY s.name`);
  res.render('shop/stores', { title: res.locals.t('stores'), stores });
});

router.get('/store/:slug', (req, res, next) => {
  const store = get(`SELECT * FROM stores WHERE slug = ? AND status = 'approved'`, req.params.slug);
  if (!store) return next();
  const result = listProducts(req, { where: ' AND p.store_id = ?', params: [store.id] });
  res.render('shop/store', { title: store.name, store, ...result, favs: favIds(req) });
});

router.get('/product/:id{/:slug}', (req, res, next) => {
  const product = get(`SELECT ${COLS}, c.name AS cat_name, c.name_rw, c.name_fr ${BASE} AND p.id = ?`, parseInt(req.params.id, 10) || 0);
  if (!product) return next();
  run('UPDATE products SET views = views + 1 WHERE id = ?', product.id);
  const store = get('SELECT * FROM stores WHERE id = ?', product.store_id);
  const related = all(`SELECT ${COLS} ${BASE} AND p.id != ? AND (p.category_id = ? OR p.store_id = ?) ORDER BY p.sales_count DESC LIMIT 8`,
    product.id, product.category_id, product.store_id);
  const cat = product.cat_slug ? { name: product.cat_name, name_rw: product.name_rw, name_fr: product.name_fr, slug: product.cat_slug } : null;
  const reviews = all(`SELECT r.*, u.name AS user_name FROM reviews r JOIN users u ON u.id = r.user_id
                       WHERE r.product_id = ? ORDER BY r.id DESC LIMIT 30`, product.id);
  const myReview = req.user ? get('SELECT * FROM reviews WHERE product_id = ? AND user_id = ?', product.id, req.user.id) : null;
  res.render('shop/product', {
    title: product.name, product, store, related, cat, favs: favIds(req),
    gallery: galleryOf(product.id), reviews, myReview, canReview: req.user ? hasReceived(req.user.id, product.id) : false,
    stars: starCounts(product.id),
    sizes: product.sizes ? product.sizes.split(',').map((s) => s.trim()).filter(Boolean) : [],
    colors: product.colors ? product.colors.split(',').map((s) => s.trim()).filter(Boolean) : [],
  });
});

// ---------- Reviews: only customers who received the product can review it ----------
function hasReceived(userId, productId) {
  return Boolean(get(`SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
                      WHERE o.user_id = ? AND oi.product_id = ? AND o.status = 'delivered'`, userId, productId));
}
function starCounts(productId) {
  const c = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const r of all('SELECT rating, COUNT(*) AS n FROM reviews WHERE product_id = ? GROUP BY rating', productId)) c[r.rating] = r.n;
  return c;
}

router.post('/product/:id/review', requireLogin, (req, res, next) => {
  const product = get('SELECT p.*, s.user_id AS owner_id FROM products p JOIN stores s ON s.id = p.store_id WHERE p.id = ?', parseInt(req.params.id, 10) || 0);
  if (!product) return next();
  const back = `/product/${product.id}/${product.slug}#reviews`;
  if (!hasReceived(req.user.id, product.id)) {
    flash(req, 'error', res.locals.t('review_only_buyers'));
    return res.redirect(back);
  }
  const rating = parseInt(req.body.rating, 10);
  const comment = String(req.body.comment || '').trim().slice(0, 1000);
  if (!(rating >= 1 && rating <= 5)) {
    flash(req, 'error', res.locals.t('review_pick_stars'));
    return res.redirect(back);
  }
  const existed = get('SELECT 1 FROM reviews WHERE product_id = ? AND user_id = ?', product.id, req.user.id);
  run(`INSERT INTO reviews(product_id, user_id, rating, comment) VALUES(?, ?, ?, ?)
       ON CONFLICT(product_id, user_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment, created_at = datetime('now')`,
    product.id, req.user.id, rating, comment || null);
  refreshRating(product.id);
  if (!existed) notify(product.owner_id, `New ${rating}★ review on "${product.name}".`, `/product/${product.id}/${product.slug}#reviews`);
  flash(req, 'success', res.locals.t('review_thanks'));
  res.redirect(back);
});

// Favorites
router.post('/favorites/:id', requireLogin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (get('SELECT 1 FROM favorites WHERE user_id = ? AND product_id = ?', req.user.id, id)) {
    run('DELETE FROM favorites WHERE user_id = ? AND product_id = ?', req.user.id, id);
  } else if (get('SELECT 1 FROM products WHERE id = ?', id)) {
    run('INSERT INTO favorites(user_id, product_id) VALUES(?, ?)', req.user.id, id);
  }
  const back = req.get('referer');
  res.redirect(back && back.startsWith(`${req.protocol}://${req.get('host')}`) ? back : '/favorites');
});

router.get('/favorites', requireLogin, (req, res) => {
  const products = all(`SELECT ${COLS} ${BASE} AND p.id IN (SELECT product_id FROM favorites WHERE user_id = ?) ORDER BY p.id DESC`, req.user.id);
  res.render('shop/favorites', { title: res.locals.t('favorites'), products, favs: favIds(req) });
});

router.get('/notifications', requireLogin, (req, res) => {
  const items = all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', req.user.id);
  run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', req.user.id);
  res.locals.unread = 0;
  res.render('shop/notifications', { title: res.locals.t('notifications'), items });
});

// Simple information pages
const PAGES = {
  support: 'Help & support', contact: 'Contact us', faq: 'FAQ', returns: 'Return policy', terms: 'Terms of use', privacy: 'Privacy policy',
};
for (const page of Object.keys(PAGES)) {
  router.get('/' + page, (req, res) => res.render('shop/page', { title: PAGES[page], page }));
}

module.exports = router;
