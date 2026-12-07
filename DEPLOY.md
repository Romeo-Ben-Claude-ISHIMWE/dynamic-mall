# Going live

This guide puts Dynamic Mall online at your own address, with real MoMo and card payments and email alerts. Plan about an hour, plus however long Flutterwave takes to verify your business.

## 1. Put the site online (Render)

Cost: about **$7.25 per month**. That is Render's Starter plan ($7) plus a 1 GB disk ($0.25). The free plan can't be used, because it deletes the database and uploaded photos every time it restarts.

1. Create an account at https://render.com and sign in with GitHub.
2. Click **New › Blueprint** and choose the `dynamic-mall` repository. Render reads `render.yaml` and sets everything up (Frankfurt region, the disk, a secure session secret and the webhook secret).
3. Render asks for the values marked "sync: false". Fill in:
   - `ADMIN_EMAIL` and `ADMIN_PASSWORD`: your admin login (the password is used once, when the site first starts).
   - `APP_URL`: leave empty for now. Set it after step 2.
   - `SUPPORT_PHONE`, `SUPPORT_EMAIL`: shown to customers.
   - Payment and email values can stay empty for now. The site works with cash on delivery until you add them.
4. Click **Apply**. The first deploy takes 2 to 4 minutes. Your site is then live at `https://dynamic-mall-xxxx.onrender.com`.
5. Log in with your admin email and open **Admin**. Add your categories, delivery areas and your first vendors.

Every time new code is pushed to the `main` branch on GitHub, Render updates the site automatically.

Want the demo stores on the live site? Set `SEED_DEMO` to `true` before the first deploy. You can suspend or delete the demo stores later in Admin › Vendors.

### Your own domain (e.g. dynamicmall.rw)

1. Buy the domain from a registrar. `.rw` domains are sold by RICTA-accredited registrars.
2. In Render: your service › **Settings › Custom Domains › Add**, and enter the domain.
3. At your registrar, add the DNS records Render shows you. HTTPS is set up automatically.
4. In Render › **Environment**, set `APP_URL` to `https://yourdomain` and save. Render redeploys.

## 2. Real payments (Flutterwave)

1. Create a business account at https://flutterwave.com and submit your business documents for Rwanda. Live payments open once Flutterwave approves the account.
2. While you wait, test with **test mode**: in the Flutterwave dashboard switch to Test mode, go to **Settings › API keys**, and copy the **test Secret key**.
3. In Render › **Environment**, set `FLW_SECRET_KEY` to that key and save.
4. In Flutterwave › **Settings › Webhooks**:
   - URL: `https://YOUR-SITE/payments/webhook`
   - Secret hash: copy the `FLW_SECRET_HASH` value from Render › Environment and paste it here.
5. Place a test order and pay with the test card or test mobile money details from Flutterwave's testing page: https://developer.flutterwave.com/v3.0/docs/testing. The order should turn **Paid** and the vendor should be notified.
6. When Flutterwave approves your business, switch the dashboard to **Live**, copy the **live** Secret key into `FLW_SECRET_KEY`, and set the webhook (URL and secret hash) again in live mode.

Money from customers lands in your Flutterwave balance. Pay each vendor their share from **Admin › Payouts**, and record it there so balances stay correct.

## 3. Email alerts (optional)

Customers then get order confirmations and delivery updates, and vendors get new-order emails. Any email service with SMTP works. Two easy choices:

- **Gmail / Google Workspace:** turn on 2-step verification, create an **App password** (Google Account › Security › App passwords), then set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=your address`, `SMTP_PASS=the 16-letter app password`. Gmail limits how many emails you can send each day, so it suits a small shop.
- **Brevo, Mailgun or SendGrid:** better for larger volumes. Each gives you SMTP host, port, user and password after you verify your domain.

Set `MAIL_FROM` to the sender people will see, e.g. `Dynamic Mall <orders@dynamicmall.rw>`.

## 4. Before you announce it

- Log in as admin and change the admin password (Account).
- Replace the placeholder Terms, Privacy and Return policy text in `views/shop/page.ejs`, ideally reviewed by a lawyer in Rwanda.
- Have a native speaker check the Kinyarwanda in `src/i18n.js`.
- Back up: in Render, open the service's **Shell** and run `cp /var/data/mall.db /var/data/backup-$(date +%F).db`, or set up Render disk snapshots.

## Other hosts

- **Railway / Fly.io / any Docker host:** use the `Dockerfile`, mount a volume at `/var/data`, and set the same environment variables.
- **A VPS (DigitalOcean, Hetzner, Contabo…):** see "Put it online" in README.md (pm2 + Caddy).
