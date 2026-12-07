// Flutterwave webhook: confirms payments even if the customer closes the browser before returning.
// In the Flutterwave dashboard (Settings > Webhooks) set the URL to https://YOUR-DOMAIN/payments/webhook
// and set a "Secret hash" equal to FLW_SECRET_HASH in your .env.
const router = require('express').Router();
const crypto = require('crypto');
const { get } = require('../src/db');
const flw = require('../src/flutterwave');
const { markPaid } = require('../src/orders');

router.post('/', async (req, res) => {
  const expected = process.env.FLW_SECRET_HASH || '';
  const got = String(req.get('verif-hash') || '');
  const ok = expected && got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  if (!ok) return res.status(401).end();

  res.status(200).end(); // acknowledge quickly; verify in the background
  try {
    const data = req.body && req.body.data;
    if (!data || !data.id || !data.tx_ref) return;
    const order = get('SELECT * FROM orders WHERE tx_ref = ?', String(data.tx_ref));
    if (!order || order.payment_status === 'paid') return;
    const v = await flw.verifyTransaction(data.id);
    if (v.status === 'successful' && v.tx_ref === order.tx_ref && v.currency === 'RWF' && Number(v.amount) >= order.total) {
      markPaid(order.id, v.id);
    }
  } catch (err) {
    console.error('Webhook processing failed:', err.message);
  }
});

module.exports = router;
