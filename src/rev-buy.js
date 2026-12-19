// REV self-serve purchase (website side). Prices here are for display only: the server
// recalculates every amount from its own price list before Stripe is called.
(function () {
  var cfg = window.REV_PURCHASE || {};
  var endpoint = cfg.url ? cfg.url.replace(/\/$/, '') + '/functions/v1/rev-purchase-checkout' : '';
  var APP = cfg.app || 'https://rev11.netlify.app';
  var PRODUCTS = [
    { id: 'suite', name: 'REV Complete Suite', text: 'Everything below in one workspace. Best value.', setup: 499, monthly: 129, tag: 'Save over 30%', includes: ['team', 'scheduling', 'annual_leave', 'crm', 'bookings', 'email_automation', 'lead_generation'] },
    { id: 'team', name: 'Team: Scheduling + Annual Leave', text: 'Rotas, shifts, holidays and absence together.', setup: 129, monthly: 45, tag: 'Popular', includes: ['scheduling', 'annual_leave'] },
    { id: 'scheduling', name: 'Scheduling', text: 'Staff rotas, assignments, availability and planning.', setup: 99, monthly: 35 },
    { id: 'annual_leave', name: 'Annual Leave', text: 'Holiday requests, approvals, allowances and bank holidays.', setup: 49, monthly: 15 },
    { id: 'crm', name: 'CRM', text: 'Customers, enquiries, deals and next steps in one place.', setup: 99, monthly: 25 },
    { id: 'bookings', name: 'Bookings & Reminders', text: 'Appointments, calendar availability and reminders.', setup: 99, monthly: 25 },
    { id: 'email_automation', name: 'Email Automation', text: 'Drafted replies and follow-ups you approve before sending.', setup: 149, monthly: 39 },
    { id: 'lead_generation', name: 'Lead Generation', text: 'Find and organise new business prospects. Up to 100 checked leads a month.', setup: 199, monthly: 59 }
  ];
  var gbp = function (n) { return '£' + n.toLocaleString('en-GB'); };
  var uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };

  function buyPage() {
    var list = document.getElementById('rb-products');
    if (!list) return false;
    PRODUCTS.forEach(function (p) {
      var card = document.createElement('label');
      card.className = 'rb-card';
      card.innerHTML = (p.tag ? '<span class="rb-tag"></span>' : '') + '<h3></h3><p></p><div class="rb-price"></div><input type="checkbox">';
      if (p.tag) card.querySelector('.rb-tag').textContent = p.tag;
      card.querySelector('h3').textContent = p.name;
      card.querySelector('p').textContent = p.text;
      card.querySelector('.rb-price').innerHTML = gbp(p.setup) + ' setup <small>+ ' + gbp(p.monthly) + '/month</small>';
      var box = card.querySelector('input'); box.value = p.id; box.setAttribute('aria-label', p.name);
      list.appendChild(card);
    });
    var boxes = list.querySelectorAll('input');
    var pay = document.getElementById('rb-pay'), msg = document.getElementById('rb-msg');
    var requestKey = null, busy = false;
    function chosen() { return Array.prototype.filter.call(boxes, function (b) { return b.checked; }).map(function (b) { return b.value; }); }
    function refresh(changed) {
      // Picking a bundle clears what it already includes; picking an included item clears the bundle.
      if (changed && changed.checked) {
        var p = PRODUCTS.find(function (x) { return x.id === changed.value; });
        boxes.forEach(function (b) {
          var q = PRODUCTS.find(function (x) { return x.id === b.value; });
          if (b !== changed && ((p.includes || []).indexOf(b.value) >= 0 || (q.includes || []).indexOf(p.id) >= 0)) b.checked = false;
        });
      }
      var picked = chosen().map(function (id) { return PRODUCTS.find(function (x) { return x.id === id; }); });
      var setup = picked.reduce(function (s, p) { return s + p.setup; }, 0), monthly = picked.reduce(function (s, p) { return s + p.monthly; }, 0);
      document.getElementById('rb-setup').textContent = gbp(setup);
      document.getElementById('rb-monthly').textContent = gbp(monthly);
      pay.disabled = !picked.length || busy;
      pay.textContent = picked.length ? 'Pay ' + gbp(setup + monthly) + ' today' : 'Choose a module to continue';
      requestKey = null; // a new choice is a new purchase
    }
    boxes.forEach(function (b) { b.addEventListener('change', function () { refresh(b); }); });
    document.getElementById('rb-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      var name = document.getElementById('rb-name').value.trim(), business = document.getElementById('rb-business').value.trim();
      var email = document.getElementById('rb-email').value.trim();
      msg.className = 'rb-msg err';
      if (!name || !business || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) { msg.textContent = 'Please add your name, business name and a valid email.'; return; }
      if (!endpoint) { msg.textContent = 'Online purchase is not open yet. Please request a quote instead.'; return; }
      requestKey = requestKey || uuid();
      busy = true; pay.disabled = true; pay.textContent = 'Opening secure checkout…'; msg.textContent = '';
      fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestKey: requestKey, email: email, contactName: name, businessName: business, products: chosen() }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
        .then(function (r) {
          if (r.ok && r.body && /^https:\/\/checkout\.stripe\.com\//.test(r.body.url)) { window.location.assign(r.body.url); return; }
          throw new Error(r.body && r.body.error === 'invalid_selection' ? 'That combination is not available. Please change your choice.'
            : r.body && /not open yet/.test(r.body.error || '') ? 'Online purchase is not open yet. Please request a quote instead.' : 'Checkout could not start. Please try again.');
        })
        .catch(function (err) {
          busy = false; msg.textContent = err && err.message && /combination|not open yet/.test(err.message) ? err.message : 'Checkout could not start. Please try again.';
          refresh();
        });
    });
    refresh();
    return true;
  }

  function returnPage() {
    var title = document.getElementById('rr-title');
    if (!title) return;
    var text = document.getElementById('rr-text'), action = document.getElementById('rr-action');
    var q = new URLSearchParams(window.location.search);
    function show(t, body, href, label) { title.textContent = t; text.textContent = body; if (href) { action.href = href; action.textContent = label; action.hidden = false; } }
    if (q.get('cancelled')) return show('Payment cancelled', 'No money was taken. You can choose again whenever you are ready.', 'rev-buy.html', 'Back to REV modules');
    var session = q.get('session_id') || '';
    if (!/^cs_(test|live)_[A-Za-z0-9_]+$/.test(session) || !endpoint) return show('We could not find that payment', 'If you paid, check your email for your login link, or contact info@revivementors.com.', 'index.html', 'Back to the website');
    var tries = 0;
    (function poll() {
      fetch(endpoint + '?session_id=' + encodeURIComponent(session)).then(function (r) { return r.json(); }).then(function (s) {
        if (s.status === 'provisioned') return show('You are all set', 'Your REV workspace is ready. We have emailed you a link to set your password. Then log in here.', APP, 'Go to REV');
        if (s.status === 'awaiting_payment') return show('Payment being approved', 'Klarna or your bank is confirming the payment. We will email your login link as soon as it is approved.', 'index.html', 'Back to the website');
        if (s.status === 'failed' || s.status === 'expired') return show('Payment not completed', 'No account was created and nothing was charged. Please try again.', 'rev-buy.html', 'Try again');
        if (++tries < 15) return setTimeout(poll, 2000);
        show('Payment received', 'Your workspace is being set up. Your login link will arrive by email in a few minutes.', 'index.html', 'Back to the website');
      }).catch(function () { if (++tries < 15) setTimeout(poll, 2000); else show('Payment received', 'Your login link will arrive by email shortly.', 'index.html', 'Back to the website'); });
    })();
  }

  if (!buyPage()) returnPage();
})();
