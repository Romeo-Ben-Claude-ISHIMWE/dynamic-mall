# Dynamic Mall

A multi-vendor marketplace for Rwanda: customers shop from many stores in one cart and pay with **MTN MoMo, Airtel Money, Visa, Mastercard** (via Flutterwave) or **cash on delivery**. Vendors open stores and manage products and orders; you (the admin) approve vendors, track deliveries, keep a commission and pay vendors out.

Built with Node.js, Express, EJS and SQLite. No separate database server needed.

## Features

**Customers:** search with sort / sale / price / top-rated filters · several photos per product · star ratings and reviews from verified buyers · delivery areas with their own fees · installs on phones like an app, with a bottom menu and an offline page · · categories · offers · trending · new arrivals · store pages · product sizes & colors · favorites · cart across stores · checkout with Kigali districts · online or cash payment · order tracking timeline · notifications · English / Kinyarwanda / Français

**Vendors:** apply to open a store · up to 6 photos per product · email when a new order arrives · · dashboard with sales, commission, balance owed and payouts · add/edit products with photo, old price (sale badge), stock, sizes, colors · see paid and cash orders with delivery address · mark items Preparing / Ready

**Admin products:** add, edit or delete any product in any store · move products between stores · feature products on the home page · bulk actions (show, hide, feature, put on sale by %, end sale, change category, delete) · filter by store, category, live/hidden, on sale or low stock · your own "Dynamic Mall Official" store (0% commission) to sell directly · "Edit as admin" button on every product page · vendors are notified when you change their products

**Admin vendor control:** add vendors yourself (new account, or link an existing customer) · a page per vendor with sales, commission, what you owe them, products and orders · edit store and owner details, logo, MoMo number and commission · approve, set pending or suspend (hides the store and all its products) · reset the vendor's password (signs them out everywhere) · delete stores that have no orders (stores with orders can only be suspended, so order history stays complete)

**Admin:** delivery areas and fees · remove abusive reviews · email alerts to customers and vendors (optional SMTP) · approve or suspend stores · commission per store or default · all orders with search/filter · update delivery status with a note (customer is notified) · cash orders become paid when delivered · record refunds · categories in 3 languages · delivery fee and free-delivery threshold · vendor payouts with balances

**Security:** hashed passwords, CSRF protection on every form, login rate limit, secure session cookies, Content-Security-Policy, image-only uploads (3 MB max), payments always verified with Flutterwave's servers before an order is marked paid, signed webhook.

## Run it on your computer

Requires **Node.js 22.13 or newer** (https://nodejs.org).

```bash
npm install
cp .env.example .env      # on Windows: copy .env.example .env
npm start
```

Open http://localhost:3000

On first start it creates:
- Admin: `admin@dynamicmall.rw` / `ChangeMe123!` (or whatever you set in `ADMIN_EMAIL` / `ADMIN_PASSWORD`). **Change this password** in Account after logging in.
- 4 demo stores with 21 demo products. Vendor logins `vendor1@dynamicmall.rw` … `vendor4@dynamicmall.rw`, password `Vendor123!`. Set `SEED_DEMO=false` before the first start to skip them, or suspend the demo stores in Admin › Vendors later.

Without Flutterwave keys, online payments run in **demo mode** (a test page with "simulate success / fail" buttons). Demo mode is switched off automatically when `NODE_ENV=production`.

**Ready to go live?** Follow [DEPLOY.md](DEPLOY.md): Render setup in a few clicks, your own domain, real Flutterwave payments and email alerts.

## Turn on real payments (Flutterwave)

1. Create a business account at https://flutterwave.com and complete verification for Rwanda.
2. Dashboard › Settings › API keys: copy the **Secret key** into `FLW_SECRET_KEY`. Use the test key first, then the live key.
3. Dashboard › Settings › Webhooks: URL `https://YOUR-DOMAIN/payments/webhook`, and set a **Secret hash** (any random text). Put the same text in `FLW_SECRET_HASH`.
4. Set `APP_URL` to your public address (e.g. `https://dynamicmall.rw`) so customers are sent back to your site after paying.
5. Restart the app.

Money flow: customers pay into your Flutterwave account. Each vendor's share (sale minus commission) shows in Admin › Payouts; send it by MoMo and click Save to record it. (Later you can switch to Flutterwave sub-accounts for automatic split payments.)

## Put it online

Any host that runs Node.js works. You need persistent disk for `data/` (the database) and `uploads/` (product photos).

**A VPS (recommended, e.g. DigitalOcean, Hetzner, Contabo, or a Rwanda host):**

```bash
# on the server
git clone <your repo> dynamic-mall && cd dynamic-mall   # or upload the folder
npm install --omit=dev
cp .env.example .env && nano .env    # set NODE_ENV=production, APP_URL, SESSION_SECRET, ADMIN_PASSWORD, FLW_* keys
npm install -g pm2
pm2 start npm --name dynamic-mall -- start
pm2 save && pm2 startup
```

Then put Nginx (or Caddy) in front for HTTPS on your domain, proxying to port 3000. Caddy is the easiest: `dynamicmall.rw { reverse_proxy localhost:3000 }`.

**Render / Railway:** create a Node web service, start command `npm start`, add the `.env` values as environment variables, and attach a persistent disk. Set `DATABASE_PATH` to a file on that disk; the `uploads/` folder must also be on persistent storage.

**Backups:** copy `data/mall.db` and the `uploads/` folder regularly.

## Customize

- Name, phone, email: `SITE_NAME`, `SUPPORT_PHONE`, `SUPPORT_EMAIL` in `.env`
- Colors and look: `public/css/style.css` (the variables at the top)
- Interface text in all 3 languages: `src/i18n.js` (have a native speaker check the Kinyarwanda)
- Terms, privacy, return policy, FAQ text: `views/shop/page.ejs` — replace the placeholder terms and privacy text with your own, reviewed by a lawyer
- Delivery fee, commission: Admin › Settings

## Project layout

```
server.js            app setup, security, routes
src/db.js            database tables and helpers
src/orders.js        payment confirmation, status changes, stock
src/flutterwave.js   Flutterwave API
src/i18n.js          EN / RW / FR text
src/seed.js          first-run admin, categories, demo data
routes/              shop, cart & checkout, payments, webhook, vendor, admin, auth
views/               page templates
public/              CSS, JS, images
```
