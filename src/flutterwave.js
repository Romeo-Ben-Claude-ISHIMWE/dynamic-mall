// Flutterwave (v3 API) — MTN MoMo, Airtel Money, Visa and Mastercard in RWF.
// Docs: https://developer.flutterwave.com/v3.0/docs/flutterwave-standard-1
const API = process.env.FLW_API_BASE || 'https://api.flutterwave.com/v3';

const secretKey = () => process.env.FLW_SECRET_KEY || '';
const isConfigured = () => Boolean(secretKey());

async function flwFetch(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.status !== 'success') {
    const msg = body.message || `Flutterwave error (HTTP ${res.status})`;
    throw new Error(msg);
  }
  return body.data;
}

// Creates a hosted payment page and returns its link.
async function createPayment({ txRef, amount, customer, redirectUrl, title, description, logo }) {
  const data = await flwFetch('/payments', {
    method: 'POST',
    body: JSON.stringify({
      tx_ref: txRef,
      amount,
      currency: 'RWF',
      redirect_url: redirectUrl,
      payment_options: process.env.FLW_PAYMENT_OPTIONS || 'mobilemoneyrwanda,card',
      customer: { email: customer.email, name: customer.name, phonenumber: customer.phone },
      customizations: { title, description, logo },
    }),
  });
  return data.link;
}

// Always confirm with Flutterwave's servers before marking an order paid.
async function verifyTransaction(transactionId) {
  return flwFetch(`/transactions/${encodeURIComponent(transactionId)}/verify`, { method: 'GET' });
}

module.exports = { isConfigured, createPayment, verifyTransaction };
