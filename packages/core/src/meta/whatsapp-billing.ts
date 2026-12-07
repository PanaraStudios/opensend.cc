/* Links into Meta for a WhatsApp Business Account, opened from a channel's
   page and its row menu. Meta bills the account for template messages, and
   an admin pays invoices, adds prepaid credit or changes the card there.
   Meta asks for the business sign-in and applies its own permissions.

   These are the addresses Meta Business Suite itself opens; Meta does not
   document them, so they can change without notice. */

const BUSINESS = "https://business.facebook.com"

function link(path: string, params: Record<string, string>) {
  return `${BUSINESS}${path}?${new URLSearchParams(params).toString()}`
}

/** WhatsApp Manager on this account. */
export const whatsappManagerUrl = (businessId: string, wabaId: string) =>
  link("/wa/manage/home/", { business_id: businessId, waba_id: wabaId })

/** The account in Meta's Billing & payments: what is due, pay an invoice,
    add prepaid credit or a card. `asset_id` is the WhatsApp Business
    Account. */
export const whatsappBillingUrl = (businessId: string, wabaId: string) =>
  link("/latest/billing_hub/accounts/details/", {
    asset_id: wabaId,
    business_id: businessId,
    placement: "whatsapp_ads",
  })

/** Payment activity: invoices and charges. */
export const whatsappPaymentActivityUrl = (
  businessId: string,
  wabaId: string
) =>
  link("/latest/billing_hub/payment_activity/", {
    asset_id: wabaId,
    business_id: businessId,
    placement: "whatsapp_ads",
  })
