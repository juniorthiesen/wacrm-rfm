import type {
  Automation,
  AutomationLogStepResult,
  AutomationStep,
  AutomationTriggerType,
  ConditionStepConfig,
  KeywordMatchTriggerConfig,
  SendMessageStepConfig,
  SendTemplateStepConfig,
  SendWebhookStepConfig,
  SendEmailStepConfig,
  CreateCouponStepConfig,
  TagStepConfig,
  UpdateContactFieldStepConfig,
  WaitStepConfig,
  CreateDealStepConfig,
  AssignConversationStepConfig,
} from '@/types'
import { supabaseAdmin } from './admin-client'
import { engineSendText, engineSendTemplate } from './meta-send'
import { loadStoreConnector } from '@/lib/commerce/connector'
import { sendEmail } from '@/lib/email/send'
import { buildStepEmail } from '@/lib/email/step'
import { supabaseEmailStore } from '@/lib/email/store'
import { RetryStep, planRetry } from './retry'
import { isAwaitingPaymentStatus } from './order-status'
import { safeFetch } from '@/lib/webhooks/safe-fetch'
import { inAbBucket } from './ab-bucket'

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export interface AutomationContext {
  /** Raw message text, for keyword_match + message_content conditions. */
  message_text?: string
  /** Conversation the event belongs to, if any. */
  conversation_id?: string
  /** Arbitrary variables accumulated during execution. */
  vars?: Record<string, unknown>
  /** The tag id that was added, for tag_added trigger. */
  tag_id?: string
  /**
   * Magic-login context — populated by the SmartCheckout / Loja5
   * password-recovery webhook. `url` is the full short link, `suffix`
   * is the query-string portion ready to drop into a Meta dynamic-URL
   * button suffix. `uid` / `token` are the parsed parts for users
   * who prefer to compose their own suffix.
   */
  magic_login?: {
    url?: string
    suffix?: string
    uid?: string
    token?: string
    [key: string]: unknown
  }
  /**
   * Cart-abandonment context — populated by Funnelkit / BuildwooFunnels
   * Cart Abandonment Recovery webhooks posting multipart/form-data.
   * `checkout_url` includes the recovery token so the button drops the
   * customer back into their abandoned cart pre-filled.
   */
  cart?: {
    checkout_url?: string
    checkout_url_suffix?: string
    coupon_code?: string
    total?: string
    product_names?: string
    [key: string]: unknown
  }
  /**
   * E-commerce order context — populated by external-platform webhooks
   * (e.g. WooCommerce) when firing the `order_*` family of triggers.
   * Used to interpolate `{{order.X}}` and `{{customer.X}}` placeholders
   * in send_template step variables.
   */
  order?: {
    /** Platform order id (WooCommerce `id`), used to re-read the live status. */
    id?: string
    number?: string
    total?: number | string
    currency?: string
    status?: string
    tracking_code?: string
    platform?: string
    [key: string]: unknown
  }
  customer?: {
    name?: string
    first_name?: string
    last_name?: string
    phone?: string
    email?: string
    [key: string]: unknown
  }
  /** Agent the conversation was assigned to, for conversation_assigned. */
  agent_id?: string
}

export interface DispatchInput {
  userId: string
  triggerType: AutomationTriggerType
  contactId?: string | null
  context?: AutomationContext
}

/**
 * Fire all active automations matching the given trigger for a user.
 *
 * Must never throw — callers use fire-and-forget from the webhook.
 * All errors are caught and logged; per-automation failures are
 * recorded into automation_logs with status='failed'.
 */
export async function runAutomationsForTrigger(input: DispatchInput): Promise<void> {
  try {
    const db = supabaseAdmin()
    const { data: automations, error } = await db
      .from('automations')
      .select('*')
      .eq('user_id', input.userId)
      .eq('trigger_type', input.triggerType)
      .eq('is_active', true)

    if (error) {
      console.error('[automations] fetch failed:', error)
      return
    }
    if (!automations || automations.length === 0) return

    for (const automation of automations as Automation[]) {
      if (!triggerMatches(automation, input.context)) continue
      try {
        await executeAutomation(automation, input)
      } catch (err) {
        console.error('[automations] execute failed:', automation.id, err)
      }
    }
  } catch (err) {
    console.error('[automations] dispatch failed:', err)
  }
}

/**
 * Run ONE specific automation for ONE contact, bypassing trigger matching.
 * Used by crons that decide enrolment themselves (recency régua), where the
 * "trigger" is a scheduled selection rather than an inbound event.
 * Throws on failure so the caller can count it.
 */
export async function runAutomationForContact(
  automation: Automation,
  contactId: string,
  context: AutomationContext = {},
): Promise<void> {
  await executeAutomation(automation, {
    userId: automation.user_id,
    triggerType: automation.trigger_type,
    contactId,
    context,
  })
}

/**
 * Resume a run that was parked at a wait step. Called from the cron
 * endpoint after it grabs a due `automation_pending_executions` row.
 */
export async function resumePendingExecution(pending: {
  id: string
  automation_id: string
  user_id: string
  contact_id: string | null
  log_id: string | null
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  next_step_position: number
  context: AutomationContext
}): Promise<void> {
  const db = supabaseAdmin()
  const { data: automation, error } = await db
    .from('automations')
    .select('*')
    .eq('id', pending.automation_id)
    .single()

  if (error || !automation) {
    console.error('[automations] resume: missing automation', pending.automation_id, error)
    await markPending(pending.id, 'failed')
    return
  }

  if (
    (automation as Automation).user_id !== pending.user_id ||
    !(await contactOwnedBy(pending.contact_id, pending.user_id))
  ) {
    console.error('[automations] resume: owner/contact mismatch; dropped')
    await markPending(pending.id, 'failed')
    return
  }

  try {
    const parked = await executeStepsFrom({
      automation: automation as Automation,
      contactId: pending.contact_id,
      context: pending.context ?? {},
      parentStepId: pending.parent_step_id,
      branch: pending.branch,
      startPosition: pending.next_step_position,
      logId: pending.log_id,
      triggerEvent: 'resumed_wait',
    })
    await markPending(pending.id, 'done')
    // A resumed NESTED scope never sets the run's final status (only the root
    // scope does), so settle it here once nothing else of this run is parked.
    if (!parked && pending.parent_step_id !== null) await settleRunStatus(pending.log_id)
  } catch (err) {
    console.error('[automations] resume failed:', err)
    await markPending(pending.id, 'failed')
  }
}

// ------------------------------------------------------------
// Internal execution
// ------------------------------------------------------------

/**
 * T1b: the contact a run acts on must belong to the automation's
 * owner. contactId can be caller-supplied (/api/automations/engine),
 * and steps write via service role — without this, a foreign contact
 * UUID meant cross-user writes (tags, fields, deals, messages).
 */
async function contactOwnedBy(
  contactId: string | null | undefined,
  userId: string,
): Promise<boolean> {
  if (!contactId) return true
  const { data } = await supabaseAdmin()
    .from('contacts')
    .select('id')
    .eq('id', contactId)
    .eq('user_id', userId)
    .maybeSingle()
  return !!data
}

async function assertTagOwned(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  tagId: string,
  userId: string,
): Promise<void> {
  const { data } = await db
    .from('tags')
    .select('id')
    .eq('id', tagId)
    .eq('user_id', userId)
    .maybeSingle()
  if (!data) throw new Error('tag not owned by automation user')
}

async function executeAutomation(automation: Automation, input: DispatchInput) {
  const db = supabaseAdmin()
  if (!(await contactOwnedBy(input.contactId, automation.user_id))) {
    console.error('[automations] contact not owned by automation user; run dropped')
    return
  }

  const { data: log, error: logErr } = await db
    .from('automation_logs')
    .insert({
      automation_id: automation.id,
      user_id: automation.user_id,
      contact_id: input.contactId ?? null,
      trigger_event: input.triggerType,
      steps_executed: [],
      status: 'success',
    })
    .select()
    .single()

  if (logErr || !log) {
    console.error('[automations] cannot create log:', logErr)
    return
  }

  await executeStepsFrom({
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
    parentStepId: null,
    branch: null,
    startPosition: 0,
    logId: log.id,
    triggerEvent: input.triggerType,
  })

  // Atomic counter update via the SQL function from migration 007.
  // Doing this with a client-side read-modify-write raced when the
  // same automation fired for two contacts simultaneously — both
  // would read N and both write N+1, losing one count permanently.
  const { error: rpcErr } = await db.rpc('increment_automation_execution_count', {
    p_automation_id: automation.id,
  })
  if (rpcErr) {
    console.error('[automations] increment counter failed:', rpcErr)
  }
}

interface ExecuteArgs {
  automation: Automation
  contactId: string | null
  context: AutomationContext
  parentStepId: string | null
  branch: 'yes' | 'no' | null
  startPosition: number
  logId: string | null
  triggerEvent: string
}

/**
 * Runs the steps of one scope (root or a condition branch) from `startPosition`.
 * Resolves to `true` when something in it was PARKED to run later (a Wait step or
 * a retry), so the caller keeps the run "in progress" instead of "success".
 */
async function executeStepsFrom(args: ExecuteArgs): Promise<boolean> {
  const db = supabaseAdmin()

  const baseQuery = db
    .from('automation_steps')
    .select('*')
    .eq('automation_id', args.automation.id)
    .gte('position', args.startPosition)
    .order('position', { ascending: true })

  const scoped =
    args.parentStepId === null
      ? baseQuery.is('parent_step_id', null)
      : baseQuery.eq('parent_step_id', args.parentStepId).eq('branch', args.branch ?? 'yes')

  const { data: steps, error: stepsErr } = await scoped

  if (stepsErr) {
    await finalizeLog(args.logId, 'failed', stepsErr.message)
    return false
  }
  if (!steps || steps.length === 0) {
    if (args.parentStepId === null && args.logId) {
      await finalizeLog(args.logId, 'success', null)
    }
    return false
  }

  const results: AutomationLogStepResult[] = []
  let status: 'success' | 'partial' | 'failed' = 'success'
  let errorMessage: string | null = null
  let parked = false

  for (const step of steps as AutomationStep[]) {
    // `wait` is the suspension point: enqueue and stop processing this
    // scope. The cron endpoint will pick it up later.
    if (step.step_type === 'wait') {
      const cfg = step.step_config as WaitStepConfig
      const ms = waitMs(cfg)
      await db.from('automation_pending_executions').insert({
        automation_id: args.automation.id,
        user_id: args.automation.user_id,
        contact_id: args.contactId,
        log_id: args.logId,
        parent_step_id: args.parentStepId,
        branch: args.branch,
        next_step_position: step.position + 1,
        context: args.context,
        run_at: new Date(Date.now() + ms).toISOString(),
        status: 'pending',
      })
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `waiting ${cfg.amount} ${cfg.unit}`,
      })
      status = 'partial'
      await appendResults(args.logId, results, status, errorMessage)
      return true
    }

    try {
      if (step.step_type === 'condition') {
        const cfg = step.step_config as ConditionStepConfig
        const taken = await evaluateCondition(cfg, args)
        results.push({
          step_id: step.id,
          step_type: 'condition',
          status: 'success',
          detail: `branch=${taken ? 'yes' : 'no'}`,
        })
        // Recurse into the chosen branch at position 0 (children use their
        // own ordering within the branch scope).
        const branchParked = await executeStepsFrom({
          ...args,
          parentStepId: step.id,
          branch: taken ? 'yes' : 'no',
          startPosition: 0,
          logId: args.logId,
        })
        if (branchParked) parked = true
        continue
      }

      const detail = await runStep(step, args)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail,
      })
    } catch (err) {
      let failure: unknown = err

      // A step can say "this failure is transient, repeat THIS step later".
      // Park the run the way a Wait step does, but pointing at the same step,
      // with the context saved (so e.g. an already-created coupon is not
      // created again). The cron that resumes waits picks it up.
      if (err instanceof RetryStep) {
        const counter = `_retry_${step.id}`
        const attempt = Number(args.context.vars?.[counter] ?? 0) + 1
        const decision = planRetry(err.kind, attempt, new Date())
        if (decision.retry) {
          args.context.vars = { ...(args.context.vars ?? {}), [counter]: attempt }
          await db.from('automation_pending_executions').insert({
            automation_id: args.automation.id,
            user_id: args.automation.user_id,
            contact_id: args.contactId,
            log_id: args.logId,
            parent_step_id: args.parentStepId,
            branch: args.branch,
            next_step_position: step.position,
            context: args.context,
            run_at: decision.at.toISOString(),
            status: 'pending',
          })
          results.push({
            step_id: step.id,
            step_type: step.step_type,
            status: 'retrying',
            detail: `${err.message} — nova tentativa ${decision.attempt}/${decision.max} em ${decision.at.toISOString()}`,
          })
          status = 'partial'
          await appendResults(args.logId, results, status, errorMessage)
          return true
        }
        failure = new Error(`${err.message} (esgotou as ${decision.max} novas tentativas)`)
      }

      const msg = failure instanceof Error ? failure.message : String(failure)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'failed',
        detail: msg,
      })
      status = 'failed'
      errorMessage = msg
      break
    }
  }

  // Something in a nested branch is parked (Wait / retry): the whole run is
  // still in progress, it must not be reported as finished.
  if (parked && status === 'success') status = 'partial'

  if (args.parentStepId === null) {
    await appendResults(args.logId, results, status, errorMessage)
  } else {
    // Nested branch — just append results; parent scope decides final status.
    await appendResults(args.logId, results, null, errorMessage)
  }
  return parked
}

async function runStep(step: AutomationStep, args: ExecuteArgs): Promise<string> {
  const db = supabaseAdmin()

  switch (step.step_type) {
    case 'send_message': {
      const cfg = step.step_config as SendMessageStepConfig
      if (!args.contactId) throw new Error('send_message needs a contact')
      const text = interpolate(cfg.text, args)
      if (!text.trim()) throw new Error('send_message has empty text')
      const conversationId = await findConversationId(args)
      const { whatsapp_message_id } = await engineSendText({
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        text,
      })
      return `sent via Meta (${whatsapp_message_id})`
    }

    case 'send_template': {
      const cfg = step.step_config as SendTemplateStepConfig
      if (!args.contactId) throw new Error('send_template needs a contact')
      if (!cfg.template_name) throw new Error('send_template needs template_name')
      const conversationId = await findConversationId(args)
      // Meta templates use positional {{1}}, {{2}}, … placeholders, so
      // we MUST emit params in strict numeric order. Lexicographic sort
      // of "1", "2", …, "10" yields "1", "10", "2", … which silently
      // scrambles every template with ≥10 variables.
      const params = cfg.variables
        ? Object.keys(cfg.variables)
            .sort((a, b) => {
              const na = Number(a)
              const nb = Number(b)
              const aNum = Number.isFinite(na)
              const bNum = Number.isFinite(nb)
              if (aNum && bNum) return na - nb
              if (aNum) return -1
              if (bNum) return 1
              return a.localeCompare(b)
            })
            // Interpolate {{customer.X}} / {{order.X}} / {{vars.X}} /
            // {{message.text}} so users can author template variables
            // with dynamic placeholders. Without this step a value
            // like "{{customer.name}}" would reach Meta verbatim and
            // the customer would see the literal placeholder text.
            .map((k) => interpolate(String(cfg.variables![k]), args))
        : []
      const buttonUrlParam = cfg.button_url_param
        ? interpolate(cfg.button_url_param, args)
        : undefined
      const { whatsapp_message_id } = await engineSendTemplate({
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        templateName: cfg.template_name,
        language: cfg.language,
        params,
        buttonUrlParam,
      })
      return `template sent via Meta (${whatsapp_message_id})`
    }

    case 'add_tag': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('add_tag needs contact + tag_id')
      await assertTagOwned(db, cfg.tag_id, args.automation.user_id)
      await db
        .from('contact_tags')
        .upsert(
          { contact_id: args.contactId, tag_id: cfg.tag_id },
          { onConflict: 'contact_id,tag_id', ignoreDuplicates: true },
        )
      return `tag ${cfg.tag_id} added`
    }

    case 'remove_tag': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('remove_tag needs contact + tag_id')
      await assertTagOwned(db, cfg.tag_id, args.automation.user_id)
      await db
        .from('contact_tags')
        .delete()
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.tag_id)
      return `tag ${cfg.tag_id} removed`
    }

    case 'assign_conversation': {
      const cfg = step.step_config as AssignConversationStepConfig
      if (!args.contactId) throw new Error('assign_conversation needs a contact')
      let agentId = cfg.agent_id
      if (cfg.mode === 'round_robin') {
        const { data: profiles } = await db
          .from('profiles')
          .select('user_id')
          .eq('user_id', args.automation.user_id)
          .limit(1)
        agentId = profiles?.[0]?.user_id
      }
      if (!agentId) return 'no agent resolved'
      await db
        .from('conversations')
        .update({ assigned_agent_id: agentId })
        .eq('user_id', args.automation.user_id)
        .eq('contact_id', args.contactId)
      return `assigned to ${agentId}`
    }

    case 'update_contact_field': {
      const cfg = step.step_config as UpdateContactFieldStepConfig
      if (!args.contactId) throw new Error('update_contact_field needs a contact')
      const allowed = new Set(['name', 'email', 'company', 'opted_out'])
      if (!allowed.has(cfg.field)) {
        return `field ${cfg.field} not writable from automations`
      }
      await db
        .from('contacts')
        .update({ [cfg.field]: cfg.value, updated_at: new Date().toISOString() })
        .eq('id', args.contactId)
        .eq('user_id', args.automation.user_id)
      return `${cfg.field} updated`
    }

    case 'create_deal': {
      const cfg = step.step_config as CreateDealStepConfig
      if (!cfg.pipeline_id || !cfg.stage_id) throw new Error('create_deal needs pipeline + stage')
      const { data: stage } = await db
        .from('pipeline_stages')
        .select('id, pipelines!inner(user_id)')
        .eq('id', cfg.stage_id)
        .eq('pipeline_id', cfg.pipeline_id)
        .eq('pipelines.user_id', args.automation.user_id)
        .maybeSingle()
      if (!stage) throw new Error('pipeline/stage not owned by automation user')
      await db.from('deals').insert({
        user_id: args.automation.user_id,
        pipeline_id: cfg.pipeline_id,
        stage_id: cfg.stage_id,
        contact_id: args.contactId,
        title: interpolate(cfg.title, args),
        value: cfg.value ?? 0,
        status: 'open',
      })
      return 'deal created'
    }

    case 'send_webhook': {
      const cfg = step.step_config as SendWebhookStepConfig
      if (!cfg.url) throw new Error('send_webhook needs url')
      const body = cfg.body_template ? interpolate(cfg.body_template, args) : JSON.stringify(args.context)
      // User-supplied URL: SSRF-guarded (private/reserved hosts and
      // DNS rebinding blocked, redirects not followed) and
      // time-boxed so a hung host can't tie up the runner.
      const res = await safeFetch(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.headers ?? {}) },
        body,
        signal: AbortSignal.timeout(10_000),
      }, { maxRedirects: 0 })
      if (!res.ok) throw new Error(`webhook returned ${res.status}`)
      return `webhook ${res.status}`
    }

    case 'send_email': {
      const cfg = step.step_config as SendEmailStepConfig
      if (!args.contactId) throw new Error('send_email needs a contact')

      const { data: contact, error: contactErr } = await db
        .from('contacts')
        .select('id, name, email')
        .eq('id', args.contactId)
        .eq('user_id', args.automation.user_id)
        .maybeSingle()
      if (contactErr || !contact) throw new Error('contact not found for this user')

      const address = String(contact.email ?? '').trim()
      // A missing e-mail is a data condition, not an error: skip this step and
      // let the rest of the flow (e.g. a WhatsApp step) continue.
      if (!address) return 'skipped: contact has no e-mail'

      const fullName = String(contact.name ?? '').trim()
      const emailArgs: ExecuteArgs = {
        ...args,
        context: {
          ...args.context,
          // Time-based triggers carry no webhook payload, so derive the usual
          // {{customer.*}} values from the contact; a webhook payload still wins.
          customer: {
            first_name: fullName.split(/\s+/)[0] ?? '',
            name: fullName,
            email: address,
            ...args.context.customer,
          },
        },
      }
      const fill = (s: string) => interpolate(s, emailArgs)

      // Validate and resolve the subject up-front; brand and the unsubscribe
      // link are supplied by sendEmail when it renders.
      const probe = buildStepEmail(cfg, fill, { brand: {}, unsubscribeUrl: null })
      if ('error' in probe) throw new Error(`send_email: ${probe.error}`)

      const result = await sendEmail(
        {
          userId: args.automation.user_id,
          to: address,
          subject: probe.subject,
          category: cfg.category === 'transactional' ? 'transactional' : 'marketing',
          contactId: args.contactId,
          automationId: args.automation.id,
          campaignKey: cfg.campaign_key || null,
          ignoreMinGap: cfg.respect_min_gap === false,
          render: ({ unsubscribeUrl, brand }) => {
            const built = buildStepEmail(cfg, fill, { brand, unsubscribeUrl })
            if ('error' in built) throw new Error(built.error)
            return built.rendered
          },
        },
        { store: supabaseEmailStore(db) },
      )

      switch (result.status) {
        case 'sent':
          return `email sent (${result.providerMessageId})`
        case 'suppressed':
          return `skipped: address suppressed (${result.reason})`
        case 'skipped':
          // Daily limit / minimum gap between marketing e-mails: not a failure
          // and not final. Without a retry the e-mail would just be lost.
          throw new RetryStep(`e-mail adiado (${result.reason})`, 'limit')
        case 'not_configured':
          // Someone may fix the configuration within the retry window.
          throw new RetryStep('send_email: e-mail channel is not configured or not active', 'error')
        default:
          // Rate limit / provider 5xx: the e-mail was NOT sent, safe to try again.
          if (result.retryable && !result.ambiguous) {
            throw new RetryStep(`send_email: ${result.error}`, 'error')
          }
          // Timeout / no answer: the provider may have sent it, so do NOT repeat
          // automatically (a duplicate e-mail is worse than a late look at the log).
          if (result.ambiguous) {
            throw new Error(`send_email: sem confirmação do provedor, pode ter sido enviado (${result.error})`)
          }
          throw new Error(`send_email failed: ${result.error}`)
      }
    }

    case 'create_coupon': {
      const cfg = step.step_config as CreateCouponStepConfig
      if (!args.contactId) throw new Error('create_coupon needs a contact')
      const varName = (cfg.var_name ?? '').trim() || 'coupon_code'

      // Idempotent within a run: never mint a second coupon for the same person.
      const already = args.context.vars?.[varName]
      if (typeof already === 'string' && already) return `coupon already issued (${already})`

      const { data: contact } = await db
        .from('contacts')
        .select('id, email')
        .eq('id', args.contactId)
        .eq('user_id', args.automation.user_id)
        .maybeSingle()
      const email = String(contact?.email ?? '').trim().toLowerCase()
      if (!email) return 'skipped: contact has no e-mail'

      // Store down, keys without write access, integration switched off: all may
      // be fixed in the next hours, so retry instead of stranding the person.
      let connector: Awaited<ReturnType<typeof loadStoreConnector>>
      try {
        connector = await loadStoreConnector(db, args.automation.user_id)
      } catch (err) {
        throw new RetryStep(`create_coupon: ${err instanceof Error ? err.message : String(err)}`, 'error')
      }
      if (!connector) {
        throw new RetryStep(
          'create_coupon: no active store integration (WooCommerce keys need read/write access)',
          'error',
        )
      }

      let created: Awaited<ReturnType<typeof connector.createCoupon>>
      try {
        created = await connector.createCoupon({
          codePrefix: cfg.code_prefix || 'CUPOM',
          discountType: cfg.discount_type === 'percent' ? 'percent' : 'fixed_cart',
          amount: Number(cfg.amount),
          minimumAmount: cfg.minimum_amount ? Number(cfg.minimum_amount) : undefined,
          validDays: Number(cfg.valid_days) || 10,
          email,
          description: `WaCRM: ${args.automation.name}`,
        })
      } catch (err) {
        throw new RetryStep(`create_coupon: ${err instanceof Error ? err.message : String(err)}`, 'error')
      }

      // Later steps read it as {{vars.coupon_code}}; waits persist the context.
      args.context.vars = {
        ...(args.context.vars ?? {}),
        [varName]: created.code,
        [`${varName}_expires`]: created.expiresAt,
      }
      // Remember it on the enrolment so the report can tie redemptions to the régua.
      await db
        .from('automation_enrollments')
        .update({ coupon_code: created.code, coupon_created_at: new Date().toISOString() })
        .eq('automation_id', args.automation.id)
        .eq('email', email)
      return `coupon ${created.code} created (${connector.platform})`
    }

    case 'close_conversation': {
      if (!args.contactId) throw new Error('close_conversation needs a contact')
      await db
        .from('conversations')
        .update({ status: 'closed', updated_at: new Date().toISOString() })
        .eq('user_id', args.automation.user_id)
        .eq('contact_id', args.contactId)
      return 'conversation closed'
    }

    default:
      return `unknown step: ${step.step_type}`
  }
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

/**
 * Find the conversation a send-type step should use, WITHOUT creating
 * one. Prefer the id the webhook handed us (it's the one that just got
 * the inbound message); fall back to the contact's existing thread.
 *
 * Returns null when none exists. The sender (meta-send.ts) then creates
 * the conversation only after the Meta send succeeds — order_* triggers
 * fire for customers who never messaged us, and creating the thread up
 * front meant a failed send (e.g. Meta's #100 on a multi-line variable)
 * left an empty "no messages yet" conversation in the inbox.
 */
async function findConversationId(args: ExecuteArgs): Promise<string | null> {
  const fromCtx = args.context.conversation_id
  if (fromCtx) {
    // Caller-supplied conversation id: only trust it if it belongs
    // to this owner (and contact, when known) — otherwise a forged
    // context lands a bot message in another user's inbox (T1b).
    let q = supabaseAdmin()
      .from('conversations')
      .select('id')
      .eq('id', fromCtx)
      .eq('user_id', args.automation.user_id)
    if (args.contactId) q = q.eq('contact_id', args.contactId)
    const { data } = await q.maybeSingle()
    if (data) return fromCtx
  }
  if (!args.contactId) return null
  const { data, error } = await supabaseAdmin()
    .from('conversations')
    .select('id')
    .eq('user_id', args.automation.user_id)
    .eq('contact_id', args.contactId)
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(`conversation lookup failed: ${error.message}`)
  return (data?.id as string | undefined) ?? null
}

function triggerMatches(automation: Automation, ctx: AutomationContext | undefined): boolean {
  if (automation.trigger_type !== 'keyword_match') return true
  const cfg = automation.trigger_config as KeywordMatchTriggerConfig
  if (!cfg?.keywords || cfg.keywords.length === 0) return false
  const text = (ctx?.message_text ?? '').toString()
  if (!text) return false
  const haystack = cfg.case_sensitive ? text : text.toLowerCase()
  return cfg.keywords.some((raw) => {
    const k = cfg.case_sensitive ? raw : raw.toLowerCase()
    return cfg.match_type === 'exact' ? haystack === k : haystack.includes(k)
  })
}

const PAID_ORDER_STATUSES = [
  'processing',
  'completed',
  'enviado',
  'separacao',
  'wc-processing',
  'wc-completed',
  'wc-enviado',
  'wc-separacao',
]

async function evaluateCondition(cfg: ConditionStepConfig, args: ExecuteArgs): Promise<boolean> {
  const db = supabaseAdmin()
  switch (cfg.subject) {
    case 'tag_presence': {
      if (!args.contactId || !cfg.operand) return false
      const { count } = await db
        .from('contact_tags')
        .select('id', { count: 'exact', head: true })
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.operand)
      return (count ?? 0) > 0
    }
    case 'contact_field': {
      if (!args.contactId || !cfg.operand) return false
      const allowed = new Set([
        'name', 'email', 'company', 'phone', 'opted_out', 'birthday',
      ])
      if (!allowed.has(cfg.operand)) return false
      const { data } = await db
        .from('contacts')
        .select(cfg.operand)
        .eq('id', args.contactId)
        .eq('user_id', args.automation.user_id)
        .maybeSingle()
      const v = (data as Record<string, unknown> | null)?.[cfg.operand]
      return v != null && String(v) === String(cfg.value ?? '')
    }
    case 'message_content': {
      const text = (args.context.message_text ?? '').toString()
      return text.toLowerCase().includes((cfg.value ?? '').toLowerCase())
    }
    case 'purchased_since_enrollment': {
      // True once the contact has a PAID order after they entered the régua
      // (vars.enrolled_at is set by the recency cron). Orders may carry the
      // WooCommerce "wc-" prefix, same status set as the RFM (migration 030).
      const since = String(args.context.vars?.enrolled_at ?? '')
      if (!args.contactId || !since) return false
      const { count } = await db
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', args.automation.user_id)
        .eq('contact_id', args.contactId)
        .gt('ordered_at', since)
        .in('status', PAID_ORDER_STATUSES)
      return (count ?? 0) > 0
    }
    case 'order_awaiting_payment': {
      // True while the order that started this run is still unpaid (Pix /
      // boleto in pending or on-hold). Reads the status kept current by the
      // WooCommerce order.updated webhook, so a reminder parked behind a Wait
      // is skipped once the customer pays or the order is cancelled.
      const order = args.context.order
      const externalId = String(order?.id ?? '').trim()
      const number = String(order?.number ?? '').trim()
      if (!externalId && !number) return false
      let query = db
        .from('orders')
        .select('status')
        .eq('user_id', args.automation.user_id)
      query = externalId ? query.eq('external_order_id', externalId) : query.eq('order_number', number)
      if (order?.platform) query = query.eq('platform', String(order.platform))
      const { data } = await query.limit(1).maybeSingle()
      return isAwaitingPaymentStatus((data as { status?: string } | null)?.status)
    }
    case 'ab_bucket': {
      // Stable A/B split: operand "N:K" → true for group K of N (see ab-bucket.ts).
      if (!args.contactId) return false
      return inAbBucket(args.automation.id, args.contactId, cfg.operand)
    }
    case 'time_of_day': {
      // operand form "HH:mm-HH:mm" — true if now is within that window
      // (supports over-midnight ranges like "18:00-09:00").
      const [from, to] = (cfg.operand ?? '').split('-')
      if (!from || !to) return false
      const now = new Date()
      const mins = now.getHours() * 60 + now.getMinutes()
      const parse = (s: string) => {
        const [h, m] = s.split(':').map(Number)
        return (h || 0) * 60 + (m || 0)
      }
      const f = parse(from)
      const t = parse(to)
      return f <= t ? mins >= f && mins < t : mins >= f || mins < t
    }
    default:
      return false
  }
}

function waitMs(cfg: WaitStepConfig): number {
  const unitMs = cfg.unit === 'days' ? 86_400_000 : cfg.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, cfg.amount * unitMs)
}

/**
 * Replaces `{{ns.prop}}` placeholders. A fallback can follow a pipe:
 * `{{customer.first_name|linda}}` renders "linda" when the value is empty.
 * Templates without a pipe behave exactly as before.
 */
function interpolate(s: string, args: ExecuteArgs): string {
  return s.replace(/\{\{\s*([\w.]+)\s*(?:\|([^}]*))?\}\}/g, (_, key, fallback?: string) => {
    const value = resolveVariable(String(key), args)
    return value === '' && fallback !== undefined ? fallback.trim() : value
  })
}

function resolveVariable(key: string, args: ExecuteArgs): string {
  const [ns, prop] = key.split('.')
  if (ns === 'message' && prop === 'text') return String(args.context.message_text ?? '')
  if (ns === 'vars' && prop) return String(args.context.vars?.[prop] ?? '')
  // {{order.X}} and {{customer.X}} are populated by webhook integrations
  // such as WooCommerce. Missing values render as empty string, matching
  // the rest of this function's contract — never inject 'undefined'.
  if (ns === 'order' && prop) {
    const v = args.context.order?.[prop]
    return v == null ? '' : String(v)
  }
  if (ns === 'customer' && prop) {
    const v = args.context.customer?.[prop]
    return v == null ? '' : String(v)
  }
  if (ns === 'magic_login' && prop) {
    const v = args.context.magic_login?.[prop]
    return v == null ? '' : String(v)
  }
  if (ns === 'cart' && prop) {
    const v = args.context.cart?.[prop]
    return v == null ? '' : String(v)
  }
  return ''
}

async function appendResults(
  logId: string | null,
  newItems: AutomationLogStepResult[],
  status: 'success' | 'partial' | 'failed' | null,
  errorMessage: string | null,
) {
  if (!logId) return
  const db = supabaseAdmin()
  const { data: existing } = await db
    .from('automation_logs')
    .select('steps_executed, status')
    .eq('id', logId)
    .single()
  const merged = [
    ...((existing?.steps_executed as AutomationLogStepResult[] | undefined) ?? []),
    ...newItems,
  ]
  const update: Record<string, unknown> = { steps_executed: merged }
  // Only overwrite status on the outermost scope — nested branches pass null.
  if (status !== null) {
    update.status = status
  }
  // A run is only a success if NO step failed, including steps inside nested
  // branches (their scope passes a null status, so the root used to overwrite
  // the failure with "success").
  if (update.status === 'success' && merged.some((s) => s.status === 'failed')) {
    update.status = 'failed'
  }
  if (errorMessage) update.error_message = errorMessage
  await db.from('automation_logs').update(update).eq('id', logId)
}

async function finalizeLog(
  logId: string | null,
  status: 'success' | 'partial' | 'failed',
  errorMessage: string | null,
) {
  if (!logId) return
  await supabaseAdmin()
    .from('automation_logs')
    .update({ status, error_message: errorMessage })
    .eq('id', logId)
}

/**
 * Final status of a run whose last piece finished inside a resumed branch:
 * "failed" if any step failed, otherwise "success", but only when no other part
 * of the same run is still waiting.
 */
async function settleRunStatus(logId: string | null) {
  if (!logId) return
  const db = supabaseAdmin()
  const { count } = await db
    .from('automation_pending_executions')
    .select('id', { count: 'exact', head: true })
    .eq('log_id', logId)
    .in('status', ['pending', 'running'])
  if ((count ?? 0) > 0) return

  const { data: log } = await db.from('automation_logs').select('steps_executed').eq('id', logId).single()
  const steps = (log?.steps_executed as AutomationLogStepResult[] | undefined) ?? []
  await db
    .from('automation_logs')
    .update({ status: steps.some((s) => s.status === 'failed') ? 'failed' : 'success' })
    .eq('id', logId)
}

async function markPending(id: string, status: 'done' | 'failed') {
  await supabaseAdmin()
    .from('automation_pending_executions')
    .update({ status })
    .eq('id', id)
}
