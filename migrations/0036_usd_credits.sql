-- Owner decision (10 December 2026): AI credits are US dollars. 1 AI credit = US$1 of AI usage at provider cost, counted
-- in quota units of one millionth (1 credit = 1,000,000 units). Requests are charged their token cost; plan windows (shown
-- to customers only as a percentage) and the Owner allowance are dollar amounts; gift and top-up credits too.
--   * The provider cost currency is fixed to USD (token prices and cost caps are micro-dollars).
--   * credit_topup_settings.credits_per_hkd now holds credit units per HK$1 (for example 128205 = 0.128205 credits),
--     and orders.topup_credits holds credit units. Neither had production values when this was applied.
-- Additive only.
INSERT INTO ai_cost_settings (singleton, currency, updated_by, updated_at) VALUES (1, 'USD', 'owner-decision', unixepoch())
  ON CONFLICT(singleton) DO UPDATE SET currency = 'USD', updated_by = 'owner-decision', updated_at = unixepoch() WHERE currency <> 'USD';
