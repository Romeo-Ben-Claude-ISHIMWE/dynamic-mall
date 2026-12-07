// First-run setup: creates the admin account, categories and (optionally) demo stores and products.
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { get, run, tx, slugify, refreshRating } = require('./db');

const CATEGORIES = [
  ['Sportswear', 'Imyenda y\'imikino', 'Vêtements de sport', '👟'],
  ['Fashion', 'Imyambaro', 'Mode', '👗'],
  ['Electronics', 'Ibikoresho by\'ikoranabuhanga', 'Électronique', '📱'],
  ['Groceries', 'Ibiribwa', 'Épicerie', '🥑'],
  ['Home & Kitchen', 'Iby\'inzu n\'igikoni', 'Maison & cuisine', '🍳'],
  ['Beauty', 'Ubwiza', 'Beauté', '💄'],
  ['Kids & Baby', 'Abana n\'impinja', 'Enfants & bébés', '🧸'],
  ['Restaurants', 'Amaresitora', 'Restaurants', '🍔'],
];

const DEMO = [
  {
    store: { name: 'Kigali Sports Hub', description: 'Running, training and football gear for every level.', phone: '+250780000001', address: 'KN 4 Ave, Kigali' },
    products: [
      ['Sportswear', 'Velocity Runner Shoes', 'Lightweight running shoes with a breathable mesh upper and cushioned sole.', 48000, 55000, '38,39,40,41,42,43', 'Black,White', 20],
      ['Sportswear', 'Court Pro Basketball Sneakers', 'High-top sneakers with ankle support and a grippy outsole.', 65000, 70000, '39,40,41,42,43,44', 'Red,Black', 12],
      ['Sportswear', 'Trail Grip Hiking Shoes', 'Waterproof trail shoes built for Rwanda\'s hills.', 40250, null, '38,39,40,41,42,43', 'Grey', 15],
      ['Sportswear', 'DryFit Training T-Shirt', 'Quick-dry fabric that keeps you cool during workouts.', 9500, 12000, 'S,M,L,XL', 'Blue,Black,White', 50],
      ['Sportswear', 'Pro Football Jersey', 'Breathable match jersey. Ask for custom names at the store.', 15000, null, 'S,M,L,XL,XXL', 'Yellow,Green', 40],
      ['Sportswear', 'Flex Gym Shorts', 'Stretch shorts with zip pocket.', 8000, null, 'S,M,L,XL', 'Black,Navy', 35],
      ['Sportswear', 'Size 5 Match Football', 'Durable stitched ball for grass and turf.', 18000, 22000, '', '', 25],
      ['Sportswear', 'Yoga Mat 6mm', 'Non-slip mat with carry strap.', 14000, null, '', 'Purple,Teal', 18],
    ],
  },
  {
    store: { name: 'Urban Style Rwanda', description: 'Modern African fashion and everyday wear.', phone: '+250780000002', address: 'Kimihurura, Kigali' },
    products: [
      ['Fashion', 'Kitenge Wrap Dress', 'Handmade wrap dress in bold kitenge print.', 32000, 38000, 'S,M,L,XL', 'Orange,Blue', 10],
      ['Fashion', 'Classic Denim Jacket', 'Timeless denim jacket, unisex fit.', 28000, null, 'S,M,L,XL', 'Blue', 14],
      ['Fashion', 'Linen Shirt', 'Light linen shirt for warm days.', 18500, 21000, 'M,L,XL', 'White,Beige', 22],
      ['Fashion', 'Leather Crossbody Bag', 'Genuine leather bag, made in Kigali.', 35000, null, '', 'Brown,Black', 8],
      ['Beauty', 'Shea Butter Body Cream', 'Natural shea body cream, 250 ml.', 6500, null, '', '', 60],
    ],
  },
  {
    store: { name: 'TechCorner Kigali', description: 'Phones, accessories and smart gadgets with warranty.', phone: '+250780000003', address: 'Downtown, Kigali' },
    products: [
      ['Electronics', 'Wireless Earbuds', 'Bluetooth 5.3 earbuds with 24h battery case.', 25000, 30000, '', 'Black,White', 30],
      ['Electronics', '20W Fast Charger', 'USB-C fast charger with cable.', 9000, null, '', '', 80],
      ['Electronics', 'Smart Fitness Watch', 'Heart-rate, steps and sleep tracking.', 42000, 48000, '', 'Black,Pink', 15],
      ['Electronics', '10000 mAh Power Bank', 'Slim power bank, charges two devices.', 16000, null, '', '', 40],
    ],
  },
  {
    store: { name: 'Fresh Basket Market', description: 'Fresh produce and pantry staples delivered same day.', phone: '+250780000004', address: 'Kimironko, Kigali' },
    products: [
      ['Groceries', 'Avocados (1 kg)', 'Ripe local avocados.', 1500, null, '', '', 200],
      ['Groceries', 'Rwandan Coffee Beans 500g', 'Single-origin arabica, medium roast.', 9000, 10500, '', '', 60],
      ['Groceries', 'Fresh Milk 1L', 'Pasteurized whole milk.', 1000, null, '', '', 120],
      ['Home & Kitchen', 'Non-stick Frying Pan 28cm', 'Durable non-stick pan, induction ready.', 17000, 20000, '', '', 20],
    ],
  },
];

const PALETTES = {
  'Sportswear': ['#0f3d3e', '#1f7a6d'], 'Fashion': ['#5b2a86', '#b0558f'], 'Electronics': ['#1b2a49', '#3e5c9a'],
  'Groceries': ['#2e5e1f', '#7aa843'], 'Home & Kitchen': ['#6b3d1f', '#c27d3c'], 'Beauty': ['#7a2e4d', '#e08aa8'],
};

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// Placeholder product images (replace them by editing the products in the vendor dashboard).
function placeholderSvg(name, catName, icon) {
  const [a, b] = PALETTES[catName] || ['#333', '#777'];
  const words = name.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) { if ((line + ' ' + w).trim().length > 16) { lines.push(line.trim()); line = w; } else line += ' ' + w; }
  lines.push(line.trim());
  const text = lines.slice(0, 3).map((l, i) => `<text x="300" y="${470 + i * 44}" text-anchor="middle" font-family="Arial, sans-serif" font-size="36" font-weight="700" fill="#fff">${esc(l)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><circle cx="300" cy="250" r="140" fill="#fff" fill-opacity=".12"/><text x="300" y="300" text-anchor="middle" font-size="150">${icon}</text>${text}</svg>`;
}

function seed() {
  const imgDir = path.join(__dirname, '..', 'public', 'img', 'products');

  tx(() => {
    // Admin account
    const adminEmail = (process.env.ADMIN_EMAIL || 'admin@dynamicmall.rw').toLowerCase();
    if (!get(`SELECT 1 FROM users WHERE role = 'admin'`)) {
      const isProd = process.env.NODE_ENV === 'production';
      // Locally the default is ChangeMe123!; on a live site without ADMIN_PASSWORD a random one is made and printed once
      const pw = process.env.ADMIN_PASSWORD || (isProd ? require('crypto').randomBytes(9).toString('base64url') : 'ChangeMe123!');
      run(`INSERT INTO users(name, email, password_hash, role) VALUES('Administrator', ?, ?, 'admin')`, adminEmail, bcrypt.hashSync(pw, 10));
      console.log(`Created admin account: ${adminEmail}${process.env.ADMIN_PASSWORD ? '' : ' / password: ' + pw + '  (change it after logging in)'}`);
    }

    // The marketplace's own store, so the admin can sell products directly (0% commission)
    const admin = get(`SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`);
    if (admin && !get('SELECT 1 FROM stores WHERE user_id = ?', admin.id)) {
      const name = (process.env.SITE_NAME || 'Dynamic Mall') + ' Official';
      run(`INSERT INTO stores(user_id, name, slug, description, status, commission_rate) VALUES(?, ?, ?, ?, 'approved', 0)`,
        admin.id, name, slugify(name), 'Products sold directly by ' + (process.env.SITE_NAME || 'Dynamic Mall') + '.');
    }

    // Categories
    if (!get('SELECT 1 FROM categories')) {
      CATEGORIES.forEach(([name, rw, fr, icon], i) => run('INSERT INTO categories(name, name_rw, name_fr, slug, icon, sort) VALUES(?, ?, ?, ?, ?, ?)', name, rw, fr, slugify(name), icon, i));
    }

    // Delivery zones (edit them in Admin › Delivery)
    if (!get('SELECT 1 FROM delivery_zones')) {
      [['Kigali: Nyarugenge', 1500, 'Same day'], ['Kigali: Gasabo', 1500, 'Same day'], ['Kigali: Kicukiro', 1500, 'Same day'],
        ['Kigali outskirts (Rusororo, Masaka, Kanombe…)', 2500, 'Same or next day'], ['Outside Kigali (by bus)', 4000, '1 to 2 days']]
        .forEach(([name, fee, eta], i) => run('INSERT INTO delivery_zones(name, fee, eta, sort) VALUES(?, ?, ?, ?)', name, fee, eta, i));
    }

    // Demo stores and products (set SEED_DEMO=false to skip)
    if (process.env.SEED_DEMO === 'false' || get(`SELECT 1 FROM stores s JOIN users u ON u.id = s.user_id WHERE u.role != 'admin'`)) return;
    fs.mkdirSync(imgDir, { recursive: true });
    const demoPw = bcrypt.hashSync('Vendor123!', 10);
    DEMO.forEach((d, i) => {
      const email = `vendor${i + 1}@dynamicmall.rw`;
      const u = run(`INSERT INTO users(name, email, phone, password_hash, role) VALUES(?, ?, ?, ?, 'vendor')`, d.store.name + ' Owner', email, d.store.phone, demoPw);
      const s = run(`INSERT INTO stores(user_id, name, slug, description, phone, address, status) VALUES(?, ?, ?, ?, ?, ?, 'approved')`,
        Number(u.lastInsertRowid), d.store.name, slugify(d.store.name), d.store.description, d.store.phone, d.store.address);
      const storeId = Number(s.lastInsertRowid);
      for (const [catName, name, desc, price, compare, sizes, colors, stock] of d.products) {
        const cat = get('SELECT id, icon FROM categories WHERE name = ?', catName);
        const file = slugify(name) + '.svg';
        fs.writeFileSync(path.join(imgDir, file), placeholderSvg(name, catName, cat.icon));
        run(`INSERT INTO products(store_id, category_id, name, slug, description, price, compare_price, image, stock, sizes, colors, sales_count, views)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          storeId, cat.id, name, slugify(name), desc, price, compare, `/public/img/products/${file}`, stock, sizes, colors,
          Math.floor(Math.random() * 40), Math.floor(Math.random() * 300));
      }
    });
    // A few demo shoppers and reviews so ratings show up
    const shoppers = [['Aline U.', 'shopper1@dynamicmall.rw'], ['Eric N.', 'shopper2@dynamicmall.rw'], ['Diane M.', 'shopper3@dynamicmall.rw']]
      .map(([name, email]) => Number(run(`INSERT INTO users(name, email, password_hash) VALUES(?, ?, ?)`, name, email, demoPw).lastInsertRowid));
    const REVIEWS = [
      ['Velocity Runner Shoes', [[5, 'Very light and comfortable. I run every morning in Nyarutarama with them.'], [4, 'Good shoes, size runs a little small. Order one size up.']]],
      ['DryFit Training T-Shirt', [[5, 'Dries fast, still looks new after many washes.']]],
      ['Wireless Earbuds', [[4, 'Clear sound and the battery lasts all day.'], [5, 'Delivered the same day in Kicukiro. Great!'], [3, 'Fine for the price. The case scratches easily.']]],
      ['Rwandan Coffee Beans 500g', [[5, 'Excellent coffee, fresh roast. I order every month.'], [5, 'Smells amazing. Best beans I have found in Kigali.']]],
      ['Kitenge Wrap Dress', [[5, 'Beautiful print and it fits perfectly.']]],
      ['Smart Fitness Watch', [[4, 'Accurate step count. The app takes a moment to sync.']]],
    ];
    for (const [pname, list] of REVIEWS) {
      const p = get('SELECT id FROM products WHERE name = ?', pname);
      if (!p) continue;
      list.forEach(([rating, comment], i) => run('INSERT INTO reviews(product_id, user_id, rating, comment) VALUES(?, ?, ?, ?)', p.id, shoppers[i % shoppers.length], rating, comment));
      refreshRating(p.id);
    }
    console.log('Added demo stores and products. Demo vendor logins: vendor1@dynamicmall.rw … vendor4@dynamicmall.rw / Vendor123!');
  });
}

module.exports = { seed };
