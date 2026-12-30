// REV self-serve purchase (website side). Prices here are for display only: the server
// recalculates every amount from its own price list before Stripe is called.
(function () {
  var cfg = window.REV_PURCHASE || {};
  var endpoint = cfg.url ? cfg.url.replace(/\/$/, '') + '/functions/v1/' + (cfg.fn || 'rev-purchase-checkout') : '';
  var PRODUCTS = [
    { id: 'suite', name: 'REV Complete Suite', text: 'All REV tools in one workspace, with 300 leads a month.', setup: 499, monthly: 199, tag: 'Best value', includes: ['team', 'scheduling', 'annual_leave', 'crm', 'bookings', 'lead_generation', 'lead_pro', 'lead_taster'] },
    { id: 'team', name: 'Team: Scheduling + Annual Leave', text: 'Rotas, shifts, holidays and absence together.', setup: 129, monthly: 29, tag: 'Popular', includes: ['scheduling', 'annual_leave'] },
    { id: 'scheduling', name: 'Scheduling', text: 'Staff rotas, assignments, availability and planning.', setup: 99, monthly: 22 },
    { id: 'annual_leave', name: 'Annual Leave', text: 'Holiday requests, approvals, allowances and bank holidays.', setup: 49, monthly: 10 },
    { id: 'crm', name: 'CRM', text: 'Customers, enquiries, deals and next steps in one place.', setup: 99, monthly: 19 },
    { id: 'bookings', name: 'Bookings & Reminders', text: 'Appointments, calendar availability and reminders.', setup: 99, monthly: 19 },
    { id: 'lead_taster', name: 'Lead Gen Taster', text: '30 checked leads a month in one town. No setup fee, cancel any time.', setup: 0, monthly: 29, group: 'lead_gen' },
    { id: 'lead_generation', name: 'Lead Gen Starter', text: 'Up to 100 checked business leads a month in one country.', setup: 199, monthly: 79, group: 'lead_gen' },
    { id: 'lead_pro', name: 'Lead Gen Pro', text: '300 leads a month, up to 5 countries, weekly auto-find and follow-up emails.', setup: 299, monthly: 149, group: 'lead_gen', tag: 'Most leads' }
  ];
  var gbp = function (n) { return '£' + n.toLocaleString('en-GB'); };
  var uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };

  // Website work, as priced on the site. 50% deposit today on websites and bigger items; small extras
  // (full: true) are paid in full. Monthly parts start the same day next month.
  var WEB = [
    { id: 'web_starter', name: 'Starter: 2 pages', price: 349 },
    { id: 'web_business', name: 'Business: up to 6 pages', price: 699 },
    { id: 'web_growth', name: 'Growth: up to 12 pages', price: 1299 }
  ];
  var ADDONS = [
    { id: 'logo', name: 'Logo design', price: 49, full: true }, { id: 'flyer', name: 'Flyer design', price: 29, full: true },
    { id: 'business_cards', name: 'Business cards', price: 19, full: true }, { id: 'favicon', name: 'Custom favicon', price: 9, full: true },
    { id: 'brand_pack', name: 'Brand starter pack (logo, flyer, cards, favicon)', price: 89, full: true, excludes: ['logo', 'flyer', 'business_cards', 'favicon'] },
    { id: 'booking', name: 'Booking integration', price: 149 }
  ];
  var SOCIAL = [{ id: '', name: 'No social campaign', price: 0 }, { id: 'social_ad', name: 'One video advert', price: 49, full: true },
    { id: 'social_posts', name: '30 daily image posts', price: 149 }, { id: 'social_reels', name: '30 daily Reels', price: 299 }];
  var CARE = [{ id: 'none', name: 'No care plan', price: 0 }, { id: 'care_starter', name: 'Care Starter', price: 39 },
    { id: 'care_growth', name: 'Care Growth', price: 79 }, { id: 'care_pro', name: 'Care Pro', price: 149 }];
  var due = function (x) { return x.full ? x.price : x.price / 2; };
  // Same rule as the server: the same day next month (the last day in a shorter month).
  var nextMonth = function () { var d = new Date(), t = new Date(d.getFullYear(), d.getMonth() + 1, 1); t.setDate(Math.min(d.getDate(), new Date(d.getFullYear(), d.getMonth() + 2, 0).getDate())); return t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
  var gbp2 = function (n) { return '£' + (Math.round(n * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); };

  function buyPage() {
    var list = document.getElementById('rb-products');
    if (!list) return false;
    var form = document.getElementById('rb-form');
    var step = 1, busy = false, requestKey = null;
    var next = document.getElementById('rb-next'), back = document.getElementById('rb-back'), msg = document.getElementById('rb-msg');
    var find = function (arr, id) { return arr.find(function (x) { return x.id === id; }); };

    PRODUCTS.forEach(function (p) {
      var card = document.createElement('label');
      card.className = 'rb-card';
      card.innerHTML = (p.tag ? '<span class="rb-tag"></span>' : '') + '<h3></h3><p></p><div class="rb-price"></div><input type="checkbox" name="mod">';
      if (p.tag) card.querySelector('.rb-tag').textContent = p.tag;
      card.querySelector('h3').textContent = p.name;
      card.querySelector('p').textContent = p.text;
      card.querySelector('.rb-price').innerHTML = p.trial ? '£0 today <small>then ' + gbp(p.monthly) + '/month from day ' + p.trial + '</small>'
        : p.setup ? gbp(p.setup) + ' setup <small>+ ' + gbp(p.monthly) + '/month</small>' : gbp(p.monthly) + '/month <small>no setup fee</small>';
      var box = card.querySelector('input'); box.value = p.id; box.setAttribute('aria-label', p.name);
      list.appendChild(card);
    });
    function opts(el, items, type, name, label) {
      items.forEach(function (it, i) {
        var row = document.createElement('label'); row.className = 'rb-opt';
        row.innerHTML = '<input><span></span><b></b>';
        var input = row.querySelector('input'); input.type = type; input.name = name; input.value = it.id;
        if (type === 'radio' && i === 0) input.checked = input.defaultChecked = true;
        row.querySelector('span').textContent = it.name;
        row.querySelector('b').textContent = it.price ? label(it.price) : '';
        document.getElementById(el).appendChild(row);
      });
    }
    var noWeb = { id: '', name: 'No website', price: 0 };
    opts('rb-web', [noWeb].concat(WEB), 'radio', 'web', function (p) { return gbp(p); });
    opts('rb-addons', ADDONS, 'checkbox', 'addon', function (p) { return gbp(p); });
    opts('rb-social', SOCIAL, 'radio', 'social', function (p) { return gbp(p); });
    opts('rb-care', CARE, 'radio', 'care', function (p) { return gbp(p) + '/month'; });

    var q = function (sel) { return Array.prototype.slice.call(form.querySelectorAll(sel)); };
    function state() {
      var mods = q('input[name=mod]:checked').map(function (b) { return find(PRODUCTS, b.value); });
      var web = find(WEB, (form.querySelector('input[name=web]:checked') || {}).value);
      var addons = q('input[name=addon]:checked').map(function (b) { return find(ADDONS, b.value); });
      var social = find(SOCIAL.slice(1), (form.querySelector('input[name=social]:checked') || {}).value);
      var care = web ? find(CARE, (form.querySelector('input[name=care]:checked') || {}).value) : CARE[0];
      var webItems = [web].concat(addons, [social]).filter(Boolean);
      var webTotal = webItems.reduce(function (s, x) { return s + x.price; }, 0);
      var deposit = webItems.reduce(function (s, x) { return s + due(x); }, 0);
      var trial = mods.filter(function (p) { return p.trial; })[0] || null;
      var setup = mods.reduce(function (s, p) { return s + p.setup; }, 0), monthly = mods.reduce(function (s, p) { return s + p.monthly; }, 0);
      return { mods: mods, web: web, addons: addons, social: social, care: care, webItems: webItems, webTotal: webTotal,
        deposit: deposit, setup: setup, monthly: monthly, trial: trial,
        // Matches the server: with a setup fee or deposit today, monthly starts the same day next month; else the first month is paid today.
        today: setup + deposit + (setup + deposit === 0 ? monthly : 0),
        firstMonthly: setup + deposit > 0 ? 30 : 0,
        products: mods.map(function (p) { return p.id; }).concat(webItems.map(function (x) { return x.id; })) };
    }
    function tidy(changed) {
      // The free trial is bought on its own: choosing it clears everything else, and the other way round.
      if (changed && changed.checked) {
        var trialBox = form.querySelector('input[name=mod][value="lead_trial"]');
        if (changed === trialBox) q('input').forEach(function (b) {
          if (b === changed) return;
          if (b.type === 'checkbox') b.checked = false;
          else if (b.type === 'radio') b.checked = b.value === '' || b.value === 'none';
        });
        else if (trialBox && trialBox.checked && changed.value) trialBox.checked = false;
      }
      // Bundles replace what they include; the brand pack replaces single design items; care needs a website.
      if (changed && changed.checked && changed.name === 'mod') {
        var p = find(PRODUCTS, changed.value);
        q('input[name=mod]').forEach(function (b) {
          var o = find(PRODUCTS, b.value);
          if (b !== changed && ((p.includes || []).indexOf(b.value) >= 0 || (o.includes || []).indexOf(p.id) >= 0 || (p.group && o.group === p.group))) b.checked = false;
        });
      }
      if (changed && changed.checked && changed.name === 'addon') {
        var a = find(ADDONS, changed.value);
        q('input[name=addon]').forEach(function (b) {
          var o = find(ADDONS, b.value);
          if (b !== changed && ((a.excludes || []).indexOf(b.value) >= 0 || (o.excludes || []).indexOf(a.id) >= 0)) b.checked = false;
        });
      }
      var hasWeb = !!state().web;
      q('input[name=care]').forEach(function (b) { b.closest('.rb-opt').classList.toggle('off', !hasWeb); if (!hasWeb) b.checked = b.value === 'none'; });
      requestKey = null; // a changed basket is a new purchase
      render();
    }
    // Upsell: at most two helpful offers before payment.
    function offers(s) {
      if (s.trial) return []; // keep the free trial simple
      var out = [], ids = s.mods.map(function (p) { return p.id; });
      var suite = find(PRODUCTS, 'suite'), team = find(PRODUCTS, 'team');
      if (ids.indexOf('scheduling') >= 0 && ids.indexOf('annual_leave') >= 0)
        out.push({ title: 'Switch to the Team bundle and save', text: 'Scheduling + Annual Leave together for ' + gbp(team.setup) + ' setup + ' + gbp(team.monthly) + '/month.', add: function () { check('mod', 'team'); } });
      else if (s.mods.length >= 2 && ids.indexOf('suite') < 0 && s.monthly < suite.monthly + 60)
        out.push({ title: 'Get everything with the Complete Suite', text: 'All REV tools for ' + gbp(suite.setup) + ' setup + ' + gbp(suite.monthly) + '/month' + (s.monthly < suite.monthly ? ', only ' + gbp(suite.monthly - s.monthly) + '/month more.' : '.'), add: function () { check('mod', 'suite'); } });
      if (!s.mods.length && s.web)
        out.push({ title: 'Turn website visitors into customers', text: 'Add REV CRM so every enquiry from your new site lands in one place: ' + gbp(99) + ' setup + ' + gbp(19) + '/month.', add: function () { check('mod', 'crm'); } });
      if (s.mods.length && !s.web)
        out.push({ title: 'Add a professional website', text: 'A 2-page Starter site that links straight into REV. ' + gbp2(174.5) + ' deposit today, the rest on completion.', add: function () { check('web', 'web_starter'); } });
      if (s.web && s.care.id === 'none')
        out.push({ title: 'Keep your site secure and up to date', text: 'Care Growth: hosting checks, updates and small edits for ' + gbp(79) + '/month, first payment one month after you order. Nothing extra today.', add: function () { check('care', 'care_growth'); } });
      return out.slice(0, 2);
    }
    function check(name, id) { var b = form.querySelector('input[name=' + name + '][value="' + id + '"]'); if (b) { b.checked = true; tidy(b); } }
    function render() {
      var s = state();
      Array.prototype.forEach.call(document.querySelectorAll('.rb-steps li'), function (li) { li.classList.toggle('on', Number(li.dataset.s) === step); });
      q('.rb-step').forEach(function (sec) { sec.hidden = Number(sec.dataset.step) !== step; });
      back.hidden = step === 1;
      var empty = !s.products.length;
      if (step < 3) { next.textContent = step === 1 ? (s.mods.length ? 'Next: add a website?' : 'Skip: website only') : (empty ? 'Choose something to continue' : 'Next: review'); next.disabled = step === 2 && empty; }
      else { next.textContent = busy ? 'Opening secure checkout…' : s.trial ? 'Start free trial (card needed)' : 'Pay ' + gbp2(s.today) + ' today'; next.disabled = empty || busy; }
      if (step === 3) {
        var box = document.getElementById('rb-offers'); box.innerHTML = '';
        offers(s).forEach(function (o) {
          var d = document.createElement('div'); d.className = 'rb-offer'; d.innerHTML = '<h3></h3><p></p><button type="button">Add to my order</button>';
          d.querySelector('h3').textContent = o.title; d.querySelector('p').textContent = o.text; d.querySelector('button').onclick = o.add; box.appendChild(d);
        });
        var rows = [];
        var drop = function (name, id) { return function () { var b = form.querySelector('input[name=' + name + '][value="' + id + '"]'); if (b) { b.checked = false; tidy(b); } }; };
        var pick = function (name, id) { return function () { check(name, id); }; };
        s.mods.forEach(function (p) { rows.push([p.name + (p.setup ? ' (setup)' : ' (first month)'), gbp(p.setup || (s.firstMonthly === 0 ? p.monthly : 0)), '', drop('mod', p.id)]); });
        s.webItems.forEach(function (x) { rows.push([x.name + (x.full ? ' (paid in full)' : ' (50% deposit)'), gbp2(due(x)), '',
          x === s.web ? pick('web', '') : x === s.social ? pick('social', '') : drop('addon', x.id)]); });
        rows.push(['Today', gbp2(s.today), 'tot']);
        if (s.monthly) {
          rows.push([(s.firstMonthly ? 'REV monthly, first payment ' : 'Then each month from ') + nextMonth() + ', then monthly until you cancel', gbp(s.monthly) + '/month']);
        }
        if (s.trial) rows.push(['Free trial: card saved today, charged automatically after 9 days unless you cancel. We email you before.', '']);
        if (s.webTotal - s.deposit > 0) rows.push(['Balance on completion', gbp2(s.webTotal - s.deposit)]);
        if (s.care.price) rows.push([s.care.name + ', first payment ' + nextMonth() + ', then monthly until you cancel', gbp(s.care.price) + '/month', '', pick('care', 'none')]);
        document.getElementById('rb-buyer').hidden = !!s.mods.length;
        document.getElementById('rb-buyer-note').hidden = !s.mods.length;
        var t = document.getElementById('rb-sum'); t.innerHTML = '';
        rows.forEach(function (r) {
          var tr = t.insertRow(); if (r[2]) tr.className = r[2];
          var name = tr.insertCell(); name.textContent = r[0];
          if (r[3]) { var x = document.createElement('button'); x.type = 'button'; x.className = 'rb-remove'; x.textContent = 'Remove'; x.setAttribute('aria-label', 'Remove ' + r[0]); x.onclick = r[3]; name.appendChild(document.createTextNode(' ')); name.appendChild(x); }
          tr.insertCell().textContent = r[1];
        });
      }
    }
    form.addEventListener('change', function (e) { if (e.target.name === 'buyer') { requestKey = null; msg.textContent = ''; } else if (e.target.name) tidy(e.target); });
    back.addEventListener('click', function () { if (step > 1) { step--; msg.textContent = ''; render(); window.scrollTo(0, 0); } });
    next.addEventListener('click', function () {
      if (step < 3) { step++; render(); window.scrollTo(0, 0); return; }
      if (busy) return;
      var s = state();
      var name = document.getElementById('rb-name').value.trim(), business = document.getElementById('rb-business').value.trim();
      var email = document.getElementById('rb-email').value.trim();
      msg.className = 'rb-msg err';
      var picked = form.querySelector('input[name=buyer]:checked');
      var buyer = s.mods.length ? 'business' : picked && picked.value;
      if (!buyer) { msg.textContent = 'Please say if you are buying as a business or an individual.'; return; }
      if (!name || !business || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) { msg.textContent = 'Please add your name, business name and a valid email.'; return; }
      if (!endpoint) { msg.textContent = 'Online purchase is not open yet. Please request a quote instead.'; return; }
      requestKey = requestKey || uuid();
      busy = true; msg.textContent = ''; render();
      fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestKey: requestKey, email: email, contactName: name, businessName: business, buyer: buyer, products: s.products, ...(s.care.id !== 'none' ? { carePlan: s.care.id } : {}) }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
        .then(function (r) {
          if (r.ok && r.body && /^https:\/\/checkout\.stripe\.com\//.test(r.body.url)) { window.location.assign(r.body.url); return; }
          throw new Error(r.body && r.body.error === 'invalid_selection' ? 'That combination is not available. Please change your choice.'
            : r.body && /not open yet/.test(r.body.error || '') ? 'Online purchase is not open yet. Please request a quote instead.' : 'Checkout could not start. Please try again.');
        })
        .catch(function (err) {
          busy = false; msg.textContent = err && err.message && /combination|not open yet/.test(err.message) ? err.message : 'Checkout could not start. Please try again.';
          render();
        });
    });
    // Arriving from a "Buy" button on the homepage (rev-buy.html#scheduling) pre-ticks that product.
    // The free trial has ended: old trial links and QR codes open the Taster instead.
    // Every visit starts with an empty basket: browsers otherwise bring back old ticks (e.g. after
    // pressing Back on the Stripe page), which could add something the customer did not choose.
    function fresh() {
      form.reset(); step = 1; busy = false; requestKey = null; msg.textContent = '';
      var wanted = window.location.hash.slice(1).replace(/[^a-z_]/g, '');
      if (wanted === 'lead_trial') wanted = 'lead_taster';
      var pre = wanted && form.querySelector('input[name=mod][value="' + wanted + '"]');
      if (pre) { pre.checked = true; tidy(pre); } else tidy();
      if (wanted === 'website') step = 2; // Coming for a website: skip the software step.
      render();
    }
    fresh();
    window.addEventListener('pageshow', function (e) { if (e.persisted) fresh(); });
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
    // Only say "received" when the server has seen Stripe confirm the payment (status paid or later).
    // If the check keeps failing, or Stripe has not confirmed yet, say so plainly instead.
    var tries = 0, lastStatus = null;
    // A buyer has no password until they use the email, so the steps come before anything else on the page.
    function nextSteps() {
      if (document.getElementById('rr-next')) return;
      var box = document.createElement('div');
      box.id = 'rr-next';
      box.className = 'rb-box rb-next';
      box.innerHTML = '<ol><li><b>Open the email from REV WEB.</b> It goes to the address you paid with. Check spam too.</li>' +
        '<li><b>Press the password button.</b> You choose your own password. Already use REV? Keep your usual one.</li>' +
        '<li><b>REV opens.</b> Next time, sign in with your email and that password.</li></ol>' +
        '<p>No email after a few minutes? <a class="rb-link" href="https://rev11.netlify.app/?new=1">Send it again</a></p>';
      title.insertAdjacentElement('afterend', box);
    }
    // What was paid and what happens next, in the customer's own terms: a small extra paid in full is
    // never called a deposit, and a monthly plan always shows its amount and first date.
    function done(s, ready) {
      var parts = [];
      if (typeof s.paidPence === 'number') {
        parts.push('You paid ' + gbp2(s.paidPence / 100) + ' today.' + (s.balancePence > 0
          ? ' Your website is on a 50% deposit, so the balance of ' + gbp2(s.balancePence / 100) + ' is due when it is finished.' : ''));
      }
      // No link into REV here: whoever is already signed in on this browser would open their own workspace,
      // and a new customer has no password yet. The email's button sets the password and opens REV.
      if (s.hasModules) parts.push(ready ? 'Your REV workspace is ready.'
        : 'Your REV workspace is being set up.');
      var work = s.websiteBuild ? 'your website' : s.designWork ? 'your order' : s.hasWebsite ? 'your order' : '';
      if (work) parts.push('We will be in touch within one working day to start ' + work + '.');
      if (s.monthlyPence > 0 && s.nextMonthly) {
        var d = new Date(s.nextMonthly);
        parts.push('Your monthly payment of ' + gbp2(s.monthlyPence / 100) + ' starts on ' +
          d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/London' }) + ' and is taken automatically until you cancel.');
      }
      if (s.hasModules) nextSteps();
      show(s.hasModules ? 'Payment received. Now check your email' : 'Payment received, thank you', parts.join(' '),
        'index.html', 'Back to the website');
    }
    var unverified = function () {
      show('We could not confirm your payment yet', lastStatus === 'checkout' || lastStatus === 'new'
        ? 'Stripe has not confirmed this payment yet. If you paid, you will get a receipt from Stripe by email. Nothing more is needed from you. If it does not arrive within an hour, email info@revivementors.com.'
        : 'We could not reach our system to check your payment. Please do not pay again. If you paid, you will get a receipt from Stripe by email. If not, email info@revivementors.com.',
        'index.html', 'Back to the website');
    };
    (function poll() {
      fetch(endpoint + '?session_id=' + encodeURIComponent(session)).then(function (r) {
        if (!r.ok) throw new Error('status ' + r.status);
        return r.json();
      }).then(function (s) {
        lastStatus = s && s.status;
        if (s.status === 'provisioned') return done(s, true);
        if (s.status === 'awaiting_payment') return show('Payment being approved', 'Klarna, Billie or your bank is confirming the payment. We will email you as soon as it is approved.', 'index.html', 'Back to the website');
        if (s.status === 'failed' || s.status === 'expired') return show('Payment not completed', 'No account was created and nothing was charged. Please try again.', 'rev-buy.html', 'Try again');
        if (s.status === 'refunded' || s.status === 'cancelled') return show('This order was refunded or cancelled', 'If that is not right, email info@revivementors.com.', 'index.html', 'Back to the website');
        if (++tries < 15) return setTimeout(poll, 2000);
        // Stripe confirmed the payment but the account is still being created.
        if (s.status === 'paid') return done(s, false);
        unverified();
      }).catch(function () { if (++tries < 15) setTimeout(poll, 2000); else unverified(); });
    })();
  }

  if (!buyPage()) returnPage();
})();
