"use node"
import { readFile } from "../storage/objects"
import { v, ConvexError } from "convex/values"
import { action, internalAction, type ActionCtx } from "../_generated/server"
import { internal } from "../_generated/api"
import type { Id } from "../_generated/dataModel"
import { callerValue, type Caller } from "../api/caller"
import { decryptSecret } from "../secrets"
import { friendly, graph, graphFailure, graphLocalOrigin } from "../meta/graph"
import { publicFetch } from "@opensend/core/net/public-fetch"
import { MetaError, metaErrorReason } from "@opensend/core/meta/errors"
import { editableAtMeta } from "./rows"
import {
  TEMPLATE_FIELDS,
  TEMPLATE_STATUSES,
  TEMPLATE_CATEGORIES,
  readMetaTemplates,
  templateProblems,
  templateMediaHeader,
  type TemplateComponent,
} from "@opensend/core/meta/templates"

/* Graph calls for WhatsApp templates
   (https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api):
   publishing submits the draft (`POST /{waba}/message_templates`, or
   `POST /{template-id}` for an edit), deleting removes it at Meta first
   (`DELETE /{waba}/message_templates?name=&hsm_id=`), and a sync reads
   every template a WABA has (`GET /{waba}/message_templates`, paged). The
   dashboard's actions check the caller may write to the team; the REST
   API's check its caller. */

type Access = {
  connectionId: Id<"metaConnections">
  encryptedToken: string
  graphVersion: string
  appId: string
}

/** Meta caps a sync at 6000 templates per WABA; pages of 100. */
const PAGE_SIZE = 100
const MAX_PAGES = 60
/** Media header samples: Meta takes JPEG, PNG, MP4 and PDF files. */
const SAMPLE_TYPES = ["image/jpeg", "image/png", "video/mp4", "application/pdf"]
const SAMPLE_BYTES = 16 * 1024 * 1024

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const oneOf = <T extends string>(values: readonly T[], value: unknown) =>
  values.find((known) => known === value)

/** Uploads a media header's sample URL through Meta's Resumable Upload API
    (https://developers.facebook.com/docs/graph-api/guides/upload) and
    returns the handle template creation takes. */
async function uploadSample(
  access: Access,
  token: string,
  input: string | { blob: Blob; filename: string }
) {
  let blob: Blob
  if (typeof input === "string") {
    const response = await publicFetch(input, {
      timeoutMs: 30_000,
      maxBytes: SAMPLE_BYTES,
      localOrigin: graphLocalOrigin(),
    })
    if (!response.ok)
      throw new ConvexError(`The sample file returned HTTP ${response.status}`)
    blob = await response.blob()
  } else blob = input.blob
  const type = blob.type.split(";")[0].trim().toLowerCase()
  if (!SAMPLE_TYPES.includes(type) || !blob.size || blob.size > SAMPLE_BYTES)
    throw new ConvexError("Use a JPEG, PNG, MP4 or PDF sample up to 16 MB")
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const session = await graph<{ id?: unknown }>({
    token,
    method: "POST",
    path: `${access.appId}/uploads`,
    query: {
      file_name:
        typeof input === "string"
          ? input.split("/").pop()?.split("?")[0] || "sample"
          : input.filename,
      file_length: bytes.byteLength,
      file_type: type,
    },
    version: access.graphVersion,
  })
  if (typeof session.id !== "string" || !session.id.startsWith("upload:"))
    throw new ConvexError("Meta did not start the sample upload")
  const uploaded = await graph<{ h?: unknown }>({
    token,
    method: "POST",
    path: session.id,
    version: access.graphVersion,
    body: { bytes, contentType: type },
    headers: { authorization: `OAuth ${token}`, file_offset: "0" },
  })
  if (typeof uploaded.h !== "string" || !uploaded.h)
    throw new ConvexError("Meta did not return the sample's handle")
  return uploaded.h
}

/** The components as Meta takes them: a media header's sample URL becomes
    an uploaded handle. */
async function submittable(
  ctx: ActionCtx,
  templateId: Id<"templates">,
  caller: Caller | undefined,
  access: Access,
  token: string,
  components: TemplateComponent[]
) {
  return Promise.all(
    components.map(async (component) => {
      const example = record(component.example)
      const handles = example.header_handle
      const sample = Array.isArray(handles) ? handles[0] : undefined
      if (
        String(component.type).toUpperCase() !== "HEADER" ||
        typeof sample !== "string" ||
        (!/^https?:\/\//.test(sample) && !sample.startsWith("opensend-file:"))
      )
        return component
      let input: string | { blob: Blob; filename: string } = sample
      if (sample.startsWith("opensend-file:")) {
        const file = await ctx.runQuery(
          internal.whatsapp.templates.sampleFile,
          { templateId, id: sample.slice("opensend-file:".length), caller }
        )
        const blob = await readFile(ctx, { fileId: file._id })
        if (!blob) throw new ConvexError("Sample file is missing")
        input = { blob, filename: file.filename ?? "sample" }
      }
      return {
        ...component,
        example: {
          ...example,
          header_handle: [await uploadSample(access, token, input)],
        },
      }
    })
  )
}

async function submitTemplate(
  ctx: ActionCtx,
  templateId: Id<"templates">,
  caller?: Caller
) {
  const target = await ctx.runQuery(internal.whatsapp.templates.submitTarget, {
    templateId,
    caller,
  })
  const { whatsapp, access } = target
  const components = target.components as TemplateComponent[]
  const problems = templateProblems({
    name: target.name,
    language: whatsapp.language,
    category: whatsapp.category,
    parameterFormat: whatsapp.parameterFormat,
    components,
  })
  if (problems.length) throw new ConvexError(problems[0])
  if (!editableAtMeta(whatsapp))
    throw new ConvexError(
      "Meta is reviewing this template. Edit it again once it is approved or rejected."
    )
  await ctx.runMutation(internal.botToolkitAccess.reserveOutbound, {
    organizationId: target.organizationId,
    operation: "templatePublish",
  })
  const token = await decryptSecret(access.encryptedToken)
  await friendly(
    ctx,
    async () => {
      const sent = await submittable(
        ctx,
        templateId,
        caller,
        access,
        token,
        components
      )
      if (!whatsapp.metaTemplateId) {
        const created = await graph<Record<string, unknown>>({
          token,
          method: "POST",
          path: `${whatsapp.wabaId}/message_templates`,
          version: access.graphVersion,
          body: {
            json: {
              name: target.name,
              language: whatsapp.language,
              category: whatsapp.category,
              parameter_format: whatsapp.parameterFormat,
              components: sent,
            },
          },
        })
        const id =
          typeof created.id === "number" ? String(created.id) : created.id
        if (typeof id !== "string" || !id)
          throw new ConvexError("Meta returned no template id")
        await ctx.runMutation(internal.whatsapp.templates.recordSubmission, {
          templateId,
          updatedAt: target.updatedAt,
          metaTemplateId: id,
          metaStatus: oneOf(TEMPLATE_STATUSES, created.status) ?? "PENDING",
          category: oneOf(TEMPLATE_CATEGORIES, created.category),
          components: sent,
          sampleFileId: templateMediaHeader(components)?.sampleFileId as
            Id<"storedFiles"> | undefined,
        })
        return
      }
      // An approved template keeps its category; Meta refuses a change.
      await graph({
        token,
        method: "POST",
        path: whatsapp.metaTemplateId,
        version: access.graphVersion,
        body: {
          json: {
            components: sent,
            parameter_format: whatsapp.parameterFormat,
            ...(whatsapp.metaStatus === "APPROVED"
              ? {}
              : { category: whatsapp.category }),
          },
        },
      })
      /* An edit goes back to review; the status Meta reports now is the
         one sends must respect until its webhook arrives. */
      const current = await graph<Record<string, unknown>>({
        token,
        method: "GET",
        path: whatsapp.metaTemplateId,
        query: { fields: "status,rejected_reason" },
        version: access.graphVersion,
      })
      await ctx.runMutation(internal.whatsapp.templates.recordSubmission, {
        templateId,
        updatedAt: target.updatedAt,
        metaTemplateId: whatsapp.metaTemplateId,
        metaStatus: oneOf(TEMPLATE_STATUSES, current.status) ?? "PENDING",
        components: sent,
        sampleFileId: templateMediaHeader(components)?.sampleFileId as
          Id<"storedFiles"> | undefined,
      })
    },
    access.connectionId
  )
  return null
}

/** Explains Meta's refusal of a delete for want of access to the WABA:
    names the token's system user, the account, and what Meta says that
    user holds on it, as a person with a similar name holding Full control
    is easy to mistake for it. Each lookup is best effort; a failed one
    leaves its part generic. Meta lists the users of the business that owns
    the WABA, so a system user it does not list may belong to another
    business the WABA is shared with; the message says only what Meta
    lists, and ends with Meta's own reason. */
async function deleteNeedsWabaAccess(
  token: string,
  wabaId: string,
  version: string,
  reason: string
) {
  const read = (path: string, query: Record<string, string>) =>
    graph<Record<string, unknown>>({
      token,
      method: "GET",
      path,
      query,
      version,
    }).catch(() => ({}) as Record<string, unknown>)
  const [me, waba] = await Promise.all([
    read("me", { fields: "id,name" }),
    read(wabaId, { fields: "name,owner_business_info" }),
  ])
  const owner = record(waba.owner_business_info).id
  const [assigned, systemUsers] = await Promise.all([
    typeof owner === "string"
      ? read(`${wabaId}/assigned_users`, { business: owner }).then(
          (result) => result.data
        )
      : undefined,
    // The system users of the account's business, each with its role.
    read(`${wabaId}/system_users`, {}).then((result) => result.data),
  ])
  /* Meta may give the app its own id for the user: the name then tells.
     A lookup that failed has neither, and matches no one. */
  const myself = (entries: Record<string, unknown>[]) =>
    entries.find((entry) => typeof me.id === "string" && entry.id === me.id) ??
    entries.find(
      (entry) => typeof me.name === "string" && entry.name === me.name
    )
  const named = (name: unknown, id: unknown) =>
    typeof name === "string" && typeof id === "string"
      ? `"${name}" (ID ${id})`
      : undefined
  const user = named(me.name, me.id)
  const account = named(waba.name, wabaId)
  const holders = Array.isArray(assigned) ? assigned.map(record) : undefined
  const mine = user && holders ? myself(holders) : undefined
  const member =
    user && Array.isArray(systemUsers)
      ? (myself(systemUsers.map(record)) ?? null)
      : undefined
  const tasks = Array.isArray(mine?.tasks)
    ? mine.tasks.filter((task): task is string => typeof task === "string")
    : []
  const names = holders
    ?.map((entry) => entry.name)
    .filter((name): name is string => typeof name === "string")
  const where = account
    ? `WhatsApp account ${account}`
    : "this WhatsApp account"
  const who = user ? `system user ${user}` : "a system user"
  /* Business Settings keeps two asset kinds apart: "WhatsApp accounts" are
     the phone numbers, "Messaging accounts" the WhatsApp Business Accounts
     that hold the templates. A system user with only the number assigned
     sends and syncs, and is refused here. */
  const fix = `In Meta Business Settings, open Users → System users, pick ${user ?? "that user"}, Assign assets → Messaging accounts (not WhatsApp accounts: those are the phone numbers) → ${account ?? "this account"} → Full control, then delete again.`
  const manual =
    "Or delete the template in WhatsApp Manager and use Sync from Meta here."
  const said = `Meta said: "${reason}".`
  if (mine)
    return [
      `Meta won't let OpenSend delete templates on ${where}. The connected token belongs to ${who}, which Meta lists on that account with ${tasks.length ? tasks.join(", ") : "no tasks"}.`,
      tasks.includes("MANAGE")
        ? "That is Full control, so the assignment is not what Meta refused."
        : fix,
      manual,
      said,
    ].join(" ")
  return [
    `Meta won't let OpenSend delete templates on ${where}: the connected token belongs to ${who}, ${user && holders ? "which Meta does not list on that account" : "which may not be assigned to that account"}.`,
    names?.length
      ? `Only ${names.join(", ")} ${names.length === 1 ? "is" : "are"} assigned now.`
      : "",
    member
      ? `It is ${member.role === "ADMIN" ? "an admin" : "an employee"} system user of the account's business; deleting needs this account assigned to it all the same.`
      : member === null
        ? "It is not a system user of the business that owns this account: assign it in its own business, and have the owner share the account with that business with Full control."
        : "",
    fix,
    member === undefined
      ? "If that system user belongs to another business than the account's owner, the owner has to share the account with that business with Full control."
      : "",
    manual,
    said,
  ]
    .filter(Boolean)
    .join(" ")
}

type DeleteTarget = {
  name: string
  language: string
  wabaId: string
  metaTemplateId: string
}

/** Meta's refusals for want of access: 100 with "Need permission on either
    WhatsApp Business Account or owner/shared business", and the permission
    errors (10, 200 to 299). */
const accessRefused = (error: MetaError) =>
  (error.code === 100 &&
    /need permission on either whatsapp business account/i.test(
      error.message
    )) ||
  error.code === 10 ||
  (error.code !== undefined && error.code >= 200 && error.code < 300)

/** A refusal that stands: one a retry, a wait or a new token would not
    change. Anything else says nothing about the template. */
const refused = (error: unknown): error is MetaError =>
  error instanceof MetaError && error.action === "final"

/** The account's templates with exactly this name, as Meta has them now, or
    null when Meta would not say. Meta's `name` filter also matches longer
    names, so a listing cut short proves nothing about this one. */
async function templatesNamed(
  token: string,
  target: DeleteTarget,
  version: string
) {
  try {
    const result = await graph<Record<string, unknown>>({
      token,
      method: "GET",
      path: `${target.wabaId}/message_templates`,
      query: {
        name: target.name,
        fields: "id,name,language,status",
        limit: PAGE_SIZE,
      },
      version,
    })
    // Anything but a list is no answer, and must not read as "none".
    if (!Array.isArray(result.data)) return null
    const found = readMetaTemplates(result.data).filter(
      (template) => template.name === target.name
    )
    const complete = typeof record(result.paging).next !== "string"
    return { found, complete }
  } catch {
    return null
  }
}

/** Deletes a template at Meta
    (`DELETE /{waba}/message_templates?name=&hsm_id=`; with the id, only
    this language's template goes). When Meta refuses, the account is asked
    what it holds under the name, since the refusal often is about the id
    and not the token: a template deleted and made again in WhatsApp Manager
    has a new id, and one Meta no longer has leaves nothing to delete.
    Returning means nothing is left at Meta; an error Meta may not repeat
    (a rate limit, an outage, a refused token) is thrown as it came, before
    anything is concluded from it. */
async function deleteAtMeta(
  token: string,
  target: DeleteTarget,
  version: string
) {
  const remove = (query: { name: string; hsm_id?: string }) =>
    graph({
      token,
      method: "DELETE",
      path: `${target.wabaId}/message_templates`,
      query,
      version,
    })
  let refusal: MetaError
  try {
    await remove({ name: target.name, hsm_id: target.metaTemplateId })
    return
  } catch (error) {
    if (!refused(error)) throw error
    refusal = error
  }
  const listed = await templatesNamed(token, target, version)
  const here =
    listed?.found.find((template) => template.id === target.metaTemplateId) ??
    listed?.found.find((template) => template.language === target.language)
  // Meta has no such template on this account: only the row is left.
  if (
    listed?.complete &&
    (!here || here.status === "PENDING_DELETION" || here.status === "DELETED")
  )
    return
  if (here && here.id !== target.metaTemplateId)
    try {
      await remove({ name: target.name, hsm_id: here.id })
      return
    } catch (error) {
      if (!refused(error)) throw error
      refusal = error
    }
  if (!accessRefused(refusal)) throw refusal
  /* Meta documents the delete by name as well as by id. With one language
     under the name both remove the same single template, so the other form
     is tried before giving up. */
  if (here && listed?.complete && listed.found.length === 1)
    try {
      await remove({ name: target.name })
      return
    } catch (error) {
      if (!refused(error) || !accessRefused(error)) throw error
    }
  throw new ConvexError(
    await deleteNeedsWabaAccess(
      token,
      target.wabaId,
      version,
      metaErrorReason(refusal)
    )
  )
}

/** Deletes a template at Meta, then here. The row stays whenever the
    template may still exist at Meta. */
async function deleteTemplate(
  ctx: ActionCtx,
  templateId: Id<"templates">,
  caller?: Caller
) {
  const target = await ctx.runQuery(internal.whatsapp.templates.deleteTarget, {
    templateId,
    caller,
  })
  const { access, metaTemplateId } = target
  if (metaTemplateId && access)
    await friendly(
      ctx,
      async () =>
        deleteAtMeta(
          await decryptSecret(access.encryptedToken),
          { ...target, metaTemplateId },
          access.graphVersion
        ),
      access.connectionId
    )
  await ctx.runMutation(internal.whatsapp.templates.removeLocal, {
    templateId,
  })
  return null
}

/** Reads every template of a WABA from Meta into the team's templates.
    Returns how many Meta listed; a WABA that is not connected syncs none. */
async function syncWaba(ctx: ActionCtx, wabaId: string) {
  const target = await ctx.runQuery(internal.whatsapp.templates.syncTarget, {
    wabaId,
  })
  if (!target) return 0
  const { organizationId, access } = target
  const token = await decryptSecret(access.encryptedToken)
  const syncedAt = Date.now()
  let after: string | undefined
  let count = 0
  const seenMetaIds: string[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await friendly(
      ctx,
      () =>
        graph<Record<string, unknown>>({
          token,
          method: "GET",
          path: `${wabaId}/message_templates`,
          query: { fields: TEMPLATE_FIELDS, limit: PAGE_SIZE, after },
          version: access.graphVersion,
        }),
      access.connectionId
    )
    const templates = readMetaTemplates(result.data)
    await ctx.runMutation(internal.whatsapp.templates.upsertSynced, {
      organizationId,
      wabaId,
      syncedAt,
      templates,
    })
    seenMetaIds.push(...templates.map((template) => template.id))
    count += templates.length
    const paging = record(result.paging)
    const cursor = record(paging.cursors).after
    if (typeof paging.next !== "string" || typeof cursor !== "string") {
      // Only a complete listing can say which templates Meta dropped.
      await ctx.runMutation(internal.whatsapp.templates.finishSync, {
        organizationId,
        wabaId,
        syncedAt,
        cursor: null,
        seenMetaIds,
      })
      return count
    }
    after = cursor
  }
  // Past MAX_PAGES the listing is incomplete: what was read is kept and
  // the sync recorded, but no template is marked deleted for being unseen.
  console.warn(
    `WhatsApp template sync for WABA ${wabaId} stopped after ${MAX_PAGES} pages (${count} templates); templates Meta no longer lists were not marked deleted.`
  )
  await ctx.runMutation(internal.whatsapp.templates.finishSync, {
    organizationId,
    wabaId,
    syncedAt,
    cursor: null,
    seenMetaIds: [],
    partial: true,
  })
  return count
}

/** Submits a draft to Meta for review, or an edit of a submitted one. */
export const publish = action({
  args: { id: v.id("templates") },
  returns: v.null(),
  handler: (ctx, { id }): Promise<null> => submitTemplate(ctx, id),
})

/** Deletes a template at Meta, then here. */
export const remove = action({
  args: { id: v.id("templates") },
  returns: v.null(),
  handler: (ctx, { id }): Promise<null> => deleteTemplate(ctx, id),
})

/** "Sync from Meta": imports every template of the team's WABAs. */
export const sync = action({
  args: { organizationId: v.string() },
  returns: v.object({
    synced: v.number(),
    /** WABAs whose sync failed while others synced. */
    failed: v.optional(
      v.array(v.object({ wabaId: v.string(), error: v.string() }))
    ),
  }),
  handler: async (ctx, { organizationId }) => {
    const wabaIds: string[] = await ctx.runQuery(
      internal.whatsapp.templates.teamWabaIds,
      { organizationId }
    )
    if (!wabaIds.length)
      throw new ConvexError(
        "Connect a WhatsApp Business Account on the Channels page first"
      )
    await ctx.runMutation(internal.botToolkitAccess.reserveOutbound, {
      organizationId,
      operation: "templateSync",
    })
    // One failing WABA must not stop the others; it fails the whole sync
    // only when every WABA failed.
    let synced = 0
    let firstError: unknown
    const failed: { wabaId: string; error: string }[] = []
    for (const wabaId of wabaIds)
      try {
        synced += await syncWaba(ctx, wabaId)
      } catch (error) {
        firstError ??= error
        failed.push({ wabaId, error: graphFailure(error) })
      }
    if (failed.length === wabaIds.length) throw firstError
    return failed.length ? { synced, failed } : { synced }
  },
})

/** The REST API's publish and delete, for its checked caller. */
export const submitForCaller = internalAction({
  args: { templateId: v.id("templates"), caller: callerValue },
  returns: v.null(),
  handler: (ctx, { templateId, caller }): Promise<null> =>
    submitTemplate(ctx, templateId, caller),
})
export const removeForCaller = internalAction({
  args: { templateId: v.id("templates"), caller: callerValue },
  returns: v.null(),
  handler: (ctx, { templateId, caller }): Promise<null> =>
    deleteTemplate(ctx, templateId, caller),
})

/** One WABA's sync, after connecting and from the hourly cron. A failure
    is logged; the next run tries again. */
export const syncAccount = internalAction({
  args: { wabaId: v.string() },
  returns: v.null(),
  handler: async (ctx, { wabaId }) => {
    try {
      await syncWaba(ctx, wabaId)
    } catch (error) {
      console.warn(
        `WhatsApp template sync failed for WABA ${wabaId}: ${graphFailure(error)}`
      )
    }
    return null
  },
})
