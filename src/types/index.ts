export interface Profile {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  avatar_url?: string;
  role: string;
  /**
   * Opted-in beta feature keys for this account. The column survives
   * for future beta gates; no current feature reads it (Flows was
   * the last user and went to soft-GA in PR #134). Defaults to `[]`
   * for every profile; toggled per-account via a direct UPDATE on
   * the `profiles` row.
   */
  beta_features?: string[];
  created_at: string;
}

export interface Contact {
  id: string;
  user_id: string;
  /** WhatsApp number. `null` for e-mail-only contacts (migration 053):
   *  any WhatsApp send path must skip a contact without a phone. */
  phone: string | null;
  name?: string;
  email?: string;
  company?: string;
  avatar_url?: string;
  /** Date of birth (YYYY-MM-DD). Year may be a placeholder; only month+day
   *  are used by the birthday automation. */
  birthday?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: string;
  user_id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface ContactTag {
  id: string;
  contact_id: string;
  tag_id: string;
}

export interface CustomField {
  id: string;
  user_id: string;
  field_name: string;
  field_type: string;
  field_options?: Record<string, unknown>;
  created_at: string;
}

export interface ContactCustomValue {
  id: string;
  contact_id: string;
  custom_field_id: string;
  value?: string;
}

export interface ContactNote {
  id: string;
  contact_id: string;
  user_id: string;
  note_text: string;
  created_at: string;
}

export type ConversationStatus = 'open' | 'pending' | 'closed';

export interface Conversation {
  id: string;
  user_id: string;
  contact_id: string;
  status: ConversationStatus;
  assigned_agent_id?: string;
  last_message_text?: string;
  last_message_at?: string;
  /**
   * sender_type of the most recent message, denormalized so the inbox
   * list can filter out campaign/automation noise ('bot') without an
   * N+1 lookup into messages per row.
   */
  last_message_sender_type?: SenderType;
  unread_count: number;
  /** Set when the thread is archived; inbound messages clear it. */
  archived_at?: string | null;
  created_at: string;
  updated_at: string;
  contact?: Contact;
}

export type SenderType = 'customer' | 'agent' | 'bot';
export type ContentType =
  | 'text'
  | 'image'
  | 'document'
  | 'audio'
  | 'video'
  | 'location'
  | 'template'
  /** Customer tapped a reply button or list row on a message we sent. */
  | 'interactive';
export type MessageStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface Message {
  id: string;
  conversation_id: string;
  sender_type: SenderType;
  sender_id?: string;
  content_type: ContentType;
  content_text?: string;
  media_url?: string;
  template_name?: string;
  message_id?: string;
  status: MessageStatus;
  created_at: string;
  reply_to_message_id?: string;
  /**
   * Only set when `content_type === 'interactive'` — the stable id of
   * the button or list row the customer tapped. The Flows engine uses
   * this to route the next node; the inbox bubble uses it as a styling
   * cue (renders with a "↩ button reply" affordance).
   */
  interactive_reply_id?: string;
  /**
   * Snapshot of the sent template's `buttons` (message_templates.buttons)
   * at send time, so the inbox can show "this had buttons" even if the
   * template is later edited/deleted. Only set for content_type='template'.
   */
  template_buttons?: TemplateButton[] | null;
}

export interface TemplateButton {
  type: string;
  text: string;
  url?: string;
  phone_number?: string;
}

export type ReactionActor = 'customer' | 'agent';

export interface MessageReaction {
  id: string;
  message_id: string;
  conversation_id: string;
  actor_type: ReactionActor;
  actor_id?: string;
  emoji: string;
  created_at: string;
}

export interface WhatsAppConfig {
  id: string;
  user_id: string;
  phone_number_id: string;
  waba_id?: string;
  access_token: string;
  verify_token?: string;
  status: 'connected' | 'disconnected';
  connected_at?: string;
}

export interface MessageTemplate {
  id: string;
  user_id: string;
  name: string;
  category: 'Marketing' | 'Utility' | 'Authentication';
  language?: string;
  header_type?: 'text' | 'image' | 'video' | 'document';
  header_content?: string;
  body_text: string;
  footer_text?: string;
  buttons?: Record<string, unknown>[];
  status?: 'Draft' | 'Pending' | 'Approved' | 'Rejected';
  /** Meta's reason when status='Rejected' (column added in migration 021). */
  rejection_reason?: string | null;
  created_at: string;
}

export interface Pipeline {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
}

export interface PipelineStage {
  id: string;
  pipeline_id: string;
  name: string;
  position: number;
  color: string;
  created_at: string;
}

export type DealStatus = 'open' | 'won' | 'lost';

export interface Deal {
  id: string;
  user_id: string;
  pipeline_id: string;
  stage_id: string;
  /**
   * Nullable after migration 004 — becomes NULL when the referenced
   * contact is deleted (ON DELETE SET NULL). History preserved.
   */
  contact_id: string | null;
  conversation_id?: string;
  assigned_to?: string;
  title: string;
  value: number;
  currency?: string;
  notes?: string;
  expected_close_date?: string;
  status?: DealStatus;
  created_at: string;
  updated_at?: string;
  contact?: Contact;
  stage?: PipelineStage;
  assignee?: Profile;
}

export type BroadcastStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'failed' | 'paused';
export type RecipientStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'replied' | 'failed';

export interface Broadcast {
  id: string;
  user_id: string;
  name: string;
  template_name: string;
  template_language: string;
  template_variables?: Record<string, unknown>;
  audience_filter?: Record<string, unknown>;
  scheduled_at?: string;
  status: BroadcastStatus;
  total_recipients: number;
  sent_count: number;
  delivered_count: number;
  read_count: number;
  replied_count: number;
  failed_count: number;
  created_at: string;
}

export interface BroadcastRecipient {
  id: string;
  broadcast_id: string;
  /**
   * Nullable after migration 004 — becomes NULL when the referenced
   * contact is deleted (ON DELETE SET NULL). History preserved; the
   * UI renders "Unknown" for orphaned rows.
   */
  contact_id: string | null;
  status: RecipientStatus;
  sent_at?: string;
  delivered_at?: string;
  read_at?: string;
  replied_at?: string;
  error_message?: string;
  /**
   * Meta's message id, persisted when the broadcast send succeeds so
   * the webhook can mirror status updates back onto the recipient row.
   * Added in migration 003.
   */
  whatsapp_message_id?: string;
  created_at: string;
  contact?: Contact;
}

// ============================================================
// Automations (migration 006)
// ============================================================

export type AutomationTriggerType =
  | 'new_message_received'
  | 'first_inbound_message'
  | 'keyword_match'
  | 'new_contact_created'
  | 'conversation_assigned'
  | 'tag_added'
  | 'time_based'
  // Fired once a day by the birthday cron for each contact whose
  // contacts.birthday matches today (month + day). See
  // src/app/api/automations/birthday-cron/route.ts.
  | 'birthday'
  // Fires once per year, on the FIRST day of each contact's birth
  // month — letting the operator send a month-long coupon ahead of
  // the actual greeting. Idempotency via
  // contacts.last_birthday_month_greeting.
  | 'birthday_month'
  // E-commerce / WooCommerce order lifecycle. Triggered by the
  // WooCommerce webhook on a status transition (not on every upsert).
  // See src/app/api/integrations/woocommerce/webhook/route.ts and
  // docs/woocommerce-integration.md.
  | 'order_received'
  | 'order_paid'
  | 'order_in_separation'
  | 'order_shipped'
  | 'order_completed'
  | 'order_cancelled'
  | 'order_refunded'
  | 'order_failed'
  // Customer requested a magic-login / quick-access link (SmartCheckout
  // / Loja5 password-recovery webhook). See
  // src/app/api/integrations/woocommerce/webhook/route.ts (magic-login
  // dispatch branch).
  | 'customer_magic_login_requested'
  // Customer abandoned the cart at checkout (Funnelkit / BuildwooFunnels
  // Cart Abandonment Recovery hook posting multipart/form-data with
  // order_status=abandoned). Context exposes cart.{checkout_url,
  // coupon_code, total, product_names}.
  | 'cart_abandoned'
  // Lapsed customers (N days without buying). Enrolled once per person by
  // /api/automations/recency-cron; see src/lib/automations/regua.ts and
  // migration 054. Context exposes vars.enrolled_at.
  | 'recency_reached';

export type AutomationStepType =
  | 'send_message'
  | 'send_template'
  | 'add_tag'
  | 'remove_tag'
  | 'assign_conversation'
  | 'update_contact_field'
  | 'create_deal'
  | 'wait'
  | 'condition'
  | 'send_webhook'
  | 'send_email'
  | 'create_coupon'
  | 'close_conversation';

export type AutomationLogStatus = 'success' | 'partial' | 'failed';

export interface KeywordMatchTriggerConfig {
  keywords: string[];
  match_type: 'exact' | 'contains';
  case_sensitive?: boolean;
}

export interface TagTriggerConfig {
  tag_id: string;
}

export interface TimeBasedTriggerConfig {
  /** Cron expression or simple HH:mm string; engine can accept either. */
  schedule: string;
  timezone?: string;
}

/** `recency_reached` trigger: who enters the régua and how fast (see regua.ts). */
export interface RecencyTriggerConfig {
  /** Days since the last paid order, window start (inclusive). */
  min_days: number;
  /** Window end (inclusive). */
  max_days: number;
  /** Max people enrolled per local day, control group included. 0 pauses. */
  daily_cap: number;
  /** % held out as control: enrolled and measured, never contacted (0–50). */
  control_percent: number;
}

export type AutomationTriggerConfig =
  | Record<string, never>
  | KeywordMatchTriggerConfig
  | TagTriggerConfig
  | TimeBasedTriggerConfig
  | RecencyTriggerConfig
  | Record<string, unknown>;

export interface SendMessageStepConfig {
  text: string;
}

export interface SendTemplateStepConfig {
  template_name: string;
  language?: string;
  variables?: Record<string, string>;
  /**
   * Dynamic suffix for the template's URL button (first button only,
   * index 0). Use Meta's "Dynamic" URL button type in Business Manager
   * — the resulting URL is `<base URL>` + this value. Supports the same
   * {{customer.X}} / {{order.X}} / {{magic_login.X}} placeholders as
   * regular variables.
   */
  button_url_param?: string;
}

export interface TagStepConfig {
  tag_id: string;
}

export interface AssignConversationStepConfig {
  mode: 'specific' | 'round_robin';
  agent_id?: string;
}

export interface UpdateContactFieldStepConfig {
  field: string;
  value: string;
}

export interface CreateDealStepConfig {
  pipeline_id: string;
  stage_id: string;
  title: string;
  value?: number;
}

export interface WaitStepConfig {
  amount: number;
  unit: 'minutes' | 'hours' | 'days';
}

export type ConditionSubject =
  | 'contact_field'
  | 'tag_presence'
  | 'message_content'
  | 'time_of_day'
  // True when the contact placed a paid order after vars.enrolled_at
  // (set at enrolment by the recency cron). No operand needed.
  | 'purchased_since_enrollment'
  // A/B split: operand "N:K" is true for the K-th (0-based) of N equal groups.
  // The group is a stable hash of automation + contact, so a person always lands
  // in the same one. Chain conditions to make N variants.
  | 'ab_bucket'
  // True while the order in the run's context is still unpaid (pending /
  // on-hold). Use behind a Wait on order_received to remind about Pix.
  | 'order_awaiting_payment';

export interface ConditionStepConfig {
  subject: ConditionSubject;
  /** e.g. field name, tag id, substring, or "HH:mm-HH:mm" depending on subject */
  operand?: string;
  /** For contact_field equals / message_content contains — comparison value */
  value?: string;
}

export interface SendWebhookStepConfig {
  url: string;
  headers?: Record<string, string>;
  body_template?: string;
}

/**
 * `send_email` step (migration 053 / src/lib/email). Every text field accepts
 * the engine's placeholders: {{customer.first_name}}, {{vars.x}}, {{cart.x}},
 * {{order.x}} and a fallback form {{customer.first_name|linda}}.
 */
export interface EmailProductConfig {
  name: string;
  image_url: string;
  /** Already formatted, e.g. "R$ 99,00". */
  price: string;
  /** Small line under the price, e.g. "R$ 84,15 no Pix". */
  price_note?: string;
  url: string;
}

export interface SendEmailStepConfig {
  subject: string;
  preheader?: string;
  heading: string;
  /** Paragraphs separated by a blank line. */
  body: string;
  cta_label?: string;
  cta_url?: string;
  /** Large picture right under the heading (http/https URL; placeholders allowed). */
  hero_image_url?: string;
  hero_image_alt?: string;
  /** Where the picture links to; falls back to `cta_url`. */
  hero_link_url?: string;
  /** Product showcase (max 4): photo, name, price and link per product. */
  products?: EmailProductConfig[];
  /** Small tinted note under the button, e.g. "Pague no Pix ou em até 6x sem juros." */
  benefit?: string;
  /** Coupon box is shown only when this resolves to a non-empty value (e.g. "{{vars.coupon_code}}"). */
  coupon_code?: string;
  coupon_headline?: string;
  coupon_note?: string;
  /** Default "marketing" (unsubscribe link, daily + frequency limits). */
  category?: 'marketing' | 'transactional';
  /** Reporting tag stored on email_messages.campaign_key, e.g. "reativacao_d97". */
  campaign_key?: string;
  /**
   * Default true: respects the per-address gap between marketing e-mails. Set to
   * false only in sequences the customer triggered (cart recovery: 3 e-mails in
   * 3 days). The daily cap and the suppression list always apply.
   */
  respect_min_gap?: boolean;
}

/**
 * `create_coupon` step: asks the connected store (WooCommerce today) for a
 * single-use coupon tied to the contact's e-mail and stores the code in
 * `{{vars.<var_name>}}` (default `coupon_code`) for the next steps.
 */
export interface CreateCouponStepConfig {
  /** e.g. "VOLTA" → VOLTA-7KQ2MX */
  code_prefix?: string;
  discount_type: 'fixed_cart' | 'percent';
  /** R$ for fixed_cart, percent for percent. */
  amount: number;
  /** Minimum cart in R$. */
  minimum_amount?: number;
  /** Days until the coupon expires. */
  valid_days: number;
  /** Variable that receives the code. Default "coupon_code". */
  var_name?: string;
}

export type AutomationStepConfig =
  | SendMessageStepConfig
  | SendTemplateStepConfig
  | TagStepConfig
  | AssignConversationStepConfig
  | UpdateContactFieldStepConfig
  | CreateDealStepConfig
  | WaitStepConfig
  | ConditionStepConfig
  | SendWebhookStepConfig
  | SendEmailStepConfig
  | CreateCouponStepConfig
  | Record<string, never>
  | Record<string, unknown>;

export interface Automation {
  id: string;
  user_id: string;
  name: string;
  description?: string;
  trigger_type: AutomationTriggerType;
  trigger_config: AutomationTriggerConfig;
  is_active: boolean;
  execution_count: number;
  last_executed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AutomationStep {
  id: string;
  automation_id: string;
  parent_step_id?: string | null;
  branch?: 'yes' | 'no' | null;
  step_type: AutomationStepType;
  step_config: AutomationStepConfig;
  position: number;
  created_at: string;
}

export interface AutomationLogStepResult {
  step_id: string;
  step_type: AutomationStepType;
  // 'retrying': a transient failure; this same step is parked to run again later
  // (see src/lib/automations/retry.ts). The run continues, it did not fail.
  status: 'success' | 'skipped' | 'failed' | 'retrying';
  detail?: string;
}

export interface AutomationLog {
  id: string;
  automation_id: string;
  user_id: string;
  contact_id: string | null;
  trigger_event: string;
  steps_executed: AutomationLogStepResult[];
  status: AutomationLogStatus;
  error_message?: string | null;
  created_at: string;
  contact?: Contact;
}
