const router = require('express').Router();
const { get, all, run, tx, setting } = require('../src/db');
const { flash, requireLogin } = require('../src/middleware');
const { addEvent, setStatus, newOrderCode, notifyVendors, notifyAdmins, emailNewOrder } = require('../src/orders');

const MAX_QTY = 50;

const activeZones = () => all('SELECT * FROM delivery_zones WHERE active = 1 ORDER BY sort, id');

// Turn the session cart into priced lines, dropping anything no longer for sale.
// The delivery fee comes from the chosen delivery zone (cheapest zone until one is chosen).
function cartLines(req, zoneId) {
  const lines = [];
  const keep = [];
  for (const item of req.session.cart || []) {
    const p = get(`SELECT p.*, s.name AS store_name, s.status AS store_status FROM products p JOIN stores s ON s.id = p.store_id WHERE p.id = ?`, item.productId);
    if (!p || !p.active || p.store_status !== 'approved') continue;
    keep.push(item);
    lines.push({ ...item, product: p, lineTotal: p.price * item.qty, overStock: item.qty > p.stock });
  }
  req.session.cart = keep;
  const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  const freeOver = parseInt(setting('free_delivery_over'), 10) || 0;
  const isFree = freeOver > 0 && subtotal >= freeOver;
  const zones = activeZones();
  const zone = zones.find((z) => z.id === zoneId) || null;
  const baseFee = zone ? zone.fee : (zones.length ? Math.min(...zones.map((z) => z.fee)) : parseInt(setting('delivery_fee'), 10) || 0);
  const fee = lines.length === 0 || isFree ? 0 : baseFee;
  return { lines, subtotal, deliveryFee: fee, total: subtotal + fee, freeOver, isFree, zones, zone, feeIsEstimate: !zone && zones.length > 1 };
}

router.get('/cart', (req, res) => {
  res.render('shop/cart', { title: res.locals.t('cart'), ...cartLines(req) });
});

router.post('/cart/add', (req, res) => {
  const p = get('SELECT * FROM products WHERE id = ? AND active = 1', parseInt(req.body.productId, 10) || 0);
  if (!p) return res.redirect('/cart');
  const back = `/product/${p.id}/${p.slug}`;
  const sizes = p.sizes ? p.sizes.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const colors = p.colors ? p.colors.split(',').map((s) => s.trim()).filter(Boolean) : [];
  // Ignore options the product doesn't have
  const size = sizes.length ? String(req.body.size || '') : '';
  const color = colors.length ? String(req.body.color || '') : '';
  if (sizes.length && !sizes.includes(size)) { flash(req, 'error', 'Please choose a size.'); return res.redirect(back); }
  if (colors.length && !colors.includes(color)) { flash(req, 'error', 'Please choose a color.'); return res.redirect(back); }
  const qty = Math.min(MAX_QTY, Math.max(1, parseInt(req.body.qty, 10) || 1));
  const cart = req.session.cart;
  const existing = cart.find((i) => i.productId === p.id && i.size === size && i.color === color);
  const newQty = (existing ? existing.qty : 0) + qty;
  if (newQty > p.stock) { flash(req, 'error', p.stock > 0 ? `Only ${p.stock} left in stock.` : 'Sorry, this item is out of stock.'); return res.redirect(back); }
  if (existing) existing.qty = newQty; else cart.push({ productId: p.id, size, color, qty });
  flash(req, 'success', res.locals.t('added_to_cart'));
  res.redirect(req.body.buyNow ? '/checkout' : back);
});

router.post('/cart/update', (req, res) => {
  const i = parseInt(req.body.index, 10);
  const cart = req.session.cart;
  if (cart[i]) {
    const qty = Math.min(MAX_QTY, parseInt(req.body.qty, 10) || 0);
    if (qty <= 0) cart.splice(i, 1); else cart[i].qty = qty;
  }
  res.redirect('/cart');
});

router.post('/cart/remove', (req, res) => {
  const i = parseInt(req.body.index, 10);
  if (req.session.cart[i]) req.session.cart.splice(i, 1);
  res.redirect('/cart');
});

router.get('/checkout', requireLogin, (req, res) => {
  const last = get('SELECT customer_name, phone, address, district FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1', req.user.id) || {};
  const lastZone = last.district ? get('SELECT id FROM delivery_zones WHERE name = ? AND active = 1', last.district) : null;
  const cart = cartLines(req, lastZone ? lastZone.id : null);
  if (!cart.lines.length) return res.redirect('/cart');
  const form = { name: last.customer_name || req.user.name, phone: last.phone || req.user.phone || '', address: last.address || '', zone_id: lastZone ? lastZone.id : null, notes: '', payment_method: res.locals.onlinePayments ? 'flutterwave' : 'cash' };
  res.render('shop/checkout', { title: res.locals.t('checkout'), ...cart, form, errors: [] });
});

router.post('/checkout', requireLogin, (req, res) => {
  const zoneId = parseInt(req.body.zone_id, 10) || 0;
  const cart = cartLines(req, zoneId);
  if (!cart.lines.length) return res.redirect('/cart');
  const form = {
    name: String(req.body.name || '').trim().slice(0, 100),
    phone: String(req.body.phone || '').replace(/[^\d+]/g, '').slice(0, 20),
    address: String(req.body.address || '').trim().slice(0, 300),
    zone_id: cart.zone ? cart.zone.id : null,
    notes: String(req.body.notes || '').trim().slice(0, 300),
    payment_method: req.body.payment_method === 'cash' || !res.locals.onlinePayments ? 'cash' : 'flutterwave',
  };
  const errors = [];
  if (form.name.length < 2) errors.push('Please enter your name.');
  if (form.phone.replace(/\D/g, '').length < 9) errors.push('Please enter a valid phone number.');
  if (form.address.length < 4) errors.push('Please enter your delivery address.');
  if (cart.zones.length && !cart.zone) errors.push('Please choose your delivery area.');
  if (errors.length) return res.status(400).render('shop/checkout', { title: res.locals.t('checkout'), ...cart, form, errors });

  const defaultRate = parseFloat(setting('commission_rate')) || 0;
  let order;
  try {
    order = tx(() => {
      // Re-check stock inside the transaction and reserve it
      for (const l of cart.lines) {
        const fresh = get('SELECT stock FROM products WHERE id = ?', l.product.id);
        if (!fresh || fresh.stock < l.qty) {
          const e = new Error(`"${l.product.name}" has only ${fresh ? fresh.stock : 0} left. Please update your cart.`);
          e.userFacing = true;
          throw e;
        }
      }
      const code = newOrderCode();
      const r = run(`INSERT INTO orders(code, user_id, customer_name, phone, email, address, district, notes, subtotal, delivery_fee, total, payment_method)
                     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        code, req.user.id, form.name, form.phone, req.user.email, form.address, cart.zone ? cart.zone.name : null, form.notes,
        cart.subtotal, cart.deliveryFee, cart.total, form.payment_method);
      const orderId = Number(r.lastInsertRowid);
      for (const l of cart.lines) {
        const store = get('SELECT commission_rate FROM stores WHERE id = ?', l.product.store_id);
        const rate = store.commission_rate != null ? store.commission_rate : defaultRate;
        run(`INSERT INTO order_items(order_id, product_id, store_id, name, image, size, color, price, qty, commission_rate)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          orderId, l.product.id, l.product.store_id, l.product.name, l.product.image, l.size || null, l.color || null, l.product.price, l.qty, rate);
        run('UPDATE products SET stock = stock - ? WHERE id = ?', l.qty, l.product.id);
      }
      addEvent(orderId, 'pending', form.payment_method === 'cash' ? 'Order placed — pay cash on delivery' : 'Order placed — waiting for payment');
      return get('SELECT * FROM orders WHERE id = ?', orderId);
    });
  } catch (e) {
    if (!e.userFacing) throw e;
    return res.status(409).render('shop/checkout', { title: res.locals.t('checkout'), ...cartLines(req, zoneId), form, errors: [e.message] });
  }

  req.session.cart = [];
  if (order.payment_method === 'cash') {
    setStatus(order.id, 'confirmed', 'Cash on delivery');
    notifyVendors(order, `New order ${order.code} (cash on delivery). Please prepare the items.`);
    notifyAdmins(`New cash order ${order.code} (${order.total} RWF).`, `/admin/orders/${order.code}`);
    emailNewOrder(order.id);
    flash(req, 'success', 'Order placed! We will call you to arrange delivery.');
    return res.redirect(`/orders/${order.code}`);
  }
  res.redirect(`/pay/${order.code}`);
});

router.get('/orders', requireLogin, (req, res) => {
  const orders = all(`SELECT o.*, (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS item_count
                      FROM orders o WHERE o.user_id = ? ORDER BY o.id DESC`, req.user.id);
  res.render('shop/orders', { title: res.locals.t('my_orders'), orders });
});

router.get('/orders/:code', requireLogin, (req, res, next) => {
  const order = get('SELECT * FROM orders WHERE code = ?', req.params.code);
  if (!order || (order.user_id !== req.user.id && req.user.role !== 'admin')) return next();
  const items = all('SELECT oi.*, s.name AS store_name FROM order_items oi JOIN stores s ON s.id = oi.store_id WHERE oi.order_id = ?', order.id);
  const events = all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id', order.id);
  res.render('shop/order', { title: `${res.locals.t('order')} ${order.code}`, order, items, events });
});

router.post('/orders/:code/cancel', requireLogin, (req, res, next) => {
  const order = get('SELECT * FROM orders WHERE code = ? AND user_id = ?', req.params.code, req.user.id);
  if (!order) return next();
  // Customers can cancel before the order is being prepared and before it is paid online.
  if (!['pending', 'confirmed'].includes(order.status) || order.payment_status === 'paid') {
    flash(req, 'error', 'This order can no longer be cancelled here. Please contact support.');
  } else {
    setStatus(order.id, 'cancelled', 'Cancelled by customer');
    flash(req, 'success', 'Order cancelled.');
  }
  res.redirect(`/orders/${order.code}`);
});

module.exports = router;
module.exports.cartLines = cartLines;
