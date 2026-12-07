// Order lifecycle: payment confirmation, cancellation, status changes and notifications.
const { get, all, run, tx, notify } = require('./db');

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

// Safe to call more than once (redirect + webhook both confirm the same payment).
function markPaid(orderId, transactionId) {
  return tx(() => {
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
  return tx(() => {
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
}

function newOrderCode() {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  let code;
  do { code = `DM${ymd}${Math.random().toString(36).slice(2, 7).toUpperCase()}`; }
  while (get('SELECT 1 FROM orders WHERE code = ?', code));
  return code;
}

module.exports = { STATUSES, addEvent, markPaid, markFailed, setStatus, restoreStock, newOrderCode, notifyVendors, notifyAdmins };
