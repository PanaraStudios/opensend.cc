"use client"
import { emailFailureMessage } from "@opensend/core/dashboard/email-failure"
import { contactIdentity } from "@opensend/core/dashboard/contacts"

import * as React from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import {
  ChartColumnIcon,
  CheckCheckIcon,
  CheckIcon,
  CircleXIcon,
  CopyIcon,
  LayoutTemplateIcon,
  MailIcon,
  MailOpenIcon,
  MegaphoneIcon,
  PencilIcon,
  SendIcon,
  SkipForwardIcon,
  TargetIcon,
  Trash2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react"

import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Progress, ProgressValue } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { TableCell, TableRow } from "@/components/ui/table"
import { TabsContent } from "@/components/ui/tabs"
import { toast } from "@/components/ui/toast"
import { RenameBroadcastDialog } from "@/components/dashboard/broadcasts/shared"
import {
  BroadcastStatusBadge,
  RecipientOutcomeBadge,
  ConfirmDialog,
  DetailHeader,
  EmptyState,
  MoreMenu,
  NotFoundState,
  PanelTabs,
  ResourceTable,
  Th,
  JsonSection,
  useDeleteRecord,
  useLoadedPagination,
  ListPagination,
} from "@/components/dashboard/primitives"
import {
  audienceCountLabel,
  audienceLabel,
  BROADCAST_ESTIMATE_NOTE,
  broadcastActions,
  broadcastAsTemplateInput,
  isBroadcastDraftLike,
  type BroadcastEventTab,
} from "@opensend/core/dashboard/broadcast"
import {
  parseMailbox,
  senderDomainOf,
} from "@opensend/core/dashboard/email-send"
import {
  RETARGET_LABELS,
  RETARGET_OUTCOMES,
  canRetarget,
  retargetCounts,
  type RetargetOutcome,
} from "@opensend/core/dashboard/broadcast-retarget"
import {
  formatDateTime,
  percent,
  pluralize,
  sentenceCase,
} from "@opensend/core/dashboard/format"
import { useAction, useQuery, usePaginatedQuery } from "convex/react"
import { requireTeamId, useWorkspace } from "@/components/auth/workspace"
import { api } from "@opensend/backend/api"
import type { Id } from "@opensend/backend/dataModel"
import { Skeleton } from "@/components/ui/skeleton"
import { actionError } from "@opensend/core/action-error"
import {
  useBroadcast,
  useBroadcastCommands,
  useBroadcastRecipients,
} from "@/lib/broadcasts/use-broadcasts"
import { useDomainByName } from "@/lib/domains/use-domains"
import { useSegmentOptions, useTopics } from "@/lib/audience/use-audience"
import type { Broadcast, BroadcastStats } from "@opensend/core/dashboard/types"
import { useSaveAsTemplate } from "@/lib/templates/use-templates"

const EVENT_TABS: {
  value: BroadcastEventTab
  label: string
  empty: string
}[] = [
  {
    value: "unsubscribed",
    label: "Unsubscribed",
    empty: "No one has unsubscribed yet.",
  },
  {
    value: "bounced",
    label: "Bounced",
    empty: "No one has bounced yet.",
  },
  {
    value: "suppressed",
    label: "Suppressed",
    empty: "No one has been suppressed yet.",
  },
  {
    value: "complained",
    label: "Complained",
    empty: "No one has complained yet.",
  },
]

/** Why a sending broadcast has no Stop button: cancelBroadcast only works
    before fan-out starts. */
const NO_STOP_NOTE =
  "A send can't be stopped once it is going out; messages already sent can't be recalled."

const DELIVERY_ROWS: [string, keyof BroadcastStats][] = [
  ["Recipients", "recipients"],
  ["Delivered", "delivered"],
  ["Opened", "opened"],
  ["Clicked", "clicked"],
  ["Bounced", "bounced"],
  ["Suppressed", "suppressed"],
]

const OPT_OUT_ROWS: [string, keyof BroadcastStats][] = [
  ["Unsubscribed", "unsubscribed"],
  ["Complained", "complained"],
]

function StatsTable<K extends string>({
  stats,
  rows,
  testIdPrefix,
}: {
  stats: Record<K, number> & { recipients: number }
  rows: [string, K][]
  testIdPrefix?: string
}) {
  return (
    <ResourceTable
      headers={
        <>
          <Th>Event</Th>
          <Th>Count</Th>
          <Th>Rate</Th>
        </>
      }
    >
      {rows.map(([label, key]) => (
        <TableRow
          key={key}
          data-testid={testIdPrefix ? `${testIdPrefix}-${key}` : undefined}
        >
          <TableCell className="font-medium">{label}</TableCell>
          <TableCell className="text-muted-foreground">
            {stats[key].toLocaleString()}
          </TableCell>
          <TableCell className="text-muted-foreground">
            {percent(stats[key], stats.recipients)}
          </TableCell>
        </TableRow>
      ))}
    </ResourceTable>
  )
}

function BroadcastReport({ item }: { item: Broadcast }) {
  const [hideTracking, setHideTracking] = React.useState(false)
  const [tab, setTab] = React.useState<BroadcastEventTab>("unsubscribed")
  const stats = item.stats
  const sender = item.from && parseMailbox(item.from)
  const domain = useDomainByName(sender ? senderDomainOf(sender) : undefined)
  const trackingOff = Boolean(
    domain && (!domain.openTracking || !domain.clickTracking)
  )
  const progress =
    stats.recipients > 0
      ? Math.round((stats.delivered / stats.recipients) * 100)
      : 0
  const events = usePaginatedQuery(
    api.broadcasts.eventList,
    { id: item.id as Id<"broadcasts">, type: tab },
    { initialNumItems: 20 }
  )
  const total = useQuery(api.broadcasts.eventCount, {
    id: item.id as Id<"broadcasts">,
    type: tab,
  })
  const { pageRows: rows, pagination } = useLoadedPagination(
    events.results,
    events,
    total
  )
  const active =
    EVENT_TABS.find((entry) => entry.value === tab) ?? EVENT_TABS[0]

  return (
    <>
      {item.status === "queued" ? (
        <Alert>
          <Spinner />
          <AlertTitle>Metrics update as emails go out</AlertTitle>
          <AlertDescription>
            <Progress
              aria-label="Broadcast delivery progress"
              value={progress}
              className="max-w-xs"
            >
              <ProgressValue />
            </Progress>
            {item.fanoutStarted ? <p>{NO_STOP_NOTE}</p> : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {trackingOff && !hideTracking && domain ? (
        <Alert>
          <ChartColumnIcon />
          <AlertTitle>
            Click and open metrics are hidden because tracking is off on{" "}
            {domain.name}.
          </AlertTitle>
          <AlertDescription>
            <Link href={`/domains/${domain.id}`}>
              Open {domain.name} settings
            </Link>
            .
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss"
              onClick={() => setHideTracking(true)}
            >
              <XIcon />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">Deliverability</h2>
            <p className="text-sm text-muted-foreground">
              {percent(stats.delivered, stats.recipients)} of recipients
              received this send.
            </p>
          </div>
          <StatsTable stats={stats} rows={DELIVERY_ROWS} />
        </section>
        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">Opt-out</h2>
            <p className="text-sm text-muted-foreground">
              {percent(stats.unsubscribed + stats.complained, stats.recipients)}{" "}
              unsubscribed or complained.
            </p>
          </div>
          <StatsTable stats={stats} rows={OPT_OUT_ROWS} />
        </section>
      </div>
      <PanelTabs
        value={tab}
        onValueChange={(next) => setTab(next as BroadcastEventTab)}
        tabs={EVENT_TABS}
      >
        <TabsContent value={tab} className="p-5">
          {events.status === "LoadingFirstPage" ? (
            <Skeleton className="h-40 w-full" />
          ) : rows.length === 0 && events.status === "Exhausted" ? (
            <EmptyState
              size="sm"
              icon={MailIcon}
              title={`No ${active.label.toLowerCase()}`}
              description={active.empty}
            />
          ) : (
            <ResourceTable
              framed={false}
              headers={
                <>
                  <Th>Email</Th>
                </>
              }
            >
              {rows.map((row) => (
                <TableRow key={row.email}>
                  <TableCell className="font-medium">{row.email}</TableCell>
                </TableRow>
              ))}
            </ResourceTable>
          )}
          <ListPagination {...pagination} embedded noun="recipient" />
        </TabsContent>
      </PanelTabs>
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">Recipient outcomes</h2>
        <BroadcastRecipients item={item} />
      </section>
    </>
  )
}

const RETARGET_ICONS: Record<RetargetOutcome, LucideIcon> = {
  failed: CircleXIcon,
  skipped: SkipForwardIcon,
  undelivered: CheckIcon,
  unread: MailIcon,
  sent: SendIcon,
  delivered: CheckCheckIcon,
  read: MailOpenIcon,
}

/** Retargeting: the recipients with one outcome become a new segment, and
    a draft of the same message opens addressed to it. Nothing is sent. */
function RetargetMenu({ item }: { item: Broadcast }) {
  const router = useRouter()
  const { retargetBroadcast } = useBroadcastCommands()
  const [pending, setPending] = React.useState(false)
  const stats = item.whatsappStats
  if (!stats) return null
  const counts = retargetCounts(stats)

  async function retarget(outcome: RetargetOutcome) {
    setPending(true)
    try {
      const made = await retargetBroadcast(item.id, outcome)
      toast.add({
        type: "success",
        title: "Segment and draft broadcast created",
        description: `${RETARGET_LABELS[outcome]}: ${pluralize(counts[outcome], "recipient")} of ${item.name || "Untitled"}. They are being added to the segment; the draft can be sent once they all are.`,
      })
      router.push(`/broadcasts/${made.broadcastId}/edit`)
    } catch (error) {
      toast.add({ type: "error", title: actionError(error) })
    } finally {
      setPending(false)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            disabled={pending}
            data-testid="broadcast-retarget"
          />
        }
      >
        <TargetIcon data-icon="inline-start" />
        {pending ? "Creating…" : "Retarget"}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>New segment and broadcast from</DropdownMenuLabel>
          {RETARGET_OUTCOMES.map((outcome) => {
            const Icon = RETARGET_ICONS[outcome]
            return (
              <DropdownMenuItem
                key={outcome}
                disabled={!counts[outcome]}
                data-testid={`retarget-${outcome}`}
                onClick={() => void retarget(outcome)}
              >
                <Icon />
                <span className="flex-1">{RETARGET_LABELS[outcome]}</span>
                <span className="text-muted-foreground tabular-nums">
                  {counts[outcome].toLocaleString()}
                </span>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function BroadcastDetail() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const topics = useTopics() ?? []
  const {
    updateBroadcast,
    duplicateBroadcast,
    sendBroadcast,
    cancelBroadcast,
    deleteBroadcast,
  } = useBroadcastCommands()
  const reportError = (error: unknown) =>
    toast.add({ type: "error", title: actionError(error) })
  const saveAsTemplate = useSaveAsTemplate()
  const item = useBroadcast(id)
  // The broadcast's own segment resolves wherever it falls in the team's list.
  const segments = useSegmentOptions(item?.segmentId)
  const { leaving, deleteAndLeave } = useDeleteRecord("/broadcasts")
  const [pending, setPending] = React.useState(false)
  const [renameOpen, setRenameOpen] = React.useState(false)
  const review = useAction(api.broadcastWhatsApp.review)
  const { activeTeamId } = useWorkspace()
  const [reviewing, setReviewing] = React.useState(false)
  const [sendSummary, setSendSummary] = React.useState<string | null>(null)
  /* Drafts are authored in the full-screen editor, which lives outside the
     dashboard chrome, so this page only ever shows the report. */
  const editable = Boolean(item) && isBroadcastDraftLike(item!.status)

  React.useEffect(() => {
    if (editable) router.replace(`/broadcasts/${id}/edit`)
  }, [editable, id, router])

  if (item === undefined) return <Skeleton className="h-64 w-full" />
  if (!item) {
    if (leaving) return null
    return (
      <NotFoundState
        icon={MegaphoneIcon}
        noun="broadcast"
        backHref="/broadcasts"
      />
    )
  }
  if (editable) return null

  const broadcast = item
  const { canSend, canCancel } = broadcastActions(
    broadcast.status,
    broadcast.fanoutStarted
  )
  const topic = topics.find((row) => row.id === broadcast.topicId)
  const audience = audienceLabel(broadcast.segmentId, segments)

  function cloneAsTemplate() {
    void saveAsTemplate(broadcastAsTemplateInput(broadcast))
  }

  /* Sending can't be recalled, so a channel send shows who it reaches first
     and an email send asks once. */
  function reviewSend() {
    const instead =
      broadcast.status === "scheduled" && broadcast.scheduledAt
        ? ` now instead of ${formatDateTime(broadcast.scheduledAt)}`
        : ""
    if ((broadcast.channel ?? "email") === "email") {
      setSendSummary(
        `This emails ${broadcast.segmentId ? `everyone in ${audience}` : "all contacts"}${instead}.`
      )
      return
    }
    setReviewing(true)
    void review({
      organizationId: requireTeamId(activeTeamId),
      id: broadcast.id as Id<"broadcasts">,
    })
      .then((estimate) =>
        setSendSummary(
          `${audienceCountLabel(estimate.recipients, "recipient", estimate.estimated)} will receive this broadcast${instead}; ${estimate.estimated ? "about " : ""}${estimate.skipped.toLocaleString()} will be skipped.${estimate.estimated ? ` ${BROADCAST_ESTIMATE_NOTE}` : ""}`
        )
      )
      .catch(reportError)
      .finally(() => setReviewing(false))
  }

  // Every message is out and the row waits on delivery receipts to settle
  // (convex/broadcastMetrics.ts).
  const delivering = Boolean(broadcast.delivering)
  function cancelSend() {
    void cancelBroadcast(broadcast.id)
      .then(() => toast.add({ type: "success", title: "Broadcast canceled" }))
      .catch(reportError)
  }

  return (
    <>
      <DetailHeader
        backHref="/broadcasts"
        backLabel="Broadcasts"
        title={broadcast.name || "Untitled"}
        icon={MegaphoneIcon}
        badge={
          <span className="flex items-center gap-2">
            <BroadcastStatusBadge
              status={broadcast.status}
              delivering={delivering}
            />
            {/* A sent broadcast can still have recipients it never reached. */}
            {(broadcast.status === "sent" || delivering) &&
            broadcast.whatsappStats?.failed ? (
              <span className="text-xs text-destructive">
                {broadcast.whatsappStats.failed.toLocaleString()} failed
              </span>
            ) : null}
          </span>
        }
        description={`${audience}${topic ? `. Topic: ${topic.name}` : ""}`}
        actions={
          <>
            {canCancel ? (
              <Button variant="outline" onClick={cancelSend}>
                Cancel
              </Button>
            ) : null}
            {canSend ? (
              <Button disabled={reviewing} onClick={reviewSend}>
                Send now
              </Button>
            ) : null}
            {canRetarget(broadcast) ? <RetargetMenu item={broadcast} /> : null}
            <MoreMenu>
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => setRenameOpen(true)}>
                  <PencilIcon />
                  Rename
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    void duplicateBroadcast(broadcast.id)
                      .then((copy) => {
                        toast.add({
                          type: "success",
                          title: "Broadcast duplicated",
                        })
                        router.push(`/broadcasts/${copy.id}/edit`)
                      })
                      .catch(reportError)
                  }}
                >
                  <CopyIcon />
                  Duplicate
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={(broadcast.channel ?? "email") !== "email"}
                  onClick={cloneAsTemplate}
                >
                  <LayoutTemplateIcon />
                  Clone as template
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setPending(true)}
                >
                  <Trash2Icon />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </MoreMenu>
          </>
        }
      />

      {(broadcast.channel ?? "email") !== "email" ? (
        <WhatsAppBroadcastReport item={broadcast} delivering={delivering} />
      ) : (
        <BroadcastReport item={broadcast} />
      )}

      <RenameBroadcastDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        name={broadcast.name}
        onRename={(name) => {
          void updateBroadcast(broadcast.id, { name })
            .then(() =>
              toast.add({ type: "success", title: "Broadcast renamed" })
            )
            .catch(reportError)
        }}
      />
      <ConfirmDialog
        open={sendSummary !== null}
        onOpenChange={(next) => {
          if (!next) setSendSummary(null)
        }}
        title={`Send ${broadcast.name || "Untitled"}?`}
        description={`${sendSummary ?? ""} Messages can't be recalled once sent.`}
        confirmLabel="Send now"
        onConfirm={() =>
          sendBroadcast(broadcast.id).then(() =>
            toast.add({ type: "success", title: "Broadcast sent" })
          )
        }
      />
      <ConfirmDialog
        open={pending}
        onOpenChange={setPending}
        title={`Delete ${broadcast.name || "Untitled"}?`}
        description="This removes the broadcast from the workspace."
        onConfirm={() => {
          void deleteBroadcast(broadcast.id)
            .then(() => {
              toast.add({ type: "success", title: "Broadcast deleted" })
              deleteAndLeave(() => {})
            })
            .catch(reportError)
        }}
      />
    </>
  )
}

function WhatsAppBroadcastReport({
  item,
  delivering,
}: {
  item: Broadcast
  delivering: boolean
}) {
  const stats = item.whatsappStats
  if (!stats) return <Skeleton className="h-40 w-full" />

  return (
    <div
      className="flex flex-col gap-6"
      data-testid={`${item.channel}-broadcast-stats`}
    >
      {item.status === "queued" ? (
        <Alert>
          <AlertDescription>
            {delivering
              ? "Every message has gone out. Metrics keep updating as delivery and read receipts arrive."
              : `Metrics update as messages are delivered.${item.fanoutStarted ? ` ${NO_STOP_NOTE}` : ""}`}
          </AlertDescription>
        </Alert>
      ) : null}
      <StatsTable
        stats={stats}
        rows={(["sent", "delivered", "read", "failed", "skipped"] as const).map(
          (key) => [sentenceCase(key), key]
        )}
        testIdPrefix={`${item.channel}-stat`}
      />
      <BroadcastRecipients item={item} />
    </div>
  )
}

function BroadcastRecipients({ item }: { item: Broadcast }) {
  const { pageRows, pagination } = useBroadcastRecipients(item.id)
  const email = (item.channel ?? "email") === "email"
  return (
    <>
      <ResourceTable
        headers={
          <>
            <Th>Recipient</Th>
            <Th>Outcome</Th>
          </>
        }
      >
        {pageRows.map((recipient) => (
          <TableRow key={recipient._id}>
            <TableCell>
              {email ? (
                recipient.emailId ? (
                  <Link href={`/emails/${recipient.emailId}`}>
                    {recipient.email}
                  </Link>
                ) : (
                  recipient.email
                )
              ) : (
                contactIdentity(
                  recipient.contact ?? {
                    email: recipient.email,
                    phone: recipient.phone,
                  }
                ).label
              )}
            </TableCell>
            <TableCell>
              <RecipientOutcomeBadge
                skipReason={recipient.skipReason}
                emailStatus={recipient.emailStatus}
                messageStatus={recipient.messageStatus}
                failed={recipient.failed}
                sent={recipient.sent}
              />
              {recipient.failureReason ? (
                <p className="mt-1 text-xs text-destructive">
                  {email
                    ? emailFailureMessage(recipient.failureReason)
                    : recipient.failureReason}
                </p>
              ) : null}
              {recipient.providerError ? (
                <JsonSection
                  title="Provider message"
                  value={recipient.providerError}
                />
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </ResourceTable>
      <ListPagination {...pagination} noun="recipient" />
    </>
  )
}
