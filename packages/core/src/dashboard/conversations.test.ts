import assert from "node:assert/strict"
import { test } from "node:test"
import {
  canReply,
  canTeammateReply,
  replyHeaders,
  replySender,
  replySubject,
  replyWindow,
  windowLeft,
} from "./conversations"

test("a reply's subject says Re: once", () => {
  assert.equal(replySubject("Order question"), "Re: Order question")
  assert.equal(replySubject("RE: Order question"), "RE: Order question")
  assert.equal(replySubject("  "), "Re: Your message")
  assert.equal(replySubject(undefined), "Re: Your message")
})

test("threading headers answer the bracketed Message-ID", () => {
  const headers = [
    { name: "In-Reply-To", value: "<a@example.com>" },
    { name: "References", value: "<a@example.com>" },
  ]
  assert.deepEqual(replyHeaders("<a@example.com>"), headers)
  assert.deepEqual(replyHeaders("a@example.com"), headers)
  assert.deepEqual(replyHeaders(""), [])
  assert.deepEqual(replyHeaders(undefined), [])
  assert.deepEqual(replyHeaders("bad id\r\nBcc: x"), [])
})

test("free-form replies need an open window, except on email", () => {
  assert.equal(canReply({ channel: "email" }, 10), true)
  assert.equal(canReply({ channel: "whatsapp", windowExpiresAt: 11 }, 10), true)
  assert.equal(
    canReply({ channel: "whatsapp", windowExpiresAt: 10 }, 10),
    false
  )
  assert.equal(canReply({ channel: "whatsapp" }, 10), false)
})

test("the window's time left reads in hours and minutes", () => {
  assert.equal(windowLeft(3 * 3600_000 + 12 * 60_000, 0), "3h 12m")
  assert.equal(windowLeft(30_000, 0), "1m")
  assert.equal(windowLeft(53 * 3600_000 + 60_000, 0), "2d 5h")
  assert.equal(windowLeft(0, 0), null)
  assert.equal(windowLeft(undefined, 0), null)
})

test("Messenger and Instagram stay open to a teammate for 7 days, WhatsApp does not", () => {
  const day = 24 * 3600_000
  // The 24-hour window closed 3 days ago: 4 days after the last message.
  const closed = { windowExpiresAt: day }
  assert.equal(
    canTeammateReply({ channel: "messenger", ...closed }, 4 * day),
    true
  )
  assert.equal(
    canTeammateReply({ channel: "instagram", ...closed }, 4 * day),
    true
  )
  assert.equal(
    canTeammateReply({ channel: "whatsapp", ...closed }, 4 * day),
    false
  )
  // 7 days after the last message: closed everywhere.
  assert.equal(
    canTeammateReply({ channel: "messenger", ...closed }, 7 * day),
    false
  )
  assert.equal(
    canTeammateReply({ channel: "messenger", ...closed }, 7 * day - 1),
    true
  )
  // The customer never wrote: nothing to answer.
  assert.equal(canTeammateReply({ channel: "messenger" }, 4 * day), false)
  // Email has no window.
  assert.equal(canTeammateReply({ channel: "email" }, 4 * day), true)
})

test("the reply window reads open, then human agent on Pages, then closed", () => {
  const day = 24 * 3600_000
  const messenger = { channel: "messenger", windowExpiresAt: day }
  assert.deepEqual(replyWindow(messenger, day - 3600_000), {
    state: "open",
    left: "1h 0m",
  })
  assert.deepEqual(replyWindow(messenger, 4 * day), {
    state: "human_agent",
    left: "3d 0h",
  })
  assert.deepEqual(replyWindow(messenger, 7 * day), {
    state: "closed",
    left: null,
  })
  assert.deepEqual(
    replyWindow({ channel: "whatsapp", windowExpiresAt: day }, 4 * day),
    { state: "closed", left: null }
  )
  assert.deepEqual(replyWindow({ channel: "instagram" }, day), {
    state: "closed",
    left: null,
  })
})

test("a reply goes from the address the email reached, on a sending domain", () => {
  const senders = ["Opensend <hello@mail.example.test>", "hello@other.test"]
  assert.equal(
    replySender(["Support <support@mail.example.test>"], senders),
    "Support <support@mail.example.test>"
  )
  assert.equal(
    replySender(["inbox@unknown.test"], senders),
    "Opensend <hello@mail.example.test>"
  )
  assert.equal(replySender([], []), undefined)
})
