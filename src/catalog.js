// Shared product and image-upload helpers used by the vendor dashboard and the admin panel.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { get, all } = require('./db');

const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
const ALLOWED = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + ALLOWED[file.mimetype]),
  }),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, Boolean(ALLOWED[file.mimetype])),
});

function removeUpload(url) {
  if (url && url.startsWith('/uploads/')) fs.rm(path.join(UPLOAD_DIR, path.basename(url)), { force: true }, () => {});
}

function productForm(body) {
  const clean = (v, n) => String(v || '').trim().slice(0, n);
  const list = (v) => clean(v, 300).split(',').map((x) => x.trim()).filter(Boolean).slice(0, 30).join(',');
  return {
    name: clean(body.name, 120),
    description: clean(body.description, 4000),
    price: parseInt(body.price, 10) || 0,
    compare_price: parseInt(body.compare_price, 10) || null,
    stock: Math.max(0, parseInt(body.stock, 10) || 0),
    category_id: parseInt(body.category_id, 10) || null,
    sizes: list(body.sizes),
    colors: list(body.colors),
    active: body.active ? 1 : 0,
  };
}

function validateProduct(f) {
  const errors = [];
  if (f.name.length < 2) errors.push('Please enter a product name.');
  if (f.price < 100) errors.push('Price must be at least 100 RWF.');
  if (f.compare_price && f.compare_price <= f.price) errors.push('The "old price" must be higher than the price (or leave it empty).');
  if (f.category_id && !get('SELECT 1 FROM categories WHERE id = ?', f.category_id)) errors.push('Choose a valid category.');
  return errors;
}

const categories = () => all('SELECT * FROM categories ORDER BY sort, name');

module.exports = { upload, removeUpload, productForm, validateProduct, categories };
