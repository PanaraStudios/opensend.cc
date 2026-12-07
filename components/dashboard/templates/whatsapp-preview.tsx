"use client"

import * as React from "react"
import {
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  ImageIcon,
  MapPinIcon,
  PhoneIcon,
  ReplyIcon,
  VideoIcon,
  type LucideIcon,
} from "lucide-react"

import { api } from "@opensend/backend/api"
import { useTeamQuery } from "@/components/auth/workspace"
import { ConversationImage } from "@/components/dashboard/conversation/media"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { MediaViewer } from "@/components/ui/media-viewer"
import { Message, MessageContent } from "@/components/ui/message"
import { Separator } from "@/components/ui/separator"
import { safeMessageUrl } from "@opensend/core/dashboard/conversation-content"
import { type RenderedTemplate } from "@opensend/core/meta/templates"
import { cn } from "@/lib/utils"

const HEADER_ICONS: Partial<
  Record<NonNullable<RenderedTemplate["header"]>["format"], LucideIcon>
> = {
  IMAGE: ImageIcon,
  VIDEO: VideoIcon,
  DOCUMENT: FileTextIcon,
  LOCATION: MapPinIcon,
}
const BUTTON_ICONS: Partial<Record<string, LucideIcon>> = {
  QUICK_REPLY: ReplyIcon,
  URL: ExternalLinkIcon,
  PHONE_NUMBER: PhoneIcon,
  COPY_CODE: CopyIcon,
}

/** One customer-facing template view. Embedded content inherits the Inbox
 * bubble's colors without adding another bubble or card around it. */
export function WhatsAppTemplatePreview({
  rendered,
  embedded = false,
  className,
  showButtons = true,
  showHeader = true,
}: {
  rendered: RenderedTemplate
  embedded?: boolean
  className?: string
  showButtons?: boolean
  showHeader?: boolean
}) {
  const content = (
    <div
      className={cn("flex flex-col gap-1.5", embedded && className)}
      data-testid="whatsapp-preview"
    >
      {showHeader && rendered.header ? (
        <HeaderMedia header={rendered.header} />
      ) : null}
      {showHeader &&
      rendered.header?.format === "TEXT" &&
      rendered.header.text ? (
        <p className="font-semibold whitespace-pre-wrap">
          {rendered.header.text}
        </p>
      ) : null}
      <p
        className={cn(
          "whitespace-pre-wrap",
          !rendered.body && "text-muted-foreground"
        )}
      >
        {rendered.body || "Your message"}
      </p>
      {rendered.footer ? (
        <p
          className={cn(
            "text-xs",
            embedded ? "opacity-70" : "text-muted-foreground"
          )}
        >
          {rendered.footer}
        </p>
      ) : null}
      {rendered.cards?.length ? (
        <div className="flex max-w-full gap-2 overflow-x-auto">
          {rendered.cards.map((card, index) => (
            <div key={index} className="w-56 shrink-0">
              <WhatsAppTemplatePreview
                rendered={card}
                embedded
                showButtons={showButtons}
              />
            </div>
          ))}
        </div>
      ) : null}
      {(showButtons ? rendered.buttons : []).map((button, index) => {
        const Icon = BUTTON_ICONS[button.type]
        return (
          <div key={index} className="flex flex-col gap-1.5">
            <Separator />
            <div
              className={cn(
                "flex min-w-40 items-center justify-center gap-1.5",
                !embedded && "text-primary"
              )}
            >
              {Icon ? <Icon className="size-4 shrink-0" /> : null}
              {button.text}
            </div>
          </div>
        )
      })}
    </div>
  )
  if (embedded) return content
  return (
    <Message className={className}>
      <MessageContent>
        <Bubble variant="outline" className="max-w-[90%]">
          <BubbleContent>{content}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

const FILE_PREFIX = "opensend-file:"

/** A media header shows its file; one that cannot be shown (a document, a
 * Meta review handle, a file still loading) keeps the format's icon. */
function HeaderMedia({
  header,
}: {
  header: NonNullable<RenderedTemplate["header"]>
}) {
  const { format, media } = header
  const visual = format === "IMAGE" || format === "VIDEO"
  if (visual && media?.startsWith(FILE_PREFIX))
    return (
      <StoredHeaderMedia format={format} id={media.slice(FILE_PREFIX.length)} />
    )
  return (
    <HeaderMediaView
      format={format}
      src={visual ? safeMessageUrl(media) : undefined}
    />
  )
}

/** Our own upload reads its URL through the active team. */
function StoredHeaderMedia({
  format,
  id,
}: {
  format: "IMAGE" | "VIDEO"
  id: string
}) {
  const src = useTeamQuery(
    api.storage.files.previewUrl,
    { id },
    { optional: true }
  )
  return <HeaderMediaView format={format} src={src ?? undefined} />
}

function HeaderMediaView({
  format,
  src,
}: {
  format: NonNullable<RenderedTemplate["header"]>["format"]
  src?: string
}) {
  const [failed, setFailed] = React.useState<string>()
  const [open, setOpen] = React.useState(false)
  const Icon = HEADER_ICONS[format]
  const box =
    "aspect-[1.91/1] w-56 max-w-full overflow-hidden rounded-lg bg-muted"
  // Like WhatsApp, a loaded photo or video keeps its own shape and fills the
  // bubble's width; only very tall ones are capped and cropped.
  const natural =
    "block h-auto max-h-[28rem] w-full min-w-56 max-w-full rounded-lg bg-muted object-cover"
  const label = `${format.toLowerCase()} header`
  if (src && failed !== src && format === "IMAGE")
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          className="block h-auto w-full max-w-full min-w-56 cursor-zoom-in overflow-hidden rounded-lg p-0"
          aria-label="Open header image"
          onClick={() => setOpen(true)}
        >
          <ConversationImage
            src={src}
            alt={label}
            width={448}
            height={234}
            loading="lazy"
            onError={() => setFailed(src)}
            className={natural}
          />
        </Button>
        <MediaViewer
          items={[{ id: src, src, type: "image" }]}
          selectedId={open ? src : null}
          onClose={() => setOpen(false)}
        />
      </>
    )
  if (src && failed !== src && format === "VIDEO")
    return (
      <video
        src={src}
        aria-label={label}
        className={natural}
        controls
        playsInline
        preload="metadata"
        onError={() => setFailed(src)}
      />
    )
  if (!Icon) return null
  return (
    <div
      className={cn(
        box,
        "flex items-center justify-center text-muted-foreground"
      )}
      aria-label={label}
    >
      <Icon className="size-8" />
    </div>
  )
}
