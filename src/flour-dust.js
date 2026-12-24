// Flour dust campaign page: one enquiry -> one REV lead, tagged with the campaign and its UTM tags.
(function () {
  const form = document.getElementById('dust-form');
  if (!form) return;
  const q = new URLSearchParams(location.search);
  const tags = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].map(k => q.get(k) ? k.slice(4) + '=' + q.get(k).slice(0, 60) : null).filter(Boolean);
  const tracking = 'Campaign: flour-dust' + (tags.length ? ' (' + tags.join(', ') + ')' : ' (direct)');
  let key = null;
  const v = id => (document.getElementById(id).value || '').trim();
  const err = document.getElementById('err');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    err.textContent = '';
    if (form.website.value) return;
    const email = v('email'), phone = v('phone');
    if (!v('name') || !v('company') || !v('site') || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) { err.textContent = 'Please fill in your name, company, site and a valid email.'; return; }
    if (phone && !/^[0-9 +()-]+$/.test(phone)) { err.textContent = 'Please use digits only for the phone number.'; return; }
    if (!document.getElementById('consent').checked) { err.textContent = 'Please tick the box so we can introduce you to a specialist.'; return; }
    const message = ['[Flour dust referral] ' + tracking, 'Business: ' + v('type') + ', ' + v('staff') + ' people', 'Need: ' + v('need'), 'Site: ' + v('site'), 'Consent to share with one specialist: yes', v('note') ? 'Note: ' + v('note') : null].filter(Boolean).join('\n').slice(0, 2000);
    const btn = document.getElementById('send');
    btn.disabled = true; btn.textContent = 'Sending...';
    try {
      let reference = null;
      const intake = window.REV_WEB_INTAKE;
      try {
        if (!intake || !/^https?:\/\//.test(intake.url || '')) throw new Error('no intake');
        key = key || crypto.randomUUID();
        const enquiry = { name: v('name'), business: v('company'), email, sector: 'other', message };
        if (phone) enquiry.phone = phone;
        const r = await fetch(intake.url.replace(/\/$/, '') + '/rest/v1/rpc/submit_rev_web_enquiry', {
          method: 'POST', headers: { apikey: intake.key, Authorization: 'Bearer ' + intake.key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ p_idempotency_key: key, p_enquiry: enquiry }) });
        const body = await r.json().catch(() => null);
        if (!r.ok || !body || !body.reference) throw new Error('intake failed');
        reference = 'REV-' + String(body.reference).replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase();
      } catch (intakeError) {
        // Backup: keep the enquiry in the website quotes table.
        if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY) throw intakeError;
        const r = await fetch(window.SUPABASE_URL + '/rest/v1/quotes', {
          method: 'POST', headers: { apikey: window.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + window.SUPABASE_ANON_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ full_name: v('name'), business_name: v('company'), email, phone: phone || null, project_type: 'flour-dust-referral', project_details: message }) });
        if (!r.ok) throw new Error('backup failed');
      }
      document.getElementById('fields').style.display = 'none';
      if (reference) document.getElementById('ref').textContent = 'Reference: ' + reference;
      const ok = document.getElementById('ok'); ok.classList.add('on'); ok.focus();
    } catch (_) {
      err.textContent = 'Sorry, that did not send. Please email info@revivementors.com and we will reply the same day.';
      btn.disabled = false; btn.textContent = 'Get my free quote';
    }
  });
})();
