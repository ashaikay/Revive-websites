// Database and Supabase Auth adapters for the REV self-serve purchase.
// `client` is a service-role Supabase client; it is only ever created on the server.
import { InputError } from './revPurchase.mjs';
import { welcomeEmail } from './revWelcomeEmail.mjs';

export function makePurchaseDb(client) {
  const rpc = async (name, args) => {
    const { data, error } = await client.rpc(name, args);
    if (error) { const e = new Error('db_error'); e.code = error.code; throw e; }
    return data;
  };
  return {
    start: (i) => rpc('rev_purchase_start', { p_request_key: i.requestKey, p_email: i.email, p_contact_name: i.contactName,
      p_business_name: i.businessName, p_products: i.products, p_care_plan: i.carePlan ?? 'none' })
      .catch((e) => { if (e.code === '22023') throw new InputError('invalid_selection'); throw e; }),
    bind: (purchase, session, amount) => rpc('rev_purchase_bind_session', { p_purchase: purchase, p_session: session, p_amount: amount }),
    status: (session) => rpc('rev_purchase_status', { p_session: session }),
    applyCheckoutEvent: (e) => rpc('rev_purchase_apply_checkout_event', { p_event_id: e.eventId, p_type: e.type,
      p_session: e.session, p_payment_status: e.paymentStatus, p_amount: e.amount, p_currency: e.currency,
      p_customer: e.customer, p_subscription: e.subscription, p_payment_intent: e.paymentIntent })
      .catch((err) => { if (err.code === 'P0002') return null; throw err; }),
    ownerLookup: (purchase) => rpc('rev_purchase_owner_lookup', { p_purchase: purchase }),
    provision: (purchase, owner) => rpc('rev_purchase_provision', { p_purchase: purchase, p_owner: owner, p_joins: true }),
    planInfo: (purchase) => rpc('rev_purchase_plan_info', { p_purchase: purchase }),
    planResult: (purchase, subscription, start, error) => rpc('rev_purchase_plan_result', { p_purchase: purchase,
      p_subscription: subscription, p_start: start, p_error: error }),
    planEndings: (purchase) => rpc('rev_purchase_plan_endings', { p_purchase: purchase }),
    planEndingResult: (purchase, oldPurchase, error) => rpc('rev_purchase_plan_ending_result', { p_purchase: purchase,
      p_old_purchase: oldPurchase, p_error: error }),
    upgradeOptions: (user, workspace, live) => rpc('rev_workspace_upgrade_options', { p_user: user, p_workspace: workspace, p_live: live }),
    upgradeStart: (i) => rpc('rev_workspace_upgrade_start', { p_request_key: i.requestKey, p_user: i.userId, p_workspace: i.workspaceId,
      p_products: i.products, p_live: i.live })
      .catch((e) => { if (e.code === '22023') throw new InputError('not_available'); if (e.code === '42501') throw new InputError('not_allowed'); throw e; }),
    trialConverted: (e) => rpc('rev_purchase_trial_converted', { p_event_id: e.eventId, p_subscription: e.subscription }),
    pause: (e) => rpc('rev_purchase_pause', { p_event_id: e.eventId, p_type: e.type, p_customer: e.customer, p_subscription: e.subscription }),
  };
}

// mail: { key, from, fetch } for Resend. Without a key, sendWelcome is not offered and the plain
// Supabase "set your password" email is used instead.
export function makePurchaseAuth(client, appUrl, mail = {}) {
  return {
    ...(mail.key ? {
      // Our own welcome email: what was bought, the workspace, the sign-in email, and a one-time link.
      async sendWelcome(details) {
        const { data, error } = await client.auth.admin.generateLink({ type: 'recovery', email: details.email, options: { redirectTo: appUrl } });
        const link = data?.properties?.action_link;
        if (error || !link) throw new Error('welcome_link_failed');
        const msg = welcomeEmail({ ...details, link, appUrl });
        const r = await (mail.fetch ?? fetch)('https://api.resend.com/emails', { method: 'POST',
          headers: { Authorization: `Bearer ${mail.key}`, 'Content-Type': 'application/json', 'Idempotency-Key': `rev-welcome-${details.purchase}` },
          body: JSON.stringify({ from: mail.from, to: [details.email], reply_to: 'info@revivementors.com', subject: msg.subject, html: msg.html, text: msg.text }) });
        if (!r.ok) {
          // Resend's reason (e.g. validation_error: API key is invalid), with any address removed. Never the key.
          const body = await r.json().catch(() => null);
          const why = `${body?.name ?? ''}: ${body?.message ?? ''}`.replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g, '[address]').slice(0, 160);
          throw new Error(`welcome_send_failed_${r.status} ${why}`);
        }
      },
    } : {}),
    async createUser(email, meta) {
      const { data, error } = await client.auth.admin.createUser({ email, email_confirm: true, user_metadata: { ...meta, needs_password: true } });
      if (error || !data?.user) throw new Error('create_user_failed');
      return data.user.id;
    },
    // Uses the existing "set a new password" email, which rev11 already handles.
    async sendSetPasswordEmail(email) {
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: appUrl });
      if (error) {
        // Supabase allows one recovery email per address a minute, and making the welcome link counts as one.
        const e = new Error('invite_failed');
        if (error.status === 429 || error.code === 'over_email_send_rate_limit') e.code = 'rate_limited';
        throw e;
      }
    },
  };
}
