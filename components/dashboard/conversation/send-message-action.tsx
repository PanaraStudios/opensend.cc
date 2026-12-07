"use client"
import * as React from "react"
import { useRouter } from "next/navigation"
import { useMutation } from "convex/react"
import { ArrowRightIcon, SendIcon } from "lucide-react"
import { TemplateSendForm } from "@/components/dashboard/conversation/composer"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/components/ui/field"
import { toast } from "@/components/ui/toast"
import {
  OptionSelect,
  ListPagination,
  useTeamList,
} from "@/components/dashboard/primitives"
import {
  useTeamRole,
  useWorkspace,
  useTeamQuery,
} from "@/components/auth/workspace"
import { useContactSearch } from "@/lib/audience/use-audience"
import { contactIdentity } from "@opensend/core/dashboard/contacts"
import { actionError } from "@opensend/core/action-error"
import { threadHref } from "@opensend/core/messages/links"
import { api } from "@opensend/backend/api"
import type { Id } from "@opensend/backend/dataModel"
import { defaultSendChannel } from "@opensend/core/dashboard/send-channels"
import { CHANNELS, CHANNEL_IDS } from "@opensend/core/channels"
import type { Contact, Channel } from "@opensend/core/dashboard/types"

const SEND_CHANNELS = CHANNEL_IDS
const CHANNEL_ITEMS = SEND_CHANNELS.map((value) => ({
  value,
  label: CHANNELS[value].label,
}))
export function SendMessageAction({ contact }: { contact?: Contact }) {
  const [open, setOpen] = React.useState(false)
  const { canWrite } = useTeamRole()
  return (
    <>
      <Button
        variant="outline"
        disabled={!canWrite}
        onClick={() => setOpen(true)}
      >
        <SendIcon />
        Send message
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Send message</DialogTitle>
            <DialogDescription>
              Choose the contact and sender. On WhatsApp, send an approved
              template right here, or continue to the conversation.
            </DialogDescription>
          </DialogHeader>
          {open ? (
            <StartConversationForm
              contact={contact}
              onStarted={() => setOpen(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
function StartConversationForm({
  contact,
  onStarted,
}: {
  contact?: Contact
  onStarted: () => void
}) {
  const router = useRouter()
  const { activeTeamId } = useWorkspace()
  const [search, setSearch] = React.useState("")
  const contacts = useContactSearch(search, !contact)
  const [contactId, setContactId] = React.useState(contact?.id)
  const connected = useTeamQuery(api.conversations.connectedChannels, {
    sending: true,
  })
  const [chosenChannel, setChannel] = React.useState<Channel>()
  const [pickedContact, setPickedContact] =
    React.useState<(typeof contacts)[number]>()
  const selectedContact = contact ?? pickedContact
  const channel = defaultSendChannel(connected, selectedContact, chosenChannel)
  const [accountId, setAccountId] = React.useState<string>()
  const [pending, setPending] = React.useState(false)
  const start = useMutation(api.conversations.start)
  const reply = useMutation(api.conversations.reply)
  const [sendingTemplate, setSendingTemplate] = React.useState(false)
  const formId = React.useId()
  const accounts = useTeamList(
    api.meta.connect.listAccounts,
    api.meta.connect.countAccounts,
    { channel: channel === "email" ? undefined : channel }
  )
  const sender = accounts.pageRows.find((row) => row._id === accountId)
  const items = accounts.pageRows
    .filter(
      (row) =>
        row.status === "active" &&
        (row.channel !== "whatsapp" || row.registeredAt !== undefined)
    )
    .map((row) => ({
      value: row._id,
      label: `${row.displayName || row.handle} · ${row.handle}`,
    }))
  const contactItems = contacts.map((row) => ({
    value: row.id,
    label: contactIdentity(row).label,
  }))
  const selected = selectedContact
    ? {
        value: selectedContact.id,
        label: contactIdentity(selectedContact).label,
      }
    : contactItems.find((item) => item.value === contactId)
  const ready =
    !!activeTeamId && connected !== undefined && !!channel && !!contactId
  /** Opens (or finds) the thread on the chosen sender. */
  async function thread() {
    return await start({
      organizationId: activeTeamId!,
      contactId: contactId as Id<"contacts">,
      channel: channel!,
      ...(channel !== "email"
        ? { accountId: accountId as Id<"channelAccounts"> }
        : {}),
    })
  }
  return (
    <div className="flex flex-col gap-4">
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault()
          if (!ready || pending) return
          setPending(true)
          try {
            const id = await thread()
            onStarted()
            router.push(threadHref(id))
          } catch (error) {
            toast.add({ type: "error", title: actionError(error) })
          } finally {
            setPending(false)
          }
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="send-contact">Contact</FieldLabel>
            <OptionSelect
              id="send-contact"
              value={contactId}
              selectedItem={selected}
              items={contact ? [selected!] : contactItems}
              onChange={(id) => {
                setContactId(id)
                setPickedContact(contacts.find((contact) => contact.id === id))
                setChannel(undefined)
                setAccountId(undefined)
              }}
              disabled={!!contact}
              search={
                contact
                  ? undefined
                  : { onChange: setSearch, placeholder: "Search contacts…" }
              }
              placeholder="Choose a contact"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="send-channel">Channel</FieldLabel>
            <OptionSelect
              id="send-channel"
              value={channel}
              items={CHANNEL_ITEMS.filter((item) =>
                connected?.includes(item.value)
              )}
              selectedItem={CHANNEL_ITEMS.find(
                (item) => item.value === channel
              )}
              disabled={connected === undefined || !connected.length}
              placeholder={
                connected === undefined
                  ? "Loading channels…"
                  : "Choose a channel"
              }
              onChange={(value) => {
                setChannel(value as Channel)
                setAccountId(undefined)
              }}
            />
          </Field>
          {connected !== undefined && !connected.length ? (
            <FieldDescription>
              Connect a sending channel in Channels to send a message.
            </FieldDescription>
          ) : null}
          {channel && channel !== "email" ? (
            <Field>
              <FieldLabel htmlFor="send-account">Sender</FieldLabel>
              <OptionSelect
                id="send-account"
                value={accountId}
                items={items}
                onChange={setAccountId}
                placeholder="Choose a sender"
              />
              <ListPagination
                {...accounts.pagination}
                embedded
                noun="account"
              />
              <FieldDescription>
                {channel === "whatsapp"
                  ? "Outside the 24-hour window, WhatsApp only delivers an approved template."
                  : "Choose the account where this contact has messaged you. Meta allows replies up to 7 days after their last message."}
              </FieldDescription>
            </Field>
          ) : null}
        </FieldGroup>
      </form>
      {channel === "whatsapp" && accountId && sender ? (
        <TemplateSendForm
          key={accountId}
          idPrefix="send"
          wabaId={sender.wabaId}
          accountId={accountId as Id<"channelAccounts">}
          sending={sendingTemplate}
          onSend={async (template) => {
            if (!ready || sendingTemplate) return false
            setSendingTemplate(true)
            try {
              const id = await thread()
              await reply({ id, template })
              toast.add({ type: "success", title: "Template sent" })
              return true
            } catch (error) {
              toast.add({ type: "error", title: actionError(error) })
              return false
            } finally {
              setSendingTemplate(false)
            }
          }}
          onSent={onStarted}
        />
      ) : null}
      <Button
        type="submit"
        form={formId}
        variant={channel === "whatsapp" && accountId ? "outline" : "default"}
        disabled={
          !ready ||
          (channel !== "email" && !accountId) ||
          pending ||
          sendingTemplate
        }
      >
        <ArrowRightIcon data-icon="inline-start" />
        Continue to conversation
      </Button>
    </div>
  )
}
