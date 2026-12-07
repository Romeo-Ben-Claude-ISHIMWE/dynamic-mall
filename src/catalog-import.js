// Adds the products listed in catalog/products.json to the marketplace's own store on start.
// Each product is added once (matched by name); later edits made in the admin panel are never overwritten.
//
// catalog/products.json is a list like:
// [
//   {
//     "name": "Men's running shoes",
//     "category": "Sportswear",                 // a category name (created if it doesn't exist)
//     "price": 35000,                           // RWF
//     "old_price": 40000,                       // optional, shows a sale badge
//     "stock": 10,
//     "sizes": "40,41,42,43",                   // optional
//     "colors": "Black,White",                  // optional
//     "description": "…",
//     "photos": ["shoes-1.jpg", "shoes-2.jpg"], // files in catalog/images, first one is the main photo
//     "featured": true                          // optional, shows it on the home page
//   }
// ]
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { get, run, tx, slugify } = require('./db');

const CATALOG_DIR = path.join(__dirname, '..', 'catalog');
const IMAGE_DIR = path.join(CATALOG_DIR, 'images');
const EXT = { '.jpg': '.jpg', '.jpeg': '.jpg', '.png': '.png', '.webp': '.webp' };

function copyPhoto(file, uploadDir) {
  const src = path.join(IMAGE_DIR, path.basename(file));
  const ext = EXT[path.extname(file).toLowerCase()];
  if (!ext || !fs.existsSync(src)) return null;
  const name = crypto.randomBytes(12).toString('hex') + ext;
  fs.copyFileSync(src, path.join(uploadDir, name));
  return '/uploads/' + name;
}

function importCatalog(uploadDir) {
  const file = path.join(CATALOG_DIR, 'products.json');
  if (!fs.existsSync(file)) return;
  let items;
  try {
    items = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error('catalog/products.json is not valid JSON:', err.message);
    return;
  }
  const store = get(`SELECT s.id FROM stores s JOIN users u ON u.id = s.user_id WHERE u.role = 'admin' ORDER BY s.id LIMIT 1`);
  if (!store || !Array.isArray(items)) return;

  let added = 0;
  const problems = [];
  for (const item of items) {
    const name = String(item.name || '').trim().slice(0, 120);
    const price = parseInt(item.price, 10) || 0;
    if (!name || price < 100) { problems.push(`skipped "${name || '(no name)'}": needs a name and a price of at least 100 RWF`); continue; }
    if (get('SELECT 1 FROM products WHERE store_id = ? AND name = ?', store.id, name)) continue; // already added

    const photos = (item.photos || []).map((p) => copyPhoto(p, uploadDir)).filter(Boolean);
    if (!photos.length) { problems.push(`skipped "${name}": no photo found in catalog/images`); continue; }

    tx(() => {
      let categoryId = null;
      if (item.category) {
        const catName = String(item.category).trim().slice(0, 60);
        const cat = get('SELECT id FROM categories WHERE lower(name) = lower(?)', catName);
        categoryId = cat ? cat.id : Number(run('INSERT INTO categories(name, slug, icon, sort) VALUES(?, ?, ?, 99)', catName, slugify(catName) + '-' + Date.now().toString(36), '🛍️').lastInsertRowid);
      }
      const old = parseInt(item.old_price, 10) || null;
      const r = run(`INSERT INTO products(store_id, category_id, name, slug, description, price, compare_price, image, stock, sizes, colors, active, featured)
                     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        store.id, categoryId, name, slugify(name), String(item.description || '').slice(0, 4000), price,
        old && old > price ? old : null, photos[0], Math.max(0, parseInt(item.stock, 10) || 0),
        String(item.sizes || '').split(',').map((s) => s.trim()).filter(Boolean).join(','),
        String(item.colors || '').split(',').map((s) => s.trim()).filter(Boolean).join(','),
        item.featured ? 1 : 0);
      photos.slice(1, 6).forEach((url, i) => run('INSERT INTO product_images(product_id, url, sort) VALUES(?, ?, ?)', Number(r.lastInsertRowid), url, i));
    });
    added++;
  }
  if (added) console.log(`Catalog: added ${added} product(s) to the marketplace's own store.`);
  for (const p of problems) console.log('Catalog: ' + p);
}

module.exports = { importCatalog };
