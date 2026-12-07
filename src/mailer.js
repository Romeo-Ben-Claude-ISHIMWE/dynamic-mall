// Email alerts. Works with any SMTP provider (Gmail/Google Workspace, Zoho, Brevo, Mailgun, SendGrid…).
// Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM in .env to turn it on.
// When SMTP is not set, emails are skipped (or printed to the console when MAIL_LOG=true).
const nodemailer = require('nodemailer');
const { get } = require('./db');

let transport = null;
function getTransport() {
  if (transport || !process.env.SMTP_HOST) return transport;
  const port = parseInt(process.env.SMTP_PORT, 10) || 587;
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  return transport;
}

const isConfigured = () => Boolean(process.env.SMTP_HOST);
const siteName = () => process.env.SITE_NAME || 'Dynamic Mall';
const appUrl = () => (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, '');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rwf = (n) => 'RWF ' + Math.round(Number(n) || 0).toLocaleString('en-US');

// A simple branded email layout that renders well in Gmail and phone mail apps
function layout(heading, bodyHtml, button) {
  return `<!doctype html><html><body style="margin:0;background:#f6f7fb;font-family:Arial,Helvetica,sans-serif;color:#1b1f2a">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f6f7fb;padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:14px;overflow:hidden">
<tr><td style="background:#14213d;padding:18px 24px;color:#fff;font-size:18px;font-weight:bold">${esc(siteName())}</td></tr>
<tr><td style="padding:24px">
<h1 style="font-size:20px;margin:0 0 12px">${esc(heading)}</h1>
${bodyHtml}
${button ? `<p style="margin:24px 0 8px"><a href="${esc(button.url)}" style="background:#f2545b;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:bold;display:inline-block">${esc(button.label)}</a></p>` : ''}
</td></tr>
<tr><td style="padding:14px 24px;background:#fafbfd;color:#6b7385;font-size:12px">${esc(siteName())} · Kigali, Rwanda${process.env.SUPPORT_PHONE ? ' · ' + esc(process.env.SUPPORT_PHONE) : ''}</td></tr>
</table></td></tr></table></body></html>`;
}

function itemsTable(items, totals) {
  const rows = items.map((it) => `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${esc(it.qty)} × ${esc(it.name)}${it.size ? ' (' + esc(it.size) + ')' : ''}${it.color ? ' · ' + esc(it.color) : ''}</td>
<td style="padding:6px 0;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${rwf(it.price * it.qty)}</td></tr>`).join('');
  const extra = (totals || []).map(([label, value, bold]) => `<tr><td style="padding:6px 0;${bold ? 'font-weight:bold' : ''}">${esc(label)}</td><td style="padding:6px 0;text-align:right;white-space:nowrap;${bold ? 'font-weight:bold' : ''}">${esc(value)}</td></tr>`).join('');
  return `<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin:12px 0">${rows}${extra}</table>`;
}

// Queue the send so it never slows down or breaks a page request
function send(to, subject, html) {
  if (!to) return;
  setImmediate(async () => {
    const t = getTransport();
    if (!t) {
      if (process.env.MAIL_LOG === 'true') console.log(`[email skipped: SMTP not set] to=${to} subject="${subject}"`);
      return;
    }
    try {
      await t.sendMail({ from: process.env.MAIL_FROM || `${siteName()} <${process.env.SMTP_USER}>`, to, subject, html });
    } catch (err) {
      console.error('Email failed:', to, subject, err.message);
    }
  });
}

function sendToUser(userId, subject, heading, bodyHtml, button) {
  const u = get('SELECT email, name FROM users WHERE id = ?', userId);
  if (u) send(u.email, subject, layout(heading, `<p>Hello ${esc(u.name.split(' ')[0])},</p>${bodyHtml}`, button));
}

module.exports = { isConfigured, send, sendToUser, layout, itemsTable, esc, rwf, appUrl };
