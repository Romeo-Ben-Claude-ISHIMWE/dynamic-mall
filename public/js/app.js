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
