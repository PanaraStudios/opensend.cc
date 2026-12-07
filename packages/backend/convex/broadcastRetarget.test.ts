/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { api, internal } from "./_generated/api"
import type { Id } from "./_generated/dataModel"
import * as audience from "./audience"
import { FILL_BATCH, FILL_RETRIES } from "./broadcastRetarget"
import { insertRow, patchRow } from "./counts"
import { inboundFixture, WABA_ID } from "./testHelpers/meta.fixture"
import {
  RETARGET_OUTCOMES,
  retargetCounts,
  type RetargetOutcome,
} from "@opensend/core/dashboard/broadcast-retarget"

/* Retargeting a finished broadcast: one outcome's recipients become a
   segment, and a draft of the same message is addressed to it. */

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-11-01T00:00:00Z"))
  vi.stubEnv("SSO_ENCRYPTION_KEY", "test-sso-encryption-key-".repeat(3))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** How each recipient of the fixture's broadcast ended up. */
const RECIPIENTS = [
  { name: "read", status: "read" },
  { name: "played", status: "played" },
  { name: "delivered", status: "delivered" },
  { name: "sent", status: "sent" },
  { name: "failed", status: "failed", failed: true },
  { name: "skipped", skipReason: "unsubscribed" },
] as const
const STILL_FILLING = /still being filled/

/** A WhatsApp broadcast with one recipient per outcome. */
async function setup(status: "sent" | "draft" | "queued" = "sent") {
  const f = await inboundFixture()
  const team = f.owner.team
  await f.t.run(async (ctx) => {
    for (const job of await ctx.db.system
      .query("_scheduled_functions")
      .take(1000))
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id)
    await patchRow(ctx, "channelAccounts", f.account, {
      registeredAt: Date.now(),
    })
  })
  await f.t.mutation(internal.whatsapp.templates.upsertSynced, {
    organizationId: team,
    wabaId: WABA_ID,
    syncedAt: Date.now(),
    templates: [
      {
        id: "1001",
        name: "diwali_offer",
        language: "en_US",
        category: "MARKETING",
        status: "APPROVED",
        parameterFormat: "positional",
        components: [{ type: "BODY", text: "Our Diwali offer is on." }],
      },
    ],
  })
  const templateId = (await f.t.run((ctx) =>
    ctx.db
      .query("templates")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", team))
      .first()
  ))!._id
  const broadcastId = await f.owner.client.mutation(api.broadcasts.create, {
    organizationId: team,
    name: "Diwali offer",
    channel: "whatsapp",
    whatsapp: { accountId: f.account, templateId, variables: {} },
  })
  const addRecipient = (
    name: string,
    index: number,
    recipient: {
      status?: (typeof RECIPIENTS)[number] extends infer R
        ? R extends { status: infer S }
          ? S
          : never
        : never
      skipReason?: "unsubscribed"
      failed?: boolean
    }
  ) =>
    f.t.run(async (ctx) => {
      const contactId = await insertRow(ctx, "contacts", {
        organizationId: team,
        email: `${name}@example.test`,
        phone: `+1555${String(index).padStart(7, "0")}`,
        firstName: name,
        lastName: "Recipient",
        unsubscribed: false,
        properties: {},
        search: name,
        updatedAt: Date.now(),
      })
      await insertRow(ctx, "broadcastRecipients", {
        organizationId: team,
        broadcastId,
        contactId,
        email: `${name}@example.test`,
        displayIdentity: null,
        displayMessageStatus: recipient.status ?? null,
        ...(recipient.skipReason ? { skipReason: recipient.skipReason } : {}),
        settled: true,
        failed: !!recipient.failed,
      })
      return contactId
    })
  const contacts: Record<string, Id<"contacts">> = {}
  for (const [index, recipient] of RECIPIENTS.entries())
    contacts[recipient.name] = await addRecipient(
      recipient.name,
      index,
      recipient
    )
  if (status !== "draft")
    await f.t.run((ctx) =>
      patchRow(ctx, "broadcasts", broadcastId, {
        status,
        generation: 1,
        audienceDone: true,
      })
    )
  const retarget = (outcome: RetargetOutcome) =>
    f.owner.client.mutation(api.broadcastRetarget.retarget, {
      id: broadcastId,
      outcome,
    })
  const segment = (id: Id<"segments">) =>
    f.t.run((ctx) => ctx.db.get("segments", id))
  const memberIds = async (segmentId: Id<"segments">) =>
    (
      await f.t.run((ctx) =>
        ctx.db
          .query("segmentMembers")
          .withIndex("by_segmentId", (q) => q.eq("segmentId", segmentId))
          .collect()
      )
    ).map((row) => row.contactId)
  /** The names of the fixture's recipients now in a segment. */
  const members = async (segmentId: Id<"segments">) => {
    const ids = await memberIds(segmentId)
    return RECIPIENTS.map((recipient) => recipient.name).filter((name) =>
      ids.includes(contacts[name])
    )
  }
  /** `count` more recipients whose message failed. */
  const addFailed = async (count: number) => {
    for (let index = 0; index < count; index++)
      await addRecipient(`bulk-${index}`, 100 + index, {
        status: "failed",
        failed: true,
      })
  }
  const filled = () => f.t.finishAllScheduledFunctions(vi.runAllTimers)
  /** Runs the one step that is due, and not the check that follows it. */
  const step = async () => {
    vi.advanceTimersByTime(1)
    await f.t.finishInProgressScheduledFunctions()
  }
  const pending = (name: string) =>
    f.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").take(1000)).filter(
        (job) => job.state.kind === "pending" && job.name.endsWith(name)
      )
    )
  const send = (id: Id<"broadcasts">) =>
    f.owner.client.mutation(api.broadcasts.send, { id })
  return {
    ...f,
    team,
    templateId,
    broadcastId,
    contacts,
    retarget,
    segment,
    memberIds,
    members,
    addFailed,
    filled,
    step,
    pending,
    send,
  }
}

test("an outcome's recipients become a segment, with a draft of the same message for it", async () => {
  const f = await setup()
  const made = await f.retarget("unread")
  expect(await f.segment(made.segmentId)).toMatchObject({
    name: "Diwali offer – Delivered, not read",
    filling: true,
  })
  expect(
    await f.t.run((ctx) => ctx.db.get("broadcasts", made.broadcastId))
  ).toMatchObject({
    name: "Diwali offer – Delivered, not read",
    status: "draft",
    channel: "whatsapp",
    segmentId: made.segmentId,
    whatsapp: { accountId: f.account, templateId: f.templateId, variables: {} },
  })
  expect(
    await f.owner.client.query(api.segments.get, { id: made.segmentId })
  ).toMatchObject({ filling: true, memberCount: 0 })
  await f.filled()
  expect(await f.members(made.segmentId)).toEqual(["delivered"])
  const after = await f.owner.client.query(api.segments.get, {
    id: made.segmentId,
  })
  expect(after).toMatchObject({ memberCount: 1 })
  expect(after).not.toHaveProperty("filling")
  // The source broadcast is untouched.
  expect(
    await f.t.run((ctx) => ctx.db.get("broadcasts", f.broadcastId))
  ).toMatchObject({ status: "sent", segmentId: null })
})

test("the draft cannot be sent or scheduled until every recipient is copied in", async () => {
  const f = await setup()
  const made = await f.retarget("sent")
  await expect(f.send(made.broadcastId)).rejects.toThrow(STILL_FILLING)
  await expect(
    f.owner.client.mutation(api.broadcasts.send, {
      id: made.broadcastId,
      scheduledAt: Date.now() + 3600_000,
    })
  ).rejects.toThrow(STILL_FILLING)
  // Nor can any other broadcast to that segment.
  const other = await f.owner.client.mutation(api.broadcasts.duplicate, {
    id: made.broadcastId,
  })
  await expect(f.send(other)).rejects.toThrow(STILL_FILLING)
  expect(
    await f.t.run((ctx) => ctx.db.get("broadcasts", made.broadcastId))
  ).toMatchObject({ status: "draft" })
  await f.filled()
  await f.send(made.broadcastId)
  expect(
    await f.t.run((ctx) => ctx.db.get("broadcasts", made.broadcastId))
  ).toMatchObject({ status: "queued" })
})

test("each outcome names the recipients the report counts under it", async () => {
  const f = await setup()
  const expected: Record<RetargetOutcome, string[]> = {
    failed: ["failed"],
    skipped: ["skipped"],
    undelivered: ["sent"],
    unread: ["delivered"],
    sent: ["read", "played", "delivered", "sent"],
    delivered: ["read", "played", "delivered"],
    read: ["read", "played"],
  }
  const counts = retargetCounts({
    sent: 4,
    delivered: 3,
    read: 2,
    failed: 1,
    skipped: 1,
  })
  for (const outcome of RETARGET_OUTCOMES) {
    const made = await f.retarget(outcome)
    await f.filled()
    const names = await f.members(made.segmentId)
    expect([outcome, names]).toEqual([outcome, expected[outcome]])
    expect(counts[outcome]).toBe(names.length)
  }
})

test("a large broadcast is copied a batch a step", async () => {
  const f = await setup()
  await f.addFailed(FILL_BATCH * 2 + 20)
  const steps = vi.spyOn(audience, "setMembership")
  const made = await f.retarget("failed")
  // The first step alone copies at most one batch and hands on.
  await f.step()
  expect(await f.pending("fill")).toHaveLength(1)
  const first = (await f.memberIds(made.segmentId)).length
  expect(first).toBeGreaterThan(0)
  expect(first).toBeLessThanOrEqual(FILL_BATCH)
  expect((await f.segment(made.segmentId))?.filling).toBe(true)
  await f.filled()
  expect(await f.memberIds(made.segmentId)).toHaveLength(FILL_BATCH * 2 + 21)
  expect(steps).toHaveBeenCalledTimes(FILL_BATCH * 2 + 21)
  expect((await f.segment(made.segmentId))?.filling).toBeUndefined()
  expect(await f.pending("fill")).toEqual([])
})

test("a broadcast that has not gone out cannot be retargeted", async () => {
  const f = await setup("draft")
  await expect(f.retarget("failed")).rejects.toThrow(
    "once all its messages have gone out"
  )
})

test("a broadcast still waiting on receipts can be, as its messages are out", async () => {
  const f = await setup("queued")
  const made = await f.retarget("sent")
  await f.filled()
  expect(await f.members(made.segmentId)).toHaveLength(4)
})

test("an email broadcast, or one whose recipients are no longer kept, cannot be", async () => {
  const f = await setup()
  const email = await f.owner.client.mutation(api.broadcasts.create, {
    organizationId: f.team,
    name: "Newsletter",
  })
  await f.t.run((ctx) => patchRow(ctx, "broadcasts", email, { status: "sent" }))
  await expect(
    f.owner.client.mutation(api.broadcastRetarget.retarget, {
      id: email,
      outcome: "sent",
    })
  ).rejects.toThrow("Email broadcasts cannot be retargeted")
  await f.t.run((ctx) =>
    patchRow(ctx, "broadcasts", f.broadcastId, {
      retainedWhatsAppStats: {
        recipients: 5,
        sent: 4,
        delivered: 3,
        read: 2,
        failed: 1,
        skipped: 1,
      },
    })
  )
  await expect(f.retarget("sent")).rejects.toThrow("no longer kept")
  expect(
    await f.t.run((ctx) => ctx.db.query("segments").collect())
  ).toHaveLength(0)
})

test("another team cannot retarget the broadcast", async () => {
  const f = await setup()
  await expect(
    f.outsider.client.mutation(api.broadcastRetarget.retarget, {
      id: f.broadcastId,
      outcome: "sent",
    })
  ).rejects.toThrow()
  expect(
    await f.t.run((ctx) => ctx.db.query("segments").collect())
  ).toHaveLength(0)
})

test("the draft starts without a message when the template is gone", async () => {
  const f = await setup()
  await f.t.run((ctx) => ctx.db.delete("templates", f.templateId))
  const made = await f.retarget("failed")
  const draft = await f.t.run((ctx) =>
    ctx.db.get("broadcasts", made.broadcastId)
  )
  expect(draft).toMatchObject({ status: "draft", segmentId: made.segmentId })
  expect(draft?.whatsapp).toBeUndefined()
})

test("deleting the segment mid-fill stops the copy", async () => {
  const f = await setup()
  await f.addFailed(FILL_BATCH + 10)
  const made = await f.retarget("failed")
  await f.step()
  expect((await f.memberIds(made.segmentId)).length).toBeGreaterThan(0)
  await f.owner.client.mutation(api.segments.remove, { id: made.segmentId })
  const copies = vi.spyOn(audience, "setMembership")
  await f.filled()
  expect(copies).not.toHaveBeenCalled()
  expect(await f.memberIds(made.segmentId)).toEqual([])
  expect(await f.pending("fill")).toEqual([])
  expect(await f.pending("watchFill")).toEqual([])
  // The draft is left, aimed at a segment that is gone.
  await expect(f.send(made.broadcastId)).rejects.toThrow("Segment not found")
})

test("deleting the team mid-fill stops the copy", async () => {
  const f = await setup()
  await f.addFailed(FILL_BATCH + 10)
  const made = await f.retarget("failed")
  await f.step()
  const copied = (await f.memberIds(made.segmentId)).length
  expect(copied).toBeGreaterThan(0)
  await f.t.run((ctx) => ctx.db.insert("teamRetirements", { teamId: f.team }))
  const copies = vi.spyOn(audience, "setMembership")
  for (const name of ["fill", "watchFill"])
    for (const job of await f.pending(name))
      await f.t.mutation(
        name === "fill"
          ? internal.broadcastRetarget.fill
          : internal.broadcastRetarget.watchFill,
        job.args[0] as never
      )
  expect(copies).not.toHaveBeenCalled()
  expect(await f.memberIds(made.segmentId)).toHaveLength(copied)
})

test("a step that fails is tried again from where it started", async () => {
  const f = await setup()
  await f.addFailed(FILL_BATCH + 10)
  const real = audience.setMembership
  const copied: Id<"contacts">[] = []
  vi.spyOn(audience, "setMembership").mockImplementation(
    async (ctx, contact, ...rest) => {
      copied.push(contact._id)
      // The second step fails once, part of the way through.
      if (copied.length === FILL_BATCH + 5) throw new Error("Step failed")
      return real(ctx, contact, ...rest)
    }
  )
  const made = await f.retarget("failed")
  await f.filled()
  const ids = await f.memberIds(made.segmentId)
  expect(ids).toHaveLength(FILL_BATCH + 11)
  expect(new Set(ids).size).toBe(ids.length)
  const times = (id: Id<"contacts">) =>
    copied.filter((other) => other === id).length
  // The step that failed rolled back and ran again; the one before did not.
  expect(times(copied[FILL_BATCH + 4])).toBe(2)
  expect(times(copied[0])).toBe(1)
  expect((await f.segment(made.segmentId))?.filling).toBeUndefined()
})

test("a step that keeps failing stops, and the segment stays unsendable", async () => {
  const f = await setup()
  const copies = vi
    .spyOn(audience, "setMembership")
    .mockRejectedValue(new Error("Step failed"))
  const logged = vi.spyOn(console, "error").mockImplementation(() => {})
  const made = await f.retarget("failed")
  await f.filled()
  expect(copies).toHaveBeenCalledTimes(FILL_RETRIES + 1)
  expect(logged).toHaveBeenCalledWith(expect.stringContaining("Step failed"))
  expect(await f.memberIds(made.segmentId)).toEqual([])
  expect((await f.segment(made.segmentId))?.filling).toBe(true)
  expect(await f.pending("fill")).toEqual([])
  await expect(f.send(made.broadcastId)).rejects.toThrow(STILL_FILLING)
})

test("a step that never ran is started again by its check", async () => {
  const f = await setup()
  const made = await f.retarget("sent")
  const [job] = await f.pending("fill")
  await f.t.run((ctx) => ctx.scheduler.cancel(job._id))
  await f.filled()
  expect(await f.members(made.segmentId)).toHaveLength(4)
  expect((await f.segment(made.segmentId))?.filling).toBeUndefined()
})
