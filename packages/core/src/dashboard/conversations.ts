/* Rules the inbox shares with its backend: replying on an email thread,
   WhatsApp's customer service window, and the 7 days Messenger and
   Instagram give a person to answer. */
import { isPageChannel } from "../channels"

/** "Re: " once, before the subject being answered. */
export function replySubject(subject: string | undefined): string {
  const text = subject?.trim() || "Your message"
  return /^re:/i.test(text) ? text : `Re: ${text}`
}

/** Threading headers answering a Message-ID, when the email had one.
    Mail clients thread on the bracketed form (RFC 5322 §3.6.4). */
export function replyHeaders(
  messageId: string | undefined
): { name: string; value: string }[] {
  const id = messageId?.trim()
  if (!id || !/^[\x21-\x7e]{1,900}$/.test(id)) return []
  const value = id.startsWith("<") ? id : `<${id}>`
  return [
    { name: "In-Reply-To", value },
    { name: "References", value },
  ]
}

/** Free-form replies are allowed until the window closes; email has none. */
export function canReply(
  conversation: { channel: string; windowExpiresAt?: number },
  now: number
): boolean {
  return (
    conversation.channel === "email" ||
    (conversation.windowExpiresAt ?? 0) > now
  )
}

/** Messenger and Instagram allow a person's (not a bot's) reply for 7 days
    after the customer's last message, sent with the HUMAN_AGENT tag; the
    24-hour window ends a day after it, so 6 more days. */
export const HUMAN_AGENT_EXTRA_MS = 6 * 24 * 60 * 60_000

/** Whether a teammate can still write on this thread: inside the 24-hour
    window, or on Messenger and Instagram inside the 7-day human-agent one. */
export function canTeammateReply(
  conversation: { channel: string; windowExpiresAt?: number },
  now: number
): boolean {
  if (canReply(conversation, now)) return true
  // No window at all: the customer never wrote on this thread.
  if (!isPageChannel(conversation.channel) || !conversation.windowExpiresAt)
    return false
  return conversation.windowExpiresAt + HUMAN_AGENT_EXTRA_MS > now
}

/** "3h 12m" left in the window ("2d 5h" past a day), or null once it has
    closed. */
export function windowLeft(
  windowExpiresAt: number | undefined,
  now: number
): string | null {
  const left = (windowExpiresAt ?? 0) - now
  if (left <= 0) return null
  const minutes = Math.ceil(left / 60_000)
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

/** Where a thread's reply window stands for a teammate: `open` inside the
    24 hours, `human_agent` on Messenger and Instagram for the 6 days after
    them, else `closed`. `left` is the time until that stage ends. */
export function replyWindow(
  conversation: { channel: string; windowExpiresAt?: number },
  now: number
):
  | { state: "open" | "human_agent"; left: string }
  | { state: "closed"; left: null } {
  const left = windowLeft(conversation.windowExpiresAt, now)
  if (left) return { state: "open", left }
  const extended = canTeammateReply(conversation, now)
    ? windowLeft(conversation.windowExpiresAt! + HUMAN_AGENT_EXTRA_MS, now)
    : null
  return extended
    ? { state: "human_agent", left: extended }
    : { state: "closed", left: null }
}

/** The reply's sender: an address the email was sent to, on one of the
    team's sending domains, else the first sender offered. */
export function replySender(
  receivedTo: readonly string[],
  senders: readonly string[]
): string | undefined {
  const domainOf = (value: string) =>
    /@([^\s@<>]+)>?\s*$/.exec(value)?.[1]?.toLowerCase()
  for (const address of receivedTo) {
    const domain = domainOf(address)
    if (domain && senders.some((sender) => domainOf(sender) === domain))
      return address
  }
  return senders[0]
}
