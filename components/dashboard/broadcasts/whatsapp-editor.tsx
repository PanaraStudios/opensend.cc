"use client"
import {
  audienceCountLabel,
  BROADCAST_ESTIMATE_NOTE,
  broadcastReachabilityLabel,
  broadcastSendBlocked,
  broadcastSegmentItems,
  broadcastTopicItems,
  deletedSegmentItem,
} from "@opensend/core/dashboard/broadcast"

import {
  CHANNELS,
  BROADCAST_CAPABILITIES,
  type MessagingChannel,
} from "@opensend/core/channels"
import { TemplateTestAction } from "@/components/dashboard/templates/test-send"
import { resolveVariables } from "@opensend/core/meta/variables"
import * as React from "react"
import { useRouter } from "next/navigation"
import { useAction } from "convex/react"
import { api } from "@opensend/backend/api"
import type { Id } from "@opensend/backend/dataModel"
import {
  useWorkspace,
  requireTeamId,
  useTeamQuery,
} from "@/components/auth/workspace"
import { EditorTopBar } from "@/components/dashboard/editor-chrome"
import {
  BroadcastStatusBadge,
  SettingsCard,
  OptionSelect,
} from "@/components/dashboard/primitives"
import {
  WhatsAppCampaignFields,
  type WhatsAppCampaignConfig,
} from "@/components/dashboard/whatsapp-campaign-fields"
import { WhenField } from "@/components/dashboard/broadcasts/editor/header-form"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { toast } from "@/components/ui/toast"
import { useSegmentOptions, useTopicOptions } from "@/lib/audience/use-audience"
import { useBroadcastCommands } from "@/lib/broadcasts/use-broadcasts"
import type { Broadcast } from "@opensend/core/dashboard/types"
import { actionError } from "@opensend/core/action-error"
import { formatScheduleHint } from "@opensend/core/dashboard/schedule"

export function WhatsAppBroadcastEditor({ item }: { item: Broadcast }) {
  const channel = item.channel as MessagingChannel
  const capability = BROADCAST_CAPABILITIES[channel]
  const label = CHANNELS[channel].label
  const router = useRouter()
  const commands = useBroadcastCommands()
  const { activeTeamId } = useWorkspace()
  const [config, setConfig] = React.useState<WhatsAppCampaignConfig>(
    item[capability.configKey] ?? {
      accountId: "",
      templateId: "",
      variables: {},
    }
  )
  const [segmentId, setSegmentId] = React.useState(item.segmentId)
  const [topicId, setTopicId] = React.useState(item.topicId)
  const [sendAt, setSendAt] = React.useState<number | null>(item.scheduledAt)
  const [segmentSearch, setSegmentSearch] = React.useState("")
  const [topicSearch, setTopicSearch] = React.useState("")
  const loadedSegments = useSegmentOptions(segmentId, segmentSearch)
  const segments = loadedSegments ?? []
  const topics = useTopicOptions(topicId, topicSearch) ?? []
  const sample = useTeamQuery(api.broadcastWhatsApp.sampleContact, {
    id: item.id as Id<"broadcasts">,
    segmentId: segmentId as Id<"segments"> | null,
    topicId: topicId as Id<"topics"> | null,
  })
  const review = useAction(api.broadcastWhatsApp.review)
  const [estimate, setEstimate] = React.useState<{
    recipients: number
    skipped: number
    noPhone: number
    estimated: boolean
  } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const reportError = (error: unknown) =>
    toast.add({ type: "error", title: actionError(error) })
  async function save() {
    if (!config.accountId || !config.templateId)
      throw new Error(
        `Select a sender and a ${capability.contentLabel.toLowerCase()}`
      )
    await commands.updateBroadcast(item.id, {
      segmentId,
      topicId,
      [capability.configKey]: {
        accountId: config.accountId,
        templateId: config.templateId,
        variables: config.variables,
      },
    })
  }
  async function reviewSend() {
    setBusy(true)
    try {
      await save()
      setEstimate(
        await review({
          organizationId: requireTeamId(activeTeamId),
          id: item.id as Id<"broadcasts">,
        })
      )
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }
  async function send() {
    setBusy(true)
    try {
      await commands.sendBroadcast(item.id, sendAt ?? undefined)
      toast.add({
        type: "success",
        title: sendAt ? "Broadcast scheduled" : "Broadcast queued",
      })
      router.push(`/broadcasts/${item.id}`)
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <EditorTopBar
        noun="broadcast"
        listHref="/broadcasts"
        listLabel="Broadcasts"
        name={item.name}
        onRename={(name) =>
          void commands.updateBroadcast(item.id, { name }).catch(reportError)
        }
        badge={<BroadcastStatusBadge status={item.status} />}
      >
        <TemplateTestAction
          templateId={config.templateId}
          accountId={config.accountId}
          variables={resolveVariables(
            config.variables,
            sample ?? { properties: {} }
          )}
        />
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void save()
              .then(() => toast.add({ type: "success", title: "Draft saved" }))
              .catch(reportError)
              .finally(() => setBusy(false))
          }}
        >
          Save
        </Button>
        <Button
          data-testid={`${channel}-broadcast-review`}
          disabled={busy}
          onClick={() => void reviewSend()}
        >
          Review
        </Button>
      </EditorTopBar>
      <main
        className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-6"
        data-testid={`${channel}-broadcast-form`}
      >
        <Alert>
          <AlertDescription>
            {capability.windowRequired
              ? "Only people who messaged this account within the last 24 hours can receive this broadcast."
              : "Meta charges per delivered template message by category"}
          </AlertDescription>
        </Alert>
        <SettingsCard
          title={`${label} message`}
          description={`Send a ${capability.contentLabel.toLowerCase()} from your connected ${CHANNELS[channel].accountNoun.toLowerCase()}.`}
        >
          <WhatsAppCampaignFields
            channel={channel}
            config={config}
            onChange={setConfig}
            sample={sample}
          />
        </SettingsCard>
        <SettingsCard title="Audience and schedule">
          <FieldGroup>
            <Field>
              <FieldLabel>Audience</FieldLabel>
              <OptionSelect
                aria-label="Audience"
                value={segmentId ?? "everyone"}
                selectedItem={deletedSegmentItem(segmentId, loadedSegments)}
                search={{ onChange: setSegmentSearch }}
                items={broadcastSegmentItems(segments)}
                onChange={(value) =>
                  setSegmentId(value === "everyone" ? null : value)
                }
              />
            </Field>
            <Field>
              <FieldLabel>Topic</FieldLabel>
              <OptionSelect
                aria-label="Topic"
                value={topicId ?? "none"}
                search={{ onChange: setTopicSearch }}
                items={broadcastTopicItems(topics)}
                onChange={(value) =>
                  setTopicId(value === "none" ? null : value)
                }
              />
            </Field>
            <Field>
              <FieldLabel>When</FieldLabel>
              <WhenField
                paper={false}
                sendAt={sendAt}
                onSendAtChange={setSendAt}
              />
            </Field>
          </FieldGroup>
        </SettingsCard>
      </main>
      <Dialog
        open={estimate !== null}
        onOpenChange={(open) => {
          if (!open) setEstimate(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Review {label} broadcast</DialogTitle>
            <DialogDescription>
              {sendAt ? formatScheduleHint(sendAt) : "Send now"}
            </DialogDescription>
          </DialogHeader>
          {estimate ? (
            <div data-testid={`${channel}-broadcast-estimate`}>
              {capability.windowRequired ? (
                <>
                  <p>
                    {broadcastReachabilityLabel(
                      estimate.recipients,
                      estimate.skipped,
                      estimate.estimated
                    )}
                  </p>
                  <p>The others can’t be messaged until they write again.</p>
                  <p>Windows are checked again when each message is sent.</p>
                </>
              ) : (
                <>
                  <p>
                    {audienceCountLabel(
                      estimate.recipients,
                      "recipient",
                      estimate.estimated
                    )}
                    , {estimate.skipped.toLocaleString()} skipped
                  </p>
                  <p>
                    {estimate.noPhone.toLocaleString()} skipped for lacking a
                    phone
                  </p>
                </>
              )}
              {estimate.estimated ? <p>{BROADCAST_ESTIMATE_NOTE}</p> : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEstimate(null)}>
              Back
            </Button>
            <Button
              disabled={busy || !estimate || broadcastSendBlocked(estimate)}
              onClick={() => void send()}
            >
              {sendAt ? "Schedule broadcast" : "Send broadcast"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
