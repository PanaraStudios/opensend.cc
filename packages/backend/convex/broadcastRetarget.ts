import { ConvexError, v } from "convex/values"
import { internal } from "./_generated/api"
import type { Doc, Id } from "./_generated/dataModel"
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "./_generated/server"
import { requireTeam } from "./access"
import { setMembership } from "./audience"
import { broadcastDelivering, insertBroadcast } from "./broadcasts"
import { recipientMessageStatuses } from "./broadcastReadModel"
import { STEP_LIMITS, WATCH_MS, hasRoom } from "./broadcastSend"
import { patchRow } from "./counts"
import { createSegment } from "./segments"
import { retirement } from "./teamLifecycle"
import { rowChannel } from "@opensend/core/channels"
import {
  RETARGET_OUTCOMES,
  canRetarget,
  recipientHasOutcome,
  retargetName,
  type RetargetOutcome,
} from "@opensend/core/dashboard/broadcast-retarget"

/* Retargeting: the recipients of a finished WhatsApp, Messenger or
   Instagram broadcast that one outcome names (failed, skipped, sent,
   delivered, read, or stopped short of the next step) become a new
   segment, and a draft of the same message is made for it. The segment is
   the outcome as it stood then; receipts that arrive later do not change
   it. Recipients are copied in the background, a batch a step, and the
   segment is marked `filling` until the last one is in: a broadcast to it
   cannot be sent or scheduled before (convex/broadcasts.ts
   `sendBroadcast`). */

/** Recipients one step reads. Each match writes a membership and its
    counts; a step that runs short of its transaction ends early and the
    next one carries on from the recipient it stopped at. */
export const FILL_BATCH = 50
/** Times in a row one step is tried again after failing, each after twice
    the wait of the last (30 seconds to 8 minutes). A fill that still fails
    stops with the segment left marked, so nothing is sent to a part of the
    recipients; retargeting the broadcast again starts a new one. */
export const FILL_RETRIES = 5
const FILL_RETRY_MS = 30_000

export const retargetOutcomeValue = v.union(
  ...RETARGET_OUTCOMES.map((outcome) => v.literal(outcome))
)

/** The same message as `row`, when its sender and template still stand. */
function messageOf(row: Doc<"broadcasts">) {
  return {
    channel: row.channel,
    ...(row.whatsapp ? { whatsapp: row.whatsapp } : {}),
    ...(row.messaging ? { messaging: row.messaging } : {}),
  }
}

/** Makes a segment of a finished broadcast's recipients with one outcome,
    and a draft broadcast of the same message addressed to it. */
export const retarget = mutation({
  args: { id: v.id("broadcasts"), outcome: retargetOutcomeValue },
  returns: v.object({
    broadcastId: v.id("broadcasts"),
    segmentId: v.id("segments"),
  }),
  handler: async (ctx, { id, outcome }) => {
    const row = await ctx.db.get("broadcasts", id)
    if (!row) throw new ConvexError("Broadcast not found")
    const organizationId = row.organizationId
    await requireTeam(ctx, organizationId, "write")
    const channel = rowChannel(row)
    if (channel === "email")
      throw new ConvexError("Email broadcasts cannot be retargeted")
    if (row.retainedWhatsAppStats)
      throw new ConvexError(
        "This broadcast’s recipients are no longer kept, so it cannot be retargeted"
      )
    if (
      !canRetarget({
        channel,
        status: row.status,
        delivering: await broadcastDelivering(ctx, row),
      })
    )
      throw new ConvexError(
        "A broadcast can be retargeted once all its messages have gone out"
      )
    const name = retargetName(row.name, outcome)
    const segmentId = await createSegment(ctx, { organizationId, name })
    await patchRow(ctx, "segments", segmentId, { filling: true })
    let broadcastId
    try {
      broadcastId = await insertBroadcast(ctx, organizationId, {
        ...messageOf(row),
        name,
        segmentId,
      })
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error
      // The sender or template is gone: the draft starts without a message.
      broadcastId = await insertBroadcast(ctx, organizationId, {
        channel: row.channel,
        name,
        segmentId,
      })
    }
    await enqueueFill(ctx, { segmentId, broadcastId: id, outcome, after: null })
    return { broadcastId, segmentId }
  },
})

const step = {
  segmentId: v.id("segments"),
  /** The broadcast whose recipients are copied. */
  broadcastId: v.id("broadcasts"),
  outcome: retargetOutcomeValue,
  /** The contact of the last recipient read; the step starts after it. */
  after: v.union(v.id("contacts"), v.null()),
}
const attempt = { ...step, attempt: v.optional(v.number()) }
type Step = {
  segmentId: Id<"segments">
  broadcastId: Id<"broadcasts">
  outcome: RetargetOutcome
  after: Id<"contacts"> | null
}

/** Schedules a step and the check that it ran (`watchFill`). */
async function enqueueFill(
  ctx: MutationCtx,
  next: Step,
  runAfter = 0,
  attempt = 0
) {
  const args = { ...next, ...(attempt ? { attempt } : {}) }
  const job = await ctx.scheduler.runAfter(
    runAfter,
    internal.broadcastRetarget.fill,
    args
  )
  await ctx.scheduler.runAfter(
    runAfter + WATCH_MS,
    internal.broadcastRetarget.watchFill,
    { ...args, job }
  )
}

/** Tries a failed step again from the recipient it started at, as nothing
    of it was written, or stops once it has failed `FILL_RETRIES` times. */
async function retryFill(
  ctx: MutationCtx,
  { attempt = 0, ...failed }: Step & { attempt?: number },
  reason: string
) {
  if (attempt >= FILL_RETRIES) {
    console.error(
      `Retarget: segment ${failed.segmentId} stopped filling from broadcast ${failed.broadcastId}: ${reason}`
    )
    return
  }
  await enqueueFill(ctx, failed, FILL_RETRY_MS * 2 ** attempt, attempt + 1)
}

/** One step, scheduling the next. The step runs as a capped nested
    mutation, as a send's does (convex/broadcastSend.ts `pump`): one that
    throws or outgrows its caps rolls back alone and is tried again. */
export const fill = internalMutation({
  args: attempt,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const { attempt: _attempt, ...next } = args
    void _attempt
    try {
      await ctx.runMutation(internal.broadcastRetarget.fillStep, next, {
        transactionLimits: STEP_LIMITS,
      })
    } catch (error) {
      await retryFill(
        ctx,
        args,
        error instanceof Error ? error.message : "The step failed"
      )
    }
    return null
  },
})

/** A step that failed outright committed nothing, so it scheduled no next
    step and no retry. The step before it scheduled this check: one that
    failed or was canceled is tried again; one still waiting is checked
    again later. */
export const watchFill = internalMutation({
  args: { ...attempt, job: v.id("_scheduled_functions") },
  returns: v.null(),
  handler: async (ctx, { job, ...args }): Promise<null> => {
    if (!(await filling(ctx, args.segmentId))) return null
    const state = (await ctx.db.system.get("_scheduled_functions", job))?.state
    if (state?.kind === "pending" || state?.kind === "inProgress")
      await ctx.scheduler.runAfter(
        WATCH_MS,
        internal.broadcastRetarget.watchFill,
        { ...args, job }
      )
    else if (state?.kind !== "success")
      await retryFill(ctx, args, "The step did not run")
    return null
  },
})

/** The segment while it is still being filled and its team still stands;
    null once it is filled or deleted, or its team is being deleted. */
async function filling(ctx: MutationCtx, segmentId: Id<"segments">) {
  const segment = await ctx.db.get("segments", segmentId)
  if (!segment?.filling) return null
  return (await retirement(ctx, segment.organizationId)) ? null : segment
}

/** A batch of the source broadcast's recipients into the segment. */
export const fillStep = internalMutation({
  args: step,
  returns: v.null(),
  handler: async (ctx, { segmentId, broadcastId, outcome, after }) => {
    const segment = await filling(ctx, segmentId)
    if (!segment) return null
    const organizationId = segment.organizationId
    const recipients = await ctx.db
      .query("broadcastRecipients")
      .withIndex("by_broadcastId_and_contactId", (q) => {
        const own = q.eq("broadcastId", broadcastId)
        return after ? own.gt("contactId", after) : own
      })
      .take(FILL_BATCH)
    const statuses = recipientMessageStatuses(ctx, organizationId)
    let last = after
    let read = 0
    for (const recipient of recipients) {
      // Always one, so every step moves on.
      if (read > 0 && !(await hasRoom(ctx))) break
      read++
      last = recipient.contactId
      if (recipient.organizationId !== organizationId) continue
      // The row carries its message's status; older rows read the message.
      const status =
        recipient.displayMessageStatus !== undefined
          ? (recipient.displayMessageStatus ?? undefined)
          : await statuses(recipient)
      if (!recipientHasOutcome({ ...recipient, status }, outcome)) continue
      const contact = await ctx.db.get("contacts", recipient.contactId)
      if (contact?.organizationId === organizationId)
        await setMembership(ctx, contact, segmentId, true)
    }
    if (read === recipients.length && recipients.length < FILL_BATCH)
      await patchRow(ctx, "segments", segmentId, { filling: undefined })
    else
      await enqueueFill(ctx, { segmentId, broadcastId, outcome, after: last })
    return null
  },
})
