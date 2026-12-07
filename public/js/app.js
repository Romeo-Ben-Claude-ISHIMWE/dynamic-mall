// Small progressive enhancements (the site works without JavaScript).
document.addEventListener('DOMContentLoaded', () => {
  // Submit filter/sort/status forms as soon as a value changes
  document.querySelectorAll('[data-autosubmit]').forEach((el) => {
    el.addEventListener('change', () => el.form && el.form.requestSubmit());
  });

  // Ask before destructive actions
  document.querySelectorAll('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      if (!window.confirm(form.dataset.confirm)) e.preventDefault();
    });
  });

  // Products list: select all, and show the extra field a bulk action needs
  document.querySelectorAll('[data-checkall]').forEach((box) => {
    box.addEventListener('change', () => {
      box.form.querySelectorAll('input[name="ids"]').forEach((c) => { c.checked = box.checked; });
    });
  });
  document.querySelectorAll('[data-bulk-action]').forEach((sel) => {
    const sync = () => sel.form.querySelectorAll('[data-show-for]').forEach((el) => { el.hidden = el.dataset.showFor !== sel.value; });
    sel.addEventListener('change', sync);
    sync();
    sel.form.addEventListener('submit', (e) => {
      if (sel.value === 'delete' && !window.confirm('Delete the selected products? Products with orders will be hidden instead.')) e.preventDefault();
    });
  });

  // Product photo gallery: tap a thumbnail to show it large
  const mainPhoto = document.getElementById('mainPhoto');
  document.querySelectorAll('[data-photo]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (!mainPhoto) return;
      e.preventDefault();
      mainPhoto.src = a.dataset.photo;
      document.querySelectorAll('[data-photo].on').forEach((x) => x.classList.remove('on'));
      a.classList.add('on');
    });
  });

  // Checkout: update delivery fee and total when the delivery area changes
  const feeOut = document.getElementById('feeOut');
  const totalOut = document.getElementById('totalOut');
  if (feeOut && totalOut) {
    const fmt = (n) => 'RWF ' + Math.round(n).toLocaleString('en-US');
    const update = () => {
      const sel = document.querySelector('input[name="zone_id"]:checked');
      if (!sel) return;
      const fee = feeOut.dataset.free === '1' ? 0 : Number(sel.dataset.fee);
      feeOut.textContent = fee ? fmt(fee) : feeOut.dataset.freeLabel;
      totalOut.textContent = fmt(Number(totalOut.dataset.subtotal) + fee);
    };
    document.querySelectorAll('input[name="zone_id"]').forEach((r) => r.addEventListener('change', update));
    update();
  }

  // Close dropdown menus when clicking elsewhere
  document.addEventListener('click', (e) => {
    document.querySelectorAll('details.dropdown[open]').forEach((d) => {
      if (!d.contains(e.target)) d.removeAttribute('open');
    });
  });

  // Prevent double submits (e.g. double-tapping "Place order")
  document.querySelectorAll('form[method="post"]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      if (e.defaultPrevented) return;
      if (form.dataset.sent) { e.preventDefault(); return; }
      form.dataset.sent = '1';
      setTimeout(() => delete form.dataset.sent, 4000);
    });
  });
});

// Installable app (PWA)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  let dismissed = false;
  try { dismissed = localStorage.getItem('dm-install-dismissed') === '1'; } catch (err) { /* private mode */ }
  const bar = document.getElementById('installBar');
  if (bar && !dismissed) bar.hidden = false;
});
document.addEventListener('click', async (e) => {
  const bar = document.getElementById('installBar');
  if (e.target.closest('#installBtn') && installEvent) {
    installEvent.prompt();
    await installEvent.userChoice.catch(() => {});
    installEvent = null;
    if (bar) bar.hidden = true;
  }
  if (e.target.closest('#installClose') && bar) {
    bar.hidden = true;
    try { localStorage.setItem('dm-install-dismissed', '1'); } catch (err) { /* ignore */ }
  }
});
