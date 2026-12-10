const stripeOrigin = 'https://api.stripe.com';
const version = '2026-11-18.endive';
const sessionId = /^cs_[A-Za-z0-9_]{1,125}$/;

export function stripeClient(env) {
  const account = env.STRIPE_ACCOUNT_ID;
  const mode = env.STRIPE_WEBHOOK_MODE;
  const key = env.STRIPE_SECRET_KEY;
  if (!/^acct_[A-Za-z0-9]+$/.test(account ?? '') || !['live','test'].includes(mode)
      || typeof key !== 'string' || !new RegExp(`^[rs]k_${mode}_[A-Za-z0-9_]+$`).test(key)) return null;
  async function send(path, form, idempotency) {
    const response = await fetch(stripeOrigin + '/v1/' + path, {
      method: form ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + key, 'Stripe-Version': version,
        ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) },
      body: form ? new URLSearchParams(form) : undefined,
      // 'manual' (not 'error', which workerd rejects without the fetch_redirect_error flag): a redirect is non-OK and throws below.
      redirect: 'manual', signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error('Stripe provider request failed');
    return response.json();
  }
  let confirmed;
  async function confirmAccount() {
    confirmed ??= send('account').then(result => {
      if (result.id !== account) throw new Error('Unexpected Stripe account');
    });
    return confirmed;
  }
  return {
    async createPortalSession(customer, configuration, returnUrl) {
      await confirmAccount();
      return send('billing_portal/sessions', { customer, configuration, return_url: returnUrl });
    },
    async createCustomer(id) {
      await confirmAccount();
      // Parameters never change for an ID, so a retry with the same idempotency key is safe (the email is set separately).
      return send('customers', { 'metadata[aryuki_service]': 'billing', 'metadata[aryuki_customer_id]': id }, 'aryuki-customer-v1-' + id);
    },
    async findCustomer(id) {
      // After Stripe's 24-hour idempotency window: look the customer up by Billing's account ID instead.
      await confirmAccount();
      const query = `metadata['aryuki_customer_id']:'${String(id).replace(/[^A-Za-z0-9-]/g, '')}'`;
      const list = await send('customers/search?' + new URLSearchParams({ query, limit: '2' }));
      if (!Array.isArray(list.data) || list.data.length > 1) throw new Error('Ambiguous customer search');
      return list.data[0] ?? null;
    },
    async createSession(order, publicOrigin) {
      await confirmAccount();
      if (order.order_kind === 'subscription') {
        return send('checkout/sessions', {
          mode: 'subscription', customer: order.stripe_customer_id, client_reference_id: order.order_id,
          'line_items[0][price]': order.stripe_price_id, 'line_items[0][quantity]': String(order.quantity),
          'metadata[aryuki_service]': 'billing', 'metadata[aryuki_order_id]': order.order_id,
          'subscription_data[metadata][aryuki_service]': 'billing', 'subscription_data[metadata][aryuki_order_id]': order.order_id,
          'subscription_data[metadata][aryuki_plan_id]': order.plan_id,
          success_url: publicOrigin + '/user/' + encodeURIComponent(order.user_uuid) + '/transactions?checkout=done&order=' + order.order_id, cancel_url: publicOrigin + '/store?checkout=canceled',
        }, 'aryuki-subscription-checkout-v1-' + order.order_id);
      }
      // A credit top-up has no stored price: Stripe gets one for this session on the top-up product (kept in stripe_price_id).
      const line = order.topup_credits ? {
        'line_items[0][price_data][currency]': order.currency, 'line_items[0][price_data][unit_amount]': String(order.unit_amount),
        'line_items[0][price_data][product]': order.stripe_price_id,
      } : { 'line_items[0][price]': order.stripe_price_id };
      return send('checkout/sessions', {
        mode: 'payment', customer: order.stripe_customer_id, client_reference_id: order.order_id,
        ...line, 'line_items[0][quantity]': String(order.quantity),
        'metadata[aryuki_service]': 'billing', 'metadata[aryuki_order_id]': order.order_id,
        'payment_intent_data[metadata][aryuki_service]': 'billing', 'payment_intent_data[metadata][aryuki_order_id]': order.order_id,
        'adaptive_pricing[enabled]': 'false',
        success_url: publicOrigin + '/user/' + encodeURIComponent(order.user_uuid) + '/transactions?checkout=done&order=' + order.order_id, cancel_url: publicOrigin + '/store?checkout=canceled',
      }, 'aryuki-checkout-v1-' + order.order_id);
    },
    async getSession(id) {
      if (!sessionId.test(id ?? '')) throw new Error('Invalid Checkout session ID');
      await confirmAccount();
      return send('checkout/sessions/' + id + '?expand%5B%5D=line_items');
    },
    async findCheckoutSession(order) {
      if (!/^cus_[A-Za-z0-9_]+$/.test(order.stripe_customer_id ?? '')) throw new Error('Invalid Stripe customer');
      await confirmAccount();
      let cursor;
      let match;
      for (let page=0;page<5;page++) {
        const query=new URLSearchParams({customer:order.stripe_customer_id,limit:'100',
          'created[gte]':String(Math.max(0,order.created_at-60)),...(cursor?{starting_after:cursor}:{})});
        const list=await send('checkout/sessions?'+query);
        if (!Array.isArray(list.data)) throw new Error('Unexpected Checkout list');
        for (const item of list.data) {
          if (item.client_reference_id!==order.order_id || item.metadata?.aryuki_order_id!==order.order_id
              || item.metadata?.aryuki_service!=='billing') continue;
          if (match) throw new Error('Multiple matching Checkout sessions');
          match=item;
        }
        if (!list.has_more) return match;
        cursor=list.data.at(-1)?.id;
        if (!sessionId.test(cursor??'')) throw new Error('Unexpected Checkout cursor');
      }
      throw new Error('Checkout list incomplete');
    },
    async getRefund(id) {
      if (!/^re_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid refund ID');
      await confirmAccount();
      return send('refunds/' + id);
    },
    async createRefund(intent,amount,operation) {
      if (!/^pi_[A-Za-z0-9_]{1,125}$/.test(intent ?? '')) throw new Error('Invalid PaymentIntent');
      await confirmAccount();
      return send('refunds',{payment_intent:intent,amount:String(amount),'metadata[aryuki_refund_operation]':operation},
        'aryuki-refund-v1-'+operation);
    },
    async findRefund(intent,operation) {
      if (!/^pi_[A-Za-z0-9_]{1,125}$/.test(intent ?? '')) throw new Error('Invalid PaymentIntent');
      await confirmAccount();
      let cursor;
      let match;
      for (let page=0; page<5; page++) {
        const query=new URLSearchParams({payment_intent:intent,limit:'100',...(cursor?{starting_after:cursor}:{})});
        const result=await send('refunds?'+query);
        if (!Array.isArray(result.data)) throw new Error('Unexpected refund list');
        for (const refund of result.data) {
          if (refund.metadata?.aryuki_refund_operation!==operation) continue;
          if (match) throw new Error('Multiple matching refunds');
          match=refund;
        }
        if (!result.has_more) return match;
        cursor=result.data.at(-1)?.id;
        if (!/^re_[A-Za-z0-9_]{1,125}$/.test(cursor??'')) throw new Error('Unexpected refund cursor');
      }
      throw new Error('Refund list incomplete');
    },
    async getDispute(id) {
      if (!/^du_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid dispute ID');
      await confirmAccount();
      return send('disputes/' + id);
    },
    async getPaymentIntent(id) {
      if (!/^pi_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid payment intent ID');
      await confirmAccount();
      return send('payment_intents/' + id);
    },
    async updateCustomerEmail(id, email) {
      if (!/^cus_[A-Za-z0-9_]+$/.test(id ?? '') || typeof email !== 'string') throw new Error('Invalid customer update');
      await confirmAccount();
      return send('customers/' + id, { email });
    },
    async getCharge(id) {
      if (!/^ch_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid charge ID');
      await confirmAccount();
      return send('charges/' + id);
    },
    async createProduct(productId, generation, name) {
      await confirmAccount();
      return send('products', { name, 'metadata[aryuki_service]': 'billing', 'metadata[aryuki_product_id]': productId,
        'metadata[aryuki_generation]': String(generation) }, `aryuki-product-v1-${productId}-${generation}`);
    },
    async findProduct(productId, generation) {
      await confirmAccount();
      const query = new URLSearchParams({ query: `metadata['aryuki_product_id']:'${productId}' AND metadata['aryuki_generation']:'${generation}'`, limit: '10' });
      const result = await send('products/search?' + query);
      if (!Array.isArray(result.data)) throw new Error('Unexpected product search');
      const matches = result.data.filter(item => item.metadata?.aryuki_service === 'billing');
      if (matches.length > 1) throw new Error('Multiple matching products');
      return matches[0] ?? null;
    },
    async createPrice(stripeProduct, productId, generation, priceVersion, currency, amount, taxBehavior) {
      if (!/^prod_[A-Za-z0-9_]{1,125}$/.test(stripeProduct ?? '')) throw new Error('Invalid Stripe product');
      await confirmAccount();
      return send('prices', { product: stripeProduct, currency, unit_amount: String(amount),
        ...(taxBehavior !== 'unspecified' ? { tax_behavior: taxBehavior } : {}),
        'metadata[aryuki_service]': 'billing', 'metadata[aryuki_product_id]': productId,
        'metadata[aryuki_generation]': String(generation), 'metadata[aryuki_price_version]': String(priceVersion) },
        `aryuki-price-v1-${productId}-${generation}-${priceVersion}`);
    },
    async createRecurringPrice(stripeProduct, productId, generation, priceCode, priceVersion, interval, currency, amount, taxBehavior) {
      if (!/^prod_[A-Za-z0-9_]{1,125}$/.test(stripeProduct ?? '') || !['month','year'].includes(interval)) throw new Error('Invalid recurring price');
      await confirmAccount();
      return send('prices', { product: stripeProduct, currency, unit_amount: String(amount), 'recurring[interval]': interval,
        ...(taxBehavior !== 'unspecified' ? { tax_behavior: taxBehavior } : {}),
        'metadata[aryuki_service]': 'billing', 'metadata[aryuki_product_id]': productId, 'metadata[aryuki_generation]': String(generation),
        'metadata[aryuki_price_code]': priceCode, 'metadata[aryuki_price_version]': String(priceVersion) },
        `aryuki-recurring-price-v1-${priceCode}-${priceVersion}`);
    },
    async getSubscription(id) {
      if (!/^sub_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid subscription ID');
      await confirmAccount();
      return send('subscriptions/' + id);
    },
    /**
     * Moves a subscription to another price. prorate: Stripe invoices the difference now and the change applies only
     * if that invoice is paid (payment_behavior pending_if_incomplete); otherwise the new price starts at renewal.
     */
    async changeSubscriptionPrice(subscriptionId, itemId, priceId, prorate, operation) {
      if (!/^sub_[A-Za-z0-9_]{1,125}$/.test(subscriptionId ?? '') || !/^si_[A-Za-z0-9_]{1,125}$/.test(itemId ?? '') || !/^price_[A-Za-z0-9_]{1,125}$/.test(priceId ?? '')) throw new Error('Invalid subscription change');
      await confirmAccount();
      return send('subscriptions/' + subscriptionId, { 'items[0][id]': itemId, 'items[0][price]': priceId,
        proration_behavior: prorate ? 'always_invoice' : 'none', ...(prorate ? { payment_behavior: 'pending_if_incomplete' } : {}) },
        'aryuki-subscription-change-v1-' + operation);
    },
    async getInvoice(id) {
      if (!/^in_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid invoice ID');
      await confirmAccount();
      return send('invoices/' + id);
    },
    async listProductPrices(stripeProduct) {
      if (!/^prod_[A-Za-z0-9_]{1,125}$/.test(stripeProduct ?? '')) throw new Error('Invalid Stripe product');
      await confirmAccount();
      const result = await send('prices?' + new URLSearchParams({ product: stripeProduct, limit: '100' }));
      if (!Array.isArray(result.data) || result.has_more) throw new Error('Unexpected price list');
      return result.data;
    },
    async archivePrice(id) {
      if (!/^price_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid Stripe price');
      await confirmAccount();
      return send('prices/' + id, { active: 'false' });
    },
    async archiveProduct(id) {
      if (!/^prod_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid Stripe product');
      await confirmAccount();
      return send('products/' + id, { active: 'false' });
    },
    async reactivateProduct(id) {
      if (!/^prod_[A-Za-z0-9_]{1,125}$/.test(id ?? '')) throw new Error('Invalid Stripe product');
      await confirmAccount();
      return send('products/' + id, { active: 'true' });
    },
    async expireSession(id) {
      if (!sessionId.test(id ?? '')) throw new Error('Invalid Checkout session ID');
      await confirmAccount();
      return send('checkout/sessions/' + id + '/expire', {}, 'aryuki-expire-v1-' + id);
    },
  };
}
