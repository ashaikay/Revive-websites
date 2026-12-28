// Free audit page: save who is asking (REV lead + Telegram alert), then open the calendar.
// A saving problem never blocks the calendar: people can always book.
(() => {
  const form = document.getElementById('book-form')
  const calendar = document.getElementById('book-calendar')
  if (!form || !calendar) return

  const TIMEOUT = 8000
  const result = document.getElementById('result')
  let reference = null
  let bookedSent = false

  async function post(config, path, body) {
    const response = await fetch(config.url.replace(/\/$/, '') + '/rest/v1/' + path, {
      method: 'POST',
      keepalive: true,
      signal: AbortSignal.timeout(TIMEOUT),
      headers: { apikey: config.key, Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error('Save failed')
    return response
  }

  function details() {
    const value = name => form.elements[name].value.trim()
    return { name: value('name'), email: value('email'), business: value('business'), phone: value('phone') }
  }

  async function save(person) {
    const config = window.REV_WEB_INTAKE
    const message = 'Asked for the free Business Growth Audit call.'
    if (config) {
      try {
        const enquiry = { name: person.name, email: person.email, sector: 'other', message }
        if (person.business) enquiry.business = person.business
        if (person.phone) enquiry.phone = person.phone
        const response = await post(config, 'rpc/submit_rev_web_enquiry', { p_idempotency_key: crypto.randomUUID(), p_enquiry: enquiry })
        reference = (await response.json()).reference || null
        if (reference) return
      } catch { /* Use the backup below. */ }
    }
    // Backup: the quotes table, which also sends an alert. Previews have neither, so they save nothing.
    if (!window.SUPABASE_URL || !window.SUPABASE_ANON_KEY) return
    await post({ url: window.SUPABASE_URL, key: window.SUPABASE_ANON_KEY }, 'quotes', {
      full_name: person.name, email: person.email, business_name: person.business || null,
      phone: person.phone || null, project_details: message,
    })
  }

  function openCalendar(person) {
    form.hidden = true
    calendar.hidden = false
    const base = calendar.dataset.url
    if (base) {
      // encodeURIComponent, not URLSearchParams, so a space in the name is not shown as "+".
      const url = `${base}?name=${encodeURIComponent(person.name)}&email=${encodeURIComponent(person.email)}`
      document.getElementById('book-new-tab').href = url
      const widget = document.createElement('div')
      widget.className = 'calendly-inline-widget sv-calendar'
      widget.dataset.url = url
      calendar.append(widget)
      const script = document.createElement('script')
      script.src = 'https://assets.calendly.com/assets/external/widget.js'
      document.body.append(script)
    }
    document.getElementById('book-heading').focus()
  }

  form.addEventListener('submit', async event => {
    event.preventDefault()
    const button = form.querySelector('button[type="submit"]')
    if (button.disabled) return
    button.disabled = true
    button.textContent = 'One moment...'
    const person = details()
    // Honeypot: real visitors never see or fill the "website" field.
    if (!form.elements.website.value) {
      try { await save(person) } catch { /* The calendar still opens. */ }
    }
    openCalendar(person)
  })

  addEventListener('message', event => {
    const frame = calendar.querySelector('.calendly-inline-widget iframe')
    if (!frame || event.origin !== 'https://calendly.com' || event.source !== frame.contentWindow ||
        event.data?.event !== 'calendly.event_scheduled') return
    document.getElementById('book-heading').textContent = 'You’re booked'
    result.textContent = 'Check your email for the details.'
    result.focus()
    if (!reference || bookedSent || !window.REV_WEB_INTAKE) return
    bookedSent = true
    post(window.REV_WEB_INTAKE, 'rpc/submit_rev_web_call_booked', { p_reference: reference }).catch(() => { bookedSent = false })
  })
})()
