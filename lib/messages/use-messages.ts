"use client"
import * as React from "react"
import { messageHref } from "@opensend/core/messages/links"
import {
  useAction,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from "convex/react"
import type { FunctionReturnType } from "convex/server"
import { api } from "@opensend/backend/api"
import type { Doc, Id } from "@opensend/backend/dataModel"
import type { ThreadMessage } from "@opensend/backend/conversations"
import {
  useTeamList,
  useLoadedPagination,
} from "@/components/dashboard/primitives"
import { useTeamQuery, useWorkspace } from "@/components/auth/workspace"
import { pagedListState, PAGE_SIZES } from "@opensend/core/dashboard/pagination"
import { asEmail } from "@/lib/emails/use-emails"
import { asReceived } from "@/lib/received/use-received"
import type {
  Channel,
  ChannelMessageStatus,
  EmailStatus,
} from "@opensend/core/dashboard/types"

/** One row of the Sending or Receiving log, on any channel. */
export type LogRow = {
  id: string
  channel: Channel
  href: string
  /** Who it went to (Sending) or came from (Receiving). */
  party: string
  /** The subject, or the message's preview. */
  summary: string
  error?: string
  /** Where a received message arrived. */
  to: string
  status:
    | { kind: "email"; value: EmailStatus }
    | { kind: "channel"; value: ChannelMessageStatus }
    | null
  createdAt: number
}

function channelRow(
  message: Doc<"channelMessages">,
  party: string,
  to = ""
): LogRow {
  return {
    id: message._id,
    channel: message.channel,
    href: messageHref("channel", message._id),
    party,
    summary: message.preview,
    to,
    status: { kind: "channel", value: message.status },
    createdAt: message._creationTime,
  }
}

type SentItem = FunctionReturnType<typeof api.messages.sending>["page"][number]
function asSentRow(item: SentItem): LogRow {
  if (item.kind === "channel") return channelRow(item.message, item.partyLabel)
  const email = asEmail(item.email)
  return {
    id: email.id,
    channel: "email",
    href: messageHref("email", email.id),
    party: email.to,
    summary: email.subject,
    error:
      "error" in email && typeof email.error === "string"
        ? email.error
        : undefined,
    to: email.to,
    status: { kind: "email", value: email.status },
    createdAt: email.createdAt,
  }
}

type ReceivedItem = FunctionReturnType<
  typeof api.messages.receiving
>["page"][number]
function asReceivedRow(item: ReceivedItem): LogRow {
  if (item.kind === "channel")
    return channelRow(item.message, item.partyLabel, item.account)
  const email = asReceived(item.email)
  return {
    id: email.id,
    channel: "email",
    href: messageHref("received", email.id),
    party: email.from,
    summary: email.subject,
    error:
      "error" in email && typeof email.error === "string"
        ? email.error
        : undefined,
    to: email.to,
    status: null,
    createdAt: email.createdAt,
  }
}

/** Bounded search across inbound/outbound messages on every channel. */
export function useMessageSearch(search: string, enabled: boolean) {
  const args = { search, paginationOpts: { cursor: null, numItems: 8 } }
  const sent = useTeamQuery(api.messages.sending, args, { enabled })
  const received = useTeamQuery(api.messages.receiving, args, { enabled })
  return [
    ...(sent?.page.map(asSentRow) ?? []),
    ...(received?.page.map(asReceivedRow) ?? []),
  ]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 8)
}

type LogFilters = {
  channel?: Channel
  search?: string
  from?: number
  to?: number
}

/** Sent email and channel messages, newest first, merged across channels
    unless `channel` picks one. */
export function useSendingLog(
  filters: LogFilters & { status?: EmailStatus | ChannelMessageStatus }
) {
  return useTeamList(
    api.messages.sending,
    api.messages.sendingCount,
    filters,
    asSentRow
  )
}

/** Received email and inbound channel messages, the same way. */
export function useReceivingLog(filters: LogFilters) {
  return useTeamList(
    api.messages.receiving,
    api.messages.receivingCount,
    filters,
    asReceivedRow
  )
}

/** A channel message with its body and timeline; undefined while loading,
    null when there is no such message. */
export function useChannelMessage(id: string | undefined) {
  const [now] = React.useState(() => Date.now())
  return useQuery(api.messages.get, id ? { id, now } : "skip")
}

/** Opens a signed download link for one of a message's files. */
export function useMediaDownload() {
  const link = useAction(api.messages.mediaLink)
  return async (messageId: string, mediaId: string) => {
    window.open(await link({ messageId, mediaId }), "_blank", "noopener")
  }
}

/* ---------------------------------------------------------------- inbox */

export type ConversationItem = FunctionReturnType<
  typeof api.conversations.list
>["page"][number]
export type ConversationDetail = NonNullable<
  FunctionReturnType<typeof api.conversations.get>
>
export type { ThreadMessage }
export type MediaFile = ThreadMessage["media"][number]

export function useConversationList(filters: {
  channel?: Channel
  status?: "open" | "closed"
  unread?: boolean
  search?: string
}) {
  return useTeamList(api.conversations.list, api.conversations.count, filters)
}

export function useContactConversations(contactId: string) {
  const { activeTeamId } = useWorkspace()
  const query = pagedListState(
    usePaginatedQuery(
      api.conversations.contactHistory,
      activeTeamId
        ? {
            organizationId: activeTeamId,
            contactId: contactId as Id<"contacts">,
          }
        : "skip",
      { initialNumItems: PAGE_SIZES[0] }
    ),
    !activeTeamId
  )
  return { ...query, ...useLoadedPagination(query.results, query) }
}

export function useConversation(id: string | null) {
  return useQuery(api.conversations.get, id ? { id } : "skip")
}

/** Email bodies come with the thread, so it loads a few at a time. */
const THREAD_PAGE = 10

/** A thread's messages oldest first, loading older ones on demand. */
export function useThread(id: Id<"conversations"> | undefined) {
  const query = usePaginatedQuery(
    api.conversations.messages,
    id ? { id } : "skip",
    { initialNumItems: THREAD_PAGE }
  )
  const messages = React.useMemo(
    () => [...query.results].reverse() as ThreadMessage[],
    [query.results]
  )
  const { loadMore } = query
  const loadOlder = React.useCallback(() => loadMore(THREAD_PAGE), [loadMore])
  return { messages, status: query.status, loadOlder }
}

/** The team's WhatsApp templates Meta approved for one WABA, newest
    first, narrowed by `search`. */
export function useApprovedTemplates(
  wabaId: string | null | undefined,
  search: string
) {
  return (
    useTeamQuery(
      api.templates.options,
      {
        channel: "whatsapp",
        wabaId: wabaId ?? undefined,
        approvedOnly: true,
        search,
      },
      { enabled: !!wabaId }
    ) ?? []
  )
}

/** The approved template's variables on this thread's number, or before
    there is a thread, on the sending number. */
export function useTemplateInputs(
  on: { id?: Id<"conversations">; accountId?: Id<"channelAccounts"> },
  templateId: string | undefined
) {
  return useQuery(
    api.conversations.templateInputs,
    (on.id || on.accountId) && templateId
      ? { ...on, templateId: templateId as Id<"templates"> }
      : "skip"
  )
}

export function useConversationCommands() {
  const typing = useMutation(api.conversations.typing)
  const markRead = useMutation(api.conversations.markRead)
  const setStatus = useMutation(api.conversations.setStatus)
  const reply = useMutation(api.conversations.reply)
  return { markRead, setStatus, reply, typing }
}
