// Order lifecycle: payment confirmation, cancellation, status changes and notifications.
const { get, all, run, tx, notify } = require('./db');
const mail = require('./mailer');

const STATUSES = ['pending', 'confirmed', 'processing', 'out_for_delivery', 'delivered', 'cancelled'];

function addEvent(orderId, status, note) {
  run('INSERT INTO order_events(order_id, status, note) VALUES(?, ?, ?)', orderId, status, note || null);
}

function notifyVendors(order, message) {
  const owners = all(`SELECT DISTINCT s.user_id FROM order_items oi JOIN stores s ON s.id = oi.store_id WHERE oi.order_id = ?`, order.id);
  for (const o of owners) notify(o.user_id, message, '/vendor/orders');
}

function notifyAdmins(message, link) {
  for (const a of all("SELECT id FROM users WHERE role = 'admin'")) notify(a.id, message, link);
}

// ---------- Emails ----------
const STATUS_TEXT = {
  processing: ['Your order is being prepared', 'The sellers are preparing your items.'],
  out_for_delivery: ['Your order is on the way', 'A rider is bringing your order now. Please keep your phone nearby.'],
  delivered: ['Your order was delivered', 'Thank you for shopping with us! You can now rate the products you received.'],
  cancelled: ['Your order was cancelled', 'Your order has been cancelled. If you paid online, any refund goes back to the same account.'],
};

// Customer confirmation + one email per vendor listing only their items and where to deliver
function emailNewOrder(orderId) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order) return;
  const items = all('SELECT oi.*, s.user_id AS owner_id, s.name AS store_name FROM order_items oi JOIN stores s ON s.id = oi.store_id WHERE oi.order_id = ?', order.id);
  const url = `${mail.appUrl()}/orders/${order.code}`;
  const paid = order.payment_status === 'paid';
  mail.sendToUser(order.user_id, `Order ${order.code} confirmed`, paid ? 'Thank you! Your payment was received' : 'Thank you! Your order is confirmed',
    `<p>Order <strong>#${mail.esc(order.code)}</strong> ${paid ? 'is paid and' : 'will be paid in cash on delivery and'} is being prepared.</p>` +
    mail.itemsTable(items, [['Delivery' + (order.district ? ' (' + order.district + ')' : ''), order.delivery_fee ? mail.rwf(order.delivery_fee) : 'Free'], ['Total', mail.rwf(order.total), true]]) +
    `<p style="color:#6b7385;font-size:13px">Delivering to: ${mail.esc(order.address)}${order.district ? ', ' + mail.esc(order.district) : ''}</p>`,
    { label: 'Track your order', url });
  const byOwner = {};
  for (const it of items) (byOwner[it.owner_id] ||= []).push(it);
  for (const [ownerId, its] of Object.entries(byOwner)) {
    const amount = its.reduce((sum, i) => sum + i.price * i.qty, 0);
    mail.sendToUser(Number(ownerId), `New order ${order.code}: please prepare`, 'You have a new order',
      `<p>Order <strong>#${mail.esc(order.code)}</strong> (${paid ? 'paid online' : 'cash on delivery'}) includes these items from your store:</p>` +
      mail.itemsTable(its, [['Your items', mail.rwf(amount), true]]) +
      `<p>Deliver to: <strong>${mail.esc(order.customer_name)}</strong>, ${mail.esc(order.address)}${order.district ? ', ' + mail.esc(order.district) : ''}</p>`,
      { label: 'Open your orders', url: `${mail.appUrl()}/vendor/orders` });
  }
}

function emailStatus(order, status, note) {
  const text = STATUS_TEXT[status];
  if (!text) return;
  mail.sendToUser(order.user_id, `Order ${order.code}: ${text[0].toLowerCase()}`, text[0],
    `<p>${text[1]}</p>${note ? `<p><strong>Note:</strong> ${mail.esc(note)}</p>` : ''}<p style="color:#6b7385;font-size:13px">Order #${mail.esc(order.code)} · ${mail.rwf(order.total)}</p>`,
    { label: status === 'delivered' ? 'Rate your items' : 'Track your order', url: `${mail.appUrl()}/orders/${order.code}` });
}

// Safe to call more than once (redirect + webhook both confirm the same payment).
function markPaid(orderId, transactionId) {
  const changed = tx(() => {
    const order = get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!order || order.payment_status === 'paid') return false;
    run(`UPDATE orders SET payment_status = 'paid', flw_transaction_id = COALESCE(?, flw_transaction_id),
         status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END, updated_at = datetime('now') WHERE id = ?`,
      transactionId ? String(transactionId) : null, order.id);
    addEvent(order.id, 'confirmed', 'Payment received');
    for (const it of all('SELECT product_id, qty FROM order_items WHERE order_id = ?', order.id)) {
      if (it.product_id) run('UPDATE products SET sales_count = sales_count + ? WHERE id = ?', it.qty, it.product_id);
    }
    notify(order.user_id, `Payment received for order ${order.code}. We are preparing it.`, `/orders/${order.code}`);
    notifyVendors(order, `New paid order ${order.code}. Please prepare the items.`);
    notifyAdmins(`Order ${order.code} paid (${order.total} RWF).`, `/admin/orders/${order.code}`);
    return true;
  });
  if (changed) emailNewOrder(orderId);
  return changed;
}

function markFailed(orderId) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || order.payment_status === 'paid') return;
  run(`UPDATE orders SET payment_status = 'failed', updated_at = datetime('now') WHERE id = ?`, order.id);
  addEvent(order.id, 'pending', 'Payment failed or was cancelled. You can try again.');
}

function restoreStock(order) {
  if (order.stock_restored) return;
  for (const it of all('SELECT product_id, qty FROM order_items WHERE order_id = ?', order.id)) {
    if (it.product_id) run('UPDATE products SET stock = stock + ? WHERE id = ?', it.qty, it.product_id);
  }
  run('UPDATE orders SET stock_restored = 1 WHERE id = ?', order.id);
}

function setStatus(orderId, status, note) {
  if (!STATUSES.includes(status)) throw new Error('Bad status');
  const before = get('SELECT status FROM orders WHERE id = ?', orderId);
  const updated = tx(() => {
    const order = get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!order || order.status === status) return order;
    if (order.status === 'cancelled') throw new Error('This order is cancelled and cannot change.');
    run(`UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?`, status, order.id);
    if (status === 'cancelled') restoreStock(order);
    // Cash orders count as paid once delivered
    if (status === 'delivered' && order.payment_method === 'cash' && order.payment_status !== 'paid') {
      run(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, order.id);
      for (const it of all('SELECT product_id, qty FROM order_items WHERE order_id = ?', order.id)) {
        if (it.product_id) run('UPDATE products SET sales_count = sales_count + ? WHERE id = ?', it.qty, it.product_id);
      }
    }
    addEvent(order.id, status, note);
    const label = status.replace(/_/g, ' ');
    notify(order.user_id, `Order ${order.code}: ${label}${note ? ' (' + note + ')' : ''}`, `/orders/${order.code}`);
    if (status === 'cancelled') notifyVendors(order, `Order ${order.code} was cancelled.`);
    return get('SELECT * FROM orders WHERE id = ?', order.id);
  });
  if (updated && before && before.status !== status) emailStatus(updated, status, note);
  return updated;
}

function newOrderCode() {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  let code;
  do { code = `DM${ymd}${Math.random().toString(36).slice(2, 7).toUpperCase()}`; }
  while (get('SELECT 1 FROM orders WHERE code = ?', code));
  return code;
}

module.exports = { STATUSES, addEvent, emailNewOrder, markPaid, markFailed, setStatus, restoreStock, newOrderCode, notifyVendors, notifyAdmins };
