import assert from "node:assert/strict"
import { test } from "node:test"
import {
  whatsappBillingUrl,
  whatsappManagerUrl,
  whatsappPaymentActivityUrl,
} from "./whatsapp-billing"

test("WhatsApp billing links open the business's billing on this account", () => {
  assert.equal(
    whatsappBillingUrl("111", "222"),
    "https://business.facebook.com/latest/billing_hub/accounts/details/?asset_id=222&business_id=111&placement=whatsapp_ads"
  )
  assert.equal(
    whatsappPaymentActivityUrl("111", "222"),
    "https://business.facebook.com/latest/billing_hub/payment_activity/?asset_id=222&business_id=111&placement=whatsapp_ads"
  )
  assert.equal(
    whatsappManagerUrl("111", "222"),
    "https://business.facebook.com/wa/manage/home/?business_id=111&waba_id=222"
  )
})

test("WhatsApp billing links escape ids instead of trusting them", () => {
  assert.equal(
    whatsappManagerUrl("1&x=2", "2/3"),
    "https://business.facebook.com/wa/manage/home/?business_id=1%26x%3D2&waba_id=2%2F3"
  )
})
