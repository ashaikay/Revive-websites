// Database and Supabase Auth adapters for the REV self-serve purchase.
// `client` is a service-role Supabase client; it is only ever created on the server.
import { InputError } from './revPurchase.mjs';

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
    provision: (purchase, owner) => rpc('rev_purchase_provision', { p_purchase: purchase, p_owner: owner }),
    planInfo: (purchase) => rpc('rev_purchase_plan_info', { p_purchase: purchase }),
    planResult: (purchase, subscription, start, error) => rpc('rev_purchase_plan_result', { p_purchase: purchase,
      p_subscription: subscription, p_start: start, p_error: error }),
    trialConverted: (e) => rpc('rev_purchase_trial_converted', { p_event_id: e.eventId, p_subscription: e.subscription }),
    pause: (e) => rpc('rev_purchase_pause', { p_event_id: e.eventId, p_type: e.type, p_customer: e.customer, p_subscription: e.subscription }),
  };
}

export function makePurchaseAuth(client, appUrl) {
  return {
    async createUser(email, meta) {
      const { data, error } = await client.auth.admin.createUser({ email, email_confirm: true, user_metadata: meta });
      if (error || !data?.user) throw new Error('create_user_failed');
      return data.user.id;
    },
    // Uses the existing "set a new password" email, which rev11 already handles.
    async sendSetPasswordEmail(email) {
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: appUrl });
      if (error) throw new Error('invite_failed');
    },
  };
}
