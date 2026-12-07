"use client"
import * as React from "react"
import {
  FileTextIcon,
  SendIcon,
  TriangleAlertIcon,
  PlusIcon,
  SmileIcon,
  PaperclipIcon,
} from "lucide-react"
import { FileUploadField } from "@/components/dashboard/file-upload"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog"
import { toast } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { OptionSelect } from "@/components/dashboard/primitives"
import { actionError } from "@opensend/core/action-error"
import {
  canReply,
  canTeammateReply,
  replySender,
} from "@opensend/core/dashboard/conversations"
import { CHANNELS } from "@opensend/core/channels"
import { defaultFromAddress } from "@opensend/core/dashboard/format"
import { useDomainOptions } from "@/lib/domains/use-domains"
import { senderDomainSearch } from "@opensend/core/dashboard/sender-options"
import { useClock } from "@/lib/time/use-clock"
import {
  useApprovedTemplates,
  useConversationCommands,
  useTemplateInputs,
  type ConversationDetail,
} from "@/lib/messages/use-messages"
import type { Id } from "@opensend/backend/dataModel"
import { AdvancedComposer } from "./advanced-composer"

/** Text when the channel allows it; on WhatsApp after the window closes,
    an approved template with its variables. Messenger and Instagram stay
    open to a teammate for 7 days after the customer's last message. */
export function ConversationComposer({
  detail,
}: {
  detail: ConversationDetail
}) {
  const now = useClock()
  const { conversation } = detail
  const open = now === null || canTeammateReply(conversation, now)
  // Messenger and Instagram past the 24 hours: still open to a teammate for
  // 7 days after the customer's last message (sent as a human agent).
  const humanAgent = now !== null && open && !canReply(conversation, now)
  return (
    <div className="max-h-[45svh] shrink-0 overflow-y-auto border-t border-border bg-background p-3">
      {open ? (
        <div className="flex flex-col gap-2">
          {humanAgent ? (
            <p className="text-small text-muted-foreground">
              Past 24 hours: Meta lets a teammate reply for 7 days after the
              customer&apos;s last message. It goes out as a human-agent reply,
              which needs the Human Agent permission on your Meta app.
            </p>
          ) : null}
          <TextComposer detail={detail} />
        </div>
      ) : conversation.channel === "whatsapp" ? (
        <TemplateComposer detail={detail} />
      ) : (
        <Alert>
          <AlertTitle>The 7-day reply window is closed.</AlertTitle>
          <AlertDescription>
            Meta allows replies on {CHANNELS[conversation.channel].label} only
            within 7 days of the customer&apos;s last message. Wait for them to
            write again.
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}

function useSend() {
  const { reply } = useConversationCommands()
  const [sending, setSending] = React.useState(false)
  return {
    sending,
    async send(args: Parameters<typeof reply>[0]) {
      setSending(true)
      try {
        await reply(args)
        return true
      } catch (error) {
        toast.add({ type: "error", title: actionError(error) })
        return false
      } finally {
        setSending(false)
      }
    },
  }
}

function TextComposer({ detail }: { detail: ConversationDetail }) {
  const { conversation } = detail
  const email = conversation.channel === "email"
  const { typing } = useConversationCommands()
  const lastTyping = React.useRef({ id: conversation._id, at: 0 })
  function indicateTyping(on: boolean) {
    if (email || (!on && conversation.channel === "whatsapp")) return
    if (
      on &&
      lastTyping.current.id === conversation._id &&
      Date.now() - lastTyping.current.at < 20_000
    )
      return
    lastTyping.current = { id: conversation._id, at: on ? Date.now() : 0 }
    void typing({ id: conversation._id, on }).catch(() => undefined)
  }
  const [advanced, setAdvanced] = React.useState(false)
  const [templateOpen, setTemplateOpen] = React.useState(false)
  const [attachmentsOpen, setAttachmentsOpen] = React.useState(false)
  const [emojiOpen, setEmojiOpen] = React.useState(false)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [text, setText] = React.useState("")
  const [fileId, setFileId] = React.useState<Id<"storedFiles">>()
  const [filename, setFilename] = React.useState("")
  const { sending, send } = useSend()
  const [domainSearch, setDomainSearch] = React.useState("")
  const domains = useDomainOptions(
    { status: "verified", search: senderDomainSearch(domainSearch) },
    email
  )
  const senders = domains.map((domain) => defaultFromAddress(domain.name))
  const [from, setFrom] = React.useState<string>()
  const sender = from ?? replySender(detail.lastEmail?.to ?? [], senders)
  const senderItems = senders.map((value) => ({ value, label: value }))

  async function submit(event?: React.FormEvent) {
    event?.preventDefault()
    if ((!text.trim() && !fileId) || sending) return
    if (
      await send({
        id: conversation._id,
        text,
        fileId,
        ...(email ? { from: sender } : {}),
      })
    ) {
      setText("")
      setFileId(undefined)
      setFilename("")
    }
  }
  return (
    <>
      <form onSubmit={submit} className="flex flex-col gap-3">
        {fileId ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setFileId(undefined)
              setFilename("")
            }}
          >
            Remove {filename}
          </Button>
        ) : null}
        {email ? (
          <OptionSelect
            size="sm"
            aria-label="From"
            value={sender}
            onChange={setFrom}
            items={senderItems}
            selectedItem={sender ? { value: sender, label: sender } : undefined}
            search={{
              onChange: setDomainSearch,
              placeholder: "Search domains…",
            }}
            placeholder="Choose a sender"
          />
        ) : null}
        {/* The text takes the full width; the tools and Send sit below it. */}
        <InputGroup>
          <InputGroupTextarea
            className="max-h-36 min-h-10 w-full overflow-y-auto"
            aria-label="Reply"
            placeholder={
              email ? `Reply to ${detail.handle}…` : "Type a message"
            }
            value={text}
            rows={1}
            onChange={(event) => {
              setText(event.target.value)
              if (event.target.value) indicateTyping(true)
            }}
            onBlur={() => indicateTyping(false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
                void submit()
            }}
          />
          <InputGroupAddon align="block-end" className="gap-1">
            <Popover open={menuOpen} onOpenChange={setMenuOpen}>
              <PopoverTrigger
                render={
                  <InputGroupButton
                    type="button"
                    size="icon-sm"
                    aria-label="More message options"
                  />
                }
              >
                <PlusIcon />
              </PopoverTrigger>
              <PopoverContent align="start" side="top">
                {email || conversation.channel === "whatsapp" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setAttachmentsOpen(true)
                      setMenuOpen(false)
                    }}
                  >
                    <PaperclipIcon />
                    Attach file
                  </Button>
                ) : null}
                {conversation.channel === "whatsapp" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setAdvanced(true)
                      setMenuOpen(false)
                    }}
                  >
                    Interactive message
                  </Button>
                ) : null}
              </PopoverContent>
            </Popover>
            {/* Templates are sent often, so they skip the menu. */}
            {conversation.channel === "whatsapp" ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <InputGroupButton
                      type="button"
                      size="icon-sm"
                      aria-label="Send template"
                      onClick={() => setTemplateOpen(true)}
                    />
                  }
                >
                  <FileTextIcon />
                </TooltipTrigger>
                <TooltipContent>Send template</TooltipContent>
              </Tooltip>
            ) : null}
            <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
              <PopoverTrigger
                render={
                  <InputGroupButton
                    type="button"
                    size="icon-sm"
                    aria-label="Emoji"
                  />
                }
              >
                <SmileIcon />
              </PopoverTrigger>
              <PopoverContent side="top" className="grid grid-cols-6 gap-1">
                {[
                  "😀",
                  "😊",
                  "😂",
                  "❤️",
                  "👍",
                  "🙏",
                  "🎉",
                  "👋",
                  "✅",
                  "🔥",
                  "📦",
                  "✨",
                  "😅",
                  "😎",
                  "🙌",
                  "🤝",
                  "💬",
                  "💚",
                ].map((emoji) => (
                  <Button
                    key={emoji}
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Insert ${emoji}`}
                    onClick={() => {
                      setText((current) => current + emoji)
                      setEmojiOpen(false)
                    }}
                  >
                    {emoji}
                  </Button>
                ))}
              </PopoverContent>
            </Popover>
            <InputGroupButton
              type="submit"
              variant="default"
              size="sm"
              className="ml-auto"
              disabled={
                (!text.trim() && !fileId) ||
                sending ||
                (email && (!sender || !text.trim()))
              }
            >
              <SendIcon data-icon="inline-start" />
              Send
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </form>
      <Dialog open={attachmentsOpen} onOpenChange={setAttachmentsOpen}>
        <DialogContent>
          <DialogTitle>Attach file</DialogTitle>
          <FileUploadField
            label="Attach file"
            use={email ? "email" : "whatsapp"}
            from={conversation.accountId}
            disabled={sending}
            onRemoved={() => {
              setFileId(undefined)
              setFilename("")
            }}
            onUploaded={(id, file) => {
              setFileId(id)
              setFilename(file.name)
            }}
          />
          <DialogFooter>
            <Button
              type="button"
              disabled={!fileId}
              onClick={() => setAttachmentsOpen(false)}
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={templateOpen} onOpenChange={setTemplateOpen}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-lg">
          <DialogTitle>Send approved template</DialogTitle>
          <TemplateComposer
            detail={detail}
            windowClosed={false}
            onSent={() => setTemplateOpen(false)}
          />
        </DialogContent>
      </Dialog>
      <AdvancedComposer
        detail={detail}
        open={advanced}
        onOpenChange={setAdvanced}
      />
    </>
  )
}

export function TemplateComposer({
  detail,
  windowClosed = true,
  onSent,
}: {
  detail: ConversationDetail
  windowClosed?: boolean
  onSent?: () => void
}) {
  const { conversation } = detail
  const { sending, send } = useSend()
  return (
    <TemplateSendForm
      wabaId={detail.account?.wabaId}
      accountId={conversation.accountId}
      conversationId={conversation._id}
      windowClosed={windowClosed}
      sending={sending}
      onSend={(template) => send({ id: conversation._id, template })}
      onSent={onSent}
    />
  )
}

export type TemplateChoice = {
  id: Id<"templates">
  headerFileId?: Id<"storedFiles">
  variables: Record<string, string>
}

/** An approved WhatsApp template of the sending number, its header file and
    variables. `onSend` sends it and says whether it went. `idPrefix` keeps
    the fields' ids apart when a second form is open over the inbox. */
export function TemplateSendForm({
  wabaId,
  accountId,
  conversationId,
  windowClosed = false,
  idPrefix = "reply",
  sending,
  onSend,
  onSent,
}: {
  wabaId: string | null | undefined
  accountId: Id<"channelAccounts"> | undefined
  conversationId?: Id<"conversations">
  windowClosed?: boolean
  idPrefix?: string
  sending: boolean
  onSend: (template: TemplateChoice) => Promise<boolean>
  onSent?: () => void
}) {
  const [search, setSearch] = React.useState("")
  const [templateId, setTemplateId] = React.useState<string>()
  const [values, setValues] = React.useState<Record<string, string>>({})
  const templates = useApprovedTemplates(wabaId, search)
  const inputs = useTemplateInputs(
    conversationId ? { id: conversationId } : { accountId },
    templateId
  )
  const variables = inputs?.variables.filter((key) => key !== "header_media")
  const header = inputs?.header
  const [headerFileId, setHeaderFileId] = React.useState<Id<"storedFiles">>()
  const [headerUploading, setHeaderUploading] = React.useState(false)
  const items = templates.map((row) => ({
    value: row._id,
    label: `${row.name} · ${row.whatsapp?.language ?? ""}`,
  }))
  const missing =
    (variables ?? []).some((key) => !values[key]?.trim()) ||
    !!(header && !header.sampleFileId && !headerFileId)

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!templateId || !inputs || missing || headerUploading || sending)
          return
        const sent = await onSend({
          id: templateId as Id<"templates">,
          headerFileId,
          variables: Object.fromEntries(
            (variables ?? []).map((key) => [key, values[key] ?? ""])
          ),
        })
        if (sent) {
          onSent?.()
          setTemplateId(undefined)
          setValues({})
          setHeaderFileId(undefined)
          setHeaderUploading(false)
        }
      }}
    >
      {windowClosed ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertTitle>The 24-hour window is closed.</AlertTitle>
          <AlertDescription>Send an approved template.</AlertDescription>
        </Alert>
      ) : null}
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-template`}>Template</FieldLabel>
          <OptionSelect
            id={`${idPrefix}-template`}
            className="w-full"
            value={templateId}
            onChange={(value) => {
              setTemplateId(value)
              setValues({})
              setHeaderFileId(undefined)
              setHeaderUploading(false)
            }}
            items={items}
            search={{ onChange: setSearch, placeholder: "Search templates…" }}
            placeholder="Choose an approved template"
          />
        </Field>
        {header ? (
          <FileUploadField
            key={templateId}
            label={`Header ${header.format.toLowerCase()}`}
            use="whatsapp"
            from={accountId}
            disabled={sending}
            required={!header.sampleFileId}
            accept={
              header.format === "IMAGE"
                ? "image/jpeg,image/png"
                : header.format === "VIDEO"
                  ? "video/mp4,video/3gpp"
                  : undefined
            }
            onUploaded={setHeaderFileId}
            onUploadingChange={setHeaderUploading}
            onRemoved={() => setHeaderFileId(undefined)}
          />
        ) : null}
        {(variables ?? []).map((key) => (
          <Field key={key}>
            <FieldLabel htmlFor={`${idPrefix}-variable-${key}`}>
              {`Variable {{${key}}}`}
            </FieldLabel>
            <Input
              id={`${idPrefix}-variable-${key}`}
              value={values[key] ?? ""}
              onChange={(event) =>
                setValues((current) => ({
                  ...current,
                  [key]: event.target.value,
                }))
              }
            />
          </Field>
        ))}
      </FieldGroup>
      <Button
        type="submit"
        className="self-end"
        disabled={
          !templateId || !inputs || missing || headerUploading || sending
        }
      >
        <SendIcon data-icon="inline-start" />
        Send template
      </Button>
    </form>
  )
}
