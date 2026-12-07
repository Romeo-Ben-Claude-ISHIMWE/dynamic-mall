const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { get, run } = require('../src/db');
const { flash, requireLogin, rateLimit } = require('../src/middleware');

const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');
const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('auth/login', { title: res.locals.t('login'), next: safeNext(req.query.next), form: {} });
});

router.post('/login', rateLimit(10, 10 * 60 * 1000), (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = get('SELECT * FROM users WHERE email = ?', email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).render('auth/login', { title: res.locals.t('login'), next: safeNext(req.body.next), form: { email }, flash: [{ type: 'error', msg: 'Wrong email or password.' }] });
  }
  const cart = req.session.cart || [];
  const lang = req.session.lang;
  req.session.regenerate((err) => {
    if (err) return res.redirect('/login');
    req.session.userId = user.id;
    req.session.cart = cart;
    req.session.lang = lang;
    res.redirect(safeNext(req.body.next));
  });
});

router.get('/register', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('auth/register', { title: res.locals.t('register'), next: safeNext(req.query.next), form: {}, errors: [] });
});

router.post('/register', rateLimit(10, 10 * 60 * 1000), (req, res) => {
  const form = {
    name: String(req.body.name || '').trim(),
    email: String(req.body.email || '').trim().toLowerCase(),
    phone: String(req.body.phone || '').trim(),
  };
  const password = String(req.body.password || '');
  const errors = [];
  if (form.name.length < 2) errors.push('Please enter your name.');
  if (!emailOk(form.email)) errors.push('Please enter a valid email.');
  if (password.length < 8) errors.push('Password must be at least 8 characters.');
  if (get('SELECT 1 FROM users WHERE email = ?', form.email)) errors.push('An account with this email already exists.');
  if (errors.length) return res.status(400).render('auth/register', { title: res.locals.t('register'), next: safeNext(req.body.next), form, errors });

  const cart = req.session.cart || [];
  const lang = req.session.lang;
  const result = run('INSERT INTO users(name, email, phone, password_hash) VALUES(?, ?, ?, ?)',
    form.name, form.email, form.phone, bcrypt.hashSync(password, 10));
  req.session.regenerate(() => {
    req.session.userId = Number(result.lastInsertRowid);
    req.session.lang = lang;
    req.session.cart = cart; // keep what they added before signing up
    res.redirect(safeNext(req.body.next));
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

router.get('/account', requireLogin, (req, res) => {
  res.render('auth/account', { title: res.locals.t('account') });
});

router.post('/account', requireLogin, (req, res) => {
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const newPassword = String(req.body.new_password || '');
  if (name.length >= 2) run('UPDATE users SET name = ?, phone = ? WHERE id = ?', name, phone, req.user.id);
  if (newPassword) {
    const u = get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
    if (!bcrypt.compareSync(String(req.body.current_password || ''), u.password_hash)) {
      flash(req, 'error', 'Current password is wrong.');
      return res.redirect('/account');
    }
    if (newPassword.length < 8) {
      flash(req, 'error', 'New password must be at least 8 characters.');
      return res.redirect('/account');
    }
    run('UPDATE users SET password_hash = ? WHERE id = ?', bcrypt.hashSync(newPassword, 10), req.user.id);
  }
  flash(req, 'success', 'Account updated.');
  res.redirect('/account');
});

module.exports = router;
