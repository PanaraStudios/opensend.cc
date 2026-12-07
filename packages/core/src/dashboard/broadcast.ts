import { pluralize, defaultFromAddress } from "./format"
import type { TemplateInput } from "./template"
import type {
  Broadcast,
  BroadcastStats,
  BroadcastStatus,
  Domain,
  Segment,
} from "./types"

export const BROADCAST_STATUS_ORDER: BroadcastStatus[] = [
  "draft",
  "scheduled",
  "queued",
  "sent",
  "failed",
  "canceled",
]

export type BroadcastEventTab =
  "unsubscribed" | "bounced" | "suppressed" | "complained"

export function emptyBroadcastStats(): BroadcastStats {
  return {
    recipients: 0,
    delivered: 0,
    opened: 0,
    clicked: 0,
    bounced: 0,
    suppressed: 0,
    unsubscribed: 0,
    complained: 0,
  }
}

/** Drafts (and canceled sends, which behave like drafts) open the block
    editor. Everything else opens the report. */
export function isBroadcastDraftLike(status: BroadcastStatus): boolean {
  return status === "draft" || status === "canceled"
}

export function broadcastEditorHref(item: Pick<Broadcast, "id" | "status">) {
  return isBroadcastDraftLike(item.status)
    ? `/broadcasts/${item.id}/edit`
    : `/broadcasts/${item.id}`
}

export type EmailEditorMode = "visual" | "html"

/** An email is hand-written when it has markup but no editor document
    behind it. Anything else, including a blank one, opens in the editor. */
export function emailEditorMode(
  item: Pick<Broadcast, "content" | "html">
): EmailEditorMode {
  if (item.content?.type === "doc") return "visual"
  return item.html.trim() ? "html" : "visual"
}

/** A broadcast can be canceled while scheduled, or while queued until its
    fan-out starts resolving the audience (`audienceBefore` is set). Once it
    is going out it can't be stopped. The server's cancel uses this too. */
export function broadcastCancelable(row: {
  status: BroadcastStatus
  fanoutStarted: boolean
}): boolean {
  return (
    row.status === "scheduled" ||
    (row.status === "queued" && !row.fanoutStarted)
  )
}

/** Which header actions a broadcast offers in its current status. A canceled
    send behaves like a draft so it can be rescheduled or sent. */
export function broadcastActions(
  status: BroadcastStatus,
  fanoutStarted = false
) {
  const draftLike = status === "draft" || status === "canceled"
  return {
    canSchedule: draftLike,
    canSend: draftLike || status === "scheduled",
    canCancel: broadcastCancelable({ status, fanoutStarted }),
  }
}

const DELETED_SEGMENT = "Deleted segment"

/** `segments` is undefined while it loads. A broadcast keeps its segment id
    after the segment is deleted. */
export function audienceLabel(
  segmentId: string | null,
  segments: readonly Pick<Segment, "id" | "name">[] | undefined
): string {
  if (!segmentId) return "All contacts"
  if (!segments) return "…"
  return (
    segments.find((segment) => segment.id === segmentId)?.name ??
    DELETED_SEGMENT
  )
}

/** The audience select's entry for a segment that is gone: the loaded
    options always carry the selected segment while it exists. */
export function deletedSegmentItem(
  segmentId: string | null,
  segments: readonly { id: string }[] | undefined
) {
  return segmentId &&
    segments &&
    !segments.some((segment) => segment.id === segmentId)
    ? { value: segmentId, label: DELETED_SEGMENT }
    : undefined
}

/** Every address a broadcast can send from: one per verified domain, or the
    shared Opensend one while there is none. */
export function fromAddresses(
  domains: readonly Pick<Domain, "name" | "status">[]
): string[] {
  const verified = domains.filter((domain) => domain.status === "verified")
  if (verified.length === 0) return [defaultFromAddress(undefined)]
  return verified.map((domain) => defaultFromAddress(domain.name))
}

/** The email's own sender while its domain is still verified, else the
    workspace default. */
export function emailFrom(
  item: Pick<Broadcast, "from">,
  domains: readonly Pick<Domain, "name" | "status">[]
): string {
  const options = fromAddresses(domains)
  return item.from && options.includes(item.from) ? item.from : options[0]!
}

/** A broadcast's email as a new template, editor document and all. */
export function broadcastAsTemplateInput(item: Broadcast): TemplateInput {
  return {
    name: item.name,
    subject: item.subject,
    preview: item.preview,
    html: item.html,
    content: item.content,
    from: item.from,
    replyTo: item.replyTo,
  }
}

export function broadcastSegmentItems(
  rows: readonly { id: string; name: string }[]
) {
  return [
    { value: "everyone", label: "All contacts" },
    ...rows.map((row) => ({ value: row.id, label: row.name })),
  ]
}
export function broadcastTopicItems(
  rows: readonly { id: string; name: string }[]
) {
  return [
    { value: "none", label: "No topic" },
    ...rows.map((row) => ({ value: row.id, label: row.name })),
  ]
}

export function broadcastReachabilityLabel(
  recipients: number,
  skipped: number,
  estimated = false
) {
  return `${estimated ? "About " : ""}${recipients.toLocaleString()} of ${(recipients + skipped).toLocaleString()} can be reached now`
}

/** A review of a large audience reads its first pages and scales the rest
    (convex/broadcasts.ts, `REVIEW_PAGES`). */
export const BROADCAST_ESTIMATE_NOTE =
  "Estimated from the first 4,000 contacts in the audience: the oldest contacts, or for a segment the earliest added. Each contact is checked again when the broadcast sends."

/** An estimate of none means none among the contacts checked, not an empty
    audience: it never blocks a send. */
export function broadcastSendBlocked(estimate: {
  recipients: number
  estimated?: boolean
}) {
  return estimate.recipients === 0 && !estimate.estimated
}

/** "About 1,200 recipients" for an estimate, "3 recipients" for a count. */
export function audienceCountLabel(
  count: number,
  noun: string,
  estimated = false
) {
  return estimated
    ? `About ${count.toLocaleString()} ${count === 1 ? noun : `${noun}s`}`
    : pluralize(count, noun)
}

/** Pending audience counts must never look like an empty audience. */
export function broadcastRecipientCheck(
  recipients: number | null,
  failed = false,
  estimated = false
): {
  id: string
  level: "loading" | "error" | "warn" | "ok"
  label: string
} {
  if (failed)
    return {
      id: "recipients",
      level: "error",
      label: "Could not load contacts. Reopen review to try again.",
    }
  if (recipients === null)
    return { id: "recipients", level: "loading", label: "Loading contacts…" }
  if (recipients === 0)
    return estimated
      ? {
          id: "recipients",
          level: "warn",
          label:
            "None of the first 4,000 contacts in the audience can get this email; the rest are checked when it sends",
        }
      : {
          id: "recipients",
          level: "error",
          label: "No contacts in this segment",
        }
  return {
    id: "recipients",
    level: "ok",
    label: `${audienceCountLabel(recipients, "contact", estimated)} will get this email${estimated ? " (estimated)" : ""}`,
  }
}
