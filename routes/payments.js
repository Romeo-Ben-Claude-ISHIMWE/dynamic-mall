const router = require('express').Router();
const crypto = require('crypto');
const { get, run } = require('../src/db');
const { flash, requireLogin } = require('../src/middleware');
const flw = require('../src/flutterwave');
const { markPaid, markFailed } = require('../src/orders');

const baseUrl = (req) => (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const demoAllowed = () => !flw.isConfigured() && process.env.NODE_ENV !== 'production';

function payableOrder(req) {
  const order = get('SELECT * FROM orders WHERE code = ? AND user_id = ?', req.params.code, req.user.id);
  if (!order || order.payment_method !== 'flutterwave' || order.payment_status === 'paid' || order.status === 'cancelled') return null;
  return order;
}

// Start (or retry) an online payment for an order.
router.get('/pay/:code', requireLogin, async (req, res, next) => {
  const order = payableOrder(req);
  if (!order) return res.redirect(`/orders/${req.params.code}`);

  // A fresh reference for every attempt, so a retry never reuses a failed one.
  const txRef = `${order.code}-${crypto.randomBytes(3).toString('hex')}`;
  run(`UPDATE orders SET tx_ref = ?, updated_at = datetime('now') WHERE id = ?`, txRef, order.id);

  if (!flw.isConfigured()) {
    if (!demoAllowed()) return res.status(503).render('error', { title: 'Payments unavailable', message: 'Online payments are not set up yet. Please choose cash on delivery.' });
    return res.render('shop/pay-demo', { title: 'Demo payment', order: { ...order, tx_ref: txRef } });
  }

  try {
    const link = await flw.createPayment({
      txRef,
      amount: order.total,
      customer: { email: order.email, name: order.customer_name, phone: order.phone },
      redirectUrl: `${baseUrl(req)}/payments/callback`,
      title: res.locals.siteName,
      description: `Order ${order.code}`,
      logo: `${baseUrl(req)}/public/img/logo.png`,
    });
    res.redirect(303, link);
  } catch (err) {
    console.error('Flutterwave init failed:', err.message);
    flash(req, 'error', 'We could not start the payment. Please try again in a moment.');
    res.redirect(`/orders/${order.code}`);
  }
});

// Demo mode only (no Flutterwave keys, not production): simulate the result.
router.post('/pay/:code/demo', requireLogin, (req, res) => {
  if (!demoAllowed()) return res.status(404).end();
  const order = payableOrder(req);
  if (!order) return res.redirect(`/orders/${req.params.code}`);
  if (req.body.outcome === 'success') {
    markPaid(order.id, 'DEMO-' + Date.now());
    flash(req, 'success', 'Payment successful (demo).');
  } else {
    markFailed(order.id);
    flash(req, 'error', 'Payment failed (demo). You can try again.');
  }
  res.redirect(`/orders/${order.code}`);
});

// Flutterwave sends the customer back here after paying.
router.get('/payments/callback', async (req, res) => {
  const txRef = String(req.query.tx_ref || '');
  const order = txRef ? get('SELECT * FROM orders WHERE tx_ref = ?', txRef) : null;
  if (!order) return res.redirect('/orders');

  const status = String(req.query.status || '');
  const transactionId = req.query.transaction_id;
  if ((status === 'successful' || status === 'completed') && transactionId) {
    try {
      const data = await flw.verifyTransaction(transactionId);
      if (data.status === 'successful' && data.tx_ref === order.tx_ref && data.currency === 'RWF' && Number(data.amount) >= order.total) {
        markPaid(order.id, data.id);
        if (req.session) flash(req, 'success', 'Payment successful. Thank you!');
      } else {
        markFailed(order.id);
        if (req.session) flash(req, 'error', 'We could not confirm this payment. If money left your account, contact support with your order number.');
      }
    } catch (err) {
      console.error('Flutterwave verify failed:', err.message);
      if (req.session) flash(req, 'error', 'We are still confirming your payment. Refresh this page in a minute.');
    }
  } else if (status === 'cancelled') {
    if (req.session) flash(req, 'info', 'Payment cancelled. You can pay again whenever you are ready.');
  } else {
    markFailed(order.id);
    if (req.session) flash(req, 'error', 'Payment failed. You can try again.');
  }
  res.redirect(`/orders/${order.code}`);
});

module.exports = router;
