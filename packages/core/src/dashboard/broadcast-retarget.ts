import type { BroadcastChannel } from "./types"

/* Retargeting a broadcast: the recipients one outcome names become a new
   segment, and a draft of the same message goes out to it. The outcomes
   match the report's rows (convex/broadcastMetrics.ts `readWhatsAppStats`):
   sent, delivered and read each include what follows them, so "sent" is
   everyone the message went out to. Two more name who stopped at a step:
   delivered but not read, and sent but not delivered. */

export const RETARGET_OUTCOMES = [
  "failed",
  "skipped",
  "undelivered",
  "unread",
  "sent",
  "delivered",
  "read",
] as const
export type RetargetOutcome = (typeof RETARGET_OUTCOMES)[number]

export const RETARGET_LABELS: Record<RetargetOutcome, string> = {
  failed: "Failed",
  skipped: "Skipped",
  undelivered: "Sent, not delivered",
  unread: "Delivered, not read",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
}

/** One recipient, as its row and its message's status say it stands. */
export type RetargetRecipient = {
  skipReason?: string
  failed: boolean
  /** Undefined when nothing was sent, or the message is gone. */
  status?: string
}

const DELIVERED = ["delivered", "read", "played"]
const READ = ["read", "played"]

/** Whether a recipient is one the outcome names. */
export function recipientHasOutcome(
  recipient: RetargetRecipient,
  outcome: RetargetOutcome
): boolean {
  const { status } = recipient
  if (recipient.skipReason) return outcome === "skipped"
  switch (outcome) {
    case "skipped":
      return false
    case "failed":
      return status === "failed" || recipient.failed
    case "undelivered":
      return status === "sent"
    case "unread":
      return status === "delivered"
    case "sent":
      return status === "sent" || DELIVERED.includes(status ?? "")
    case "delivered":
      return DELIVERED.includes(status ?? "")
    case "read":
      return READ.includes(status ?? "")
  }
}

type Stats = {
  sent: number
  delivered: number
  read: number
  failed: number
  skipped: number
}

/** How many recipients each outcome names, from the report's stats. */
export function retargetCounts(stats: Stats): Record<RetargetOutcome, number> {
  return {
    failed: stats.failed,
    skipped: stats.skipped,
    undelivered: Math.max(0, stats.sent - stats.delivered),
    unread: Math.max(0, stats.delivered - stats.read),
    sent: stats.sent,
    delivered: stats.delivered,
    read: stats.read,
  }
}

/** A WhatsApp, Messenger or Instagram broadcast can be retargeted once
    every message has left the queue: sent, failed, or still waiting on
    delivery receipts. Email reports count other outcomes, and are not
    retargeted. Thirty days after a send settles its recipient rows are
    removed (convex/retention.ts), and only the counts are left. */
export function canRetarget(row: {
  channel?: BroadcastChannel
  status: string
  delivering?: boolean
  recipientsRemoved?: boolean
}) {
  return (
    (row.channel ?? "email") !== "email" &&
    !row.recipientsRemoved &&
    (row.status === "sent" ||
      row.status === "failed" ||
      (row.status === "queued" && !!row.delivering))
  )
}

/** The name the new segment and broadcast take. */
export const retargetName = (name: string, outcome: RetargetOutcome) =>
  `${(name.trim() || "Untitled").slice(0, 160)} – ${RETARGET_LABELS[outcome]}`
