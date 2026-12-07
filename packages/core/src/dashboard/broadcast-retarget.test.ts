import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  RETARGET_OUTCOMES,
  canRetarget,
  recipientHasOutcome,
  retargetCounts,
  retargetName,
  type RetargetOutcome,
  type RetargetRecipient,
} from "./broadcast-retarget"

const RECIPIENTS: Record<string, RetargetRecipient> = {
  read: { failed: false, status: "read" },
  played: { failed: false, status: "played" },
  delivered: { failed: false, status: "delivered" },
  sent: { failed: false, status: "sent" },
  queued: { failed: false, status: "queued" },
  failed: { failed: true, status: "failed" },
  unsent: { failed: true },
  skipped: { failed: false, skipReason: "unsubscribed" },
}

describe("recipientHasOutcome", () => {
  it("names the recipients the report counts under each outcome", () => {
    const expected: Record<RetargetOutcome, string[]> = {
      failed: ["failed", "unsent"],
      skipped: ["skipped"],
      undelivered: ["sent"],
      unread: ["delivered"],
      sent: ["read", "played", "delivered", "sent"],
      delivered: ["read", "played", "delivered"],
      read: ["read", "played"],
    }
    for (const outcome of RETARGET_OUTCOMES)
      assert.deepEqual(
        Object.keys(RECIPIENTS).filter((name) =>
          recipientHasOutcome(RECIPIENTS[name], outcome)
        ),
        expected[outcome],
        outcome
      )
  })
})

describe("retargetCounts", () => {
  it("derives the two in-between outcomes from the report's stats", () => {
    assert.deepEqual(
      retargetCounts({
        sent: 10,
        delivered: 7,
        read: 3,
        failed: 2,
        skipped: 1,
      }),
      {
        failed: 2,
        skipped: 1,
        undelivered: 3,
        unread: 4,
        sent: 10,
        delivered: 7,
        read: 3,
      }
    )
  })
})

describe("canRetarget", () => {
  it("takes a channel broadcast whose messages have all gone out", () => {
    const whatsapp = { channel: "whatsapp" as const }
    assert.equal(canRetarget({ ...whatsapp, status: "sent" }), true)
    assert.equal(canRetarget({ ...whatsapp, status: "failed" }), true)
    assert.equal(
      canRetarget({ ...whatsapp, status: "queued", delivering: true }),
      true
    )
    assert.equal(canRetarget({ channel: "instagram", status: "sent" }), true)
    assert.equal(canRetarget({ ...whatsapp, status: "queued" }), false)
    assert.equal(canRetarget({ ...whatsapp, status: "draft" }), false)
    assert.equal(canRetarget({ ...whatsapp, status: "scheduled" }), false)
    assert.equal(canRetarget({ ...whatsapp, status: "canceled" }), false)
  })

  it("leaves out email and broadcasts whose recipients were removed", () => {
    assert.equal(canRetarget({ channel: "email", status: "sent" }), false)
    assert.equal(canRetarget({ status: "sent" }), false)
    assert.equal(
      canRetarget({
        channel: "whatsapp",
        status: "sent",
        recipientsRemoved: true,
      }),
      false
    )
  })
})

describe("retargetName", () => {
  it("names the outcome, within a segment name's 200 characters", () => {
    assert.equal(
      retargetName(" Diwali offer ", "unread"),
      "Diwali offer – Delivered, not read"
    )
    assert.equal(retargetName("", "failed"), "Untitled – Failed")
    assert.ok(retargetName("x".repeat(500), "undelivered").length <= 200)
  })
})
