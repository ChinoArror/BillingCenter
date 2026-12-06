Billing provides a product catalog and documentation. After logging in, users can view their account usage, benefits, orders, and in-app notifications. Published products will appear in the catalog. Payment and billing management features are available based on the activation status of individual products and accounts.

- [Plans, Quotas, Resets, and Storage](/user/docs/usage.html)
- [Purchase, Gift, Refund, and Account Management](/user/docs/payments.html)

## Login and App Benefits

`/` is the public homepage, `/store` is the marketplace. Opening `/user` enters the billing dashboard. Standard accounts access their own `/user/{uuid}`, while users with independent Billing management permissions access `/dash`. Billing automatically renews in the background during active central sessions. After session expiration or revocation, re-login is required.

After logging in, users can browse, mark, and open notification preferences via the top bell icon. AuthCenter and Billing share personal notification and read status. Avatar and display name originate from AuthCenter, and can also be accessed via the account menu for account and security settings.

After App conversion to V2, Billing validates commercial access rights; verified permanent benefits remain active. Existing permission records are preserved. Available purchasable products depend on product and pricing publication status.

## Switching accounts

If you are signed in to more than one Aryuki account, open the avatar menu to switch. Billing reloads with the selected account and shows only that account's usage, orders and notifications. **Add another account** signs in a further account without signing out. **Sign out** leaves only the active account; **Sign out of all accounts** removes every account from this browser.
