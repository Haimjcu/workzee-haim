# `general_customer_360` reference

`` `genial-runway-125805.analytics.general_customer_360` ``

> Synced to the `workiz_dbt` model `general_customer_360` (dbt unique_id `model.workiz_dbt.general_customer_360`). dbt is the source of truth for columns and descriptions.

## What this table is

A monthly snapshot of every Workiz account, with ~229 columns across customer behavior, revenue, plans, usage, fintech, AI, support, and onboarding. Built from many upstream sources (HubSpot, cohorts, jobs, calls, fintech, etc.) and consolidated into one row per account per month.

**Use this table for:** customer behavior, revenue, churn, retention, expansion, plan/package adoption, feature usage, fintech volumes, jobs activity, AI/Jessica usage, support load, onboarding progress.

**Do not use this for:** sales funnel questions, lead attribution, AE/SDR performance, pipeline. That's `gtm_attribution_model_unified`.

## Grain — read this before any query

**One row per `account_id` × `month`.** Enforced by a uniqueness test in dbt.

Implications:
- The same account appears once per month it existed (up to 30 months).
- Counting accounts: always `COUNT(DISTINCT account_id)`. Never `COUNT(*)`.
- Summing values across months is fine for additive volumes (jobs, calls, fees) but **wrong for point-in-time values** (MRR, ARR, NDR, plan flags).
- The window is the **last 30 months** from when the table was built. Older history isn't here.

## Key date columns

| Column | What it is | When to use |
|---|---|---|
| `month` | The month of the snapshot. Always first day of month. | Filtering and grouping for time-based analysis. |
| `first_payment_date` | First time the account paid. | Cohort analysis, customer age. |
| `truely_created` | When the account was actually created (signup). | Lifecycle analysis. |
| `trial_end_date` | End of trial. | Trial conversion analysis. |
| `last_churn_month` | Month of most recent churn (if any). | Churn analysis. |
| `last_payment_date` | Most recent payment date. | "Are they still paying?" |
| `first_job_date` / `last_job_date` | Activity bookends. | Engagement analysis. |
| `onboarding_went_live_date` | When onboarding completed. | Onboarding funnel. |

When in doubt: `month` is the snapshot date; everything else is an event date. Filter by `month` for time-windowed questions; filter by event dates for "who did X in this period".

## Active / paying filter

**Canonical:** `SAASCharge > 0` for that month.

Any month with `SAASCharge > 0` means the account paid for SaaS that month. This is the cleanest active-paying filter. Use it by default for current-state questions (current MRR, customer counts, behavior of paying customers).

Don't apply it for churn analysis or full-lifecycle questions.

## "New customer" — two canonical definitions

The phrase is ambiguous; pick by what the user is asking about:

- **`first_payment_date`** — when the account started paying (first subscription). Use for "new customers", "new cohorts", "new ARR", "new logos in the period". This is the standard cohort-defining date.
- **`truely_created`** — when the account signed up (started a trial). Use for "new signups", "new trials", "top of funnel". Includes accounts that never paid.

If unclear, ask the user. Default to `first_payment_date` when the question is about revenue / cohorts / customer counts, and `truely_created` when the question is about acquisition / signups.

## Franchise accounts

Each franchise child is its own account row with its own `account_id`. Treat each as a separate customer — `COUNT(DISTINCT account_id)` is the right count. Don't roll up to `parent_id` unless the user explicitly asks for "by franchise group" or "rolled up to parent".

## No test-account exclusion

The c360 table has no test, internal, or QA accounts mixed in — all rows are real customers. No "exclude test accounts" filter is needed.

## All revenue is in USD

Every revenue column (MRR, ARR, charges, fees) is already in USD. No currency conversion or filter required.

## Columns by domain

### Identity & lifecycle
`account_id`, `account_name`, `month`, `parent_id`, `is_franchise_account`, `is_franchise_child`, `country`, `state`, `truely_created`, `first_payment_date`, `trial_end_date`, `last_payment_date`, `current_account_status`, `is_churned`, `last_churn_month`, `last_churn_reason`, `churn_ticket_description`, `ai_churn_reason`, `ai_churn_summary`, `age` (months with the service), `number_of_paid_month`, `csm_name` (assigned Customer Success Manager).

### Segmentation
`industry`, `vertical_buckets` (Service / Complex / Recurring), `industry_tier`, `account_tier`, `team_size_from_deals`, `self_serve_flag`, `lead_channel`, `partner_key`.

### Plans & packages
`saas_plan_name`, `phone_plan_name`, `marketing_genius_plan_name`, `package_name_bucket` (current package: starter / team / pro / etc.), `last_package_name_bucket` (previous bucket — useful for upgrade/downgrade detection), `package_status`, `payment_frequency`, `annually` (boolean), `has_phone_plan`, `has_answering_package`, `has_marketing_genius_package`, `has_price_book_pro`.

### Revenue (point-in-time — DO NOT SUM ACROSS MONTHS)
- **`reported_mrr`** — total MRR including pay-per-use. **This is the default**.
- **`subscription_mrr`** — subscription MRR without PPU.
- `amount` — total billed/paid this month.
- Per-product charges: `SAASCharge`, `phone_package_charge`, `genius_charge`, `marketing_genius_charge`, `GeniusAnsweringCharge`, `price_book_pro_charge`, `on_demand_ai_calls_charge`, `VoicePayPerUseCharge`, `financial_services`.
- Reported variants for MRR calc: `reported_financial_services_fee`, `reported_voice_pay_per_use_charge`.
- `ndr` — Net Dollar Retention (ratio, non-additive).
- `grr` — Gross Revenue Retention (ratio, non-additive).

ARR rule: `ARR = reported_mrr × 12`.

### Users
`num_users`, `num_of_techs`, `num_of_office_users`, `total_paid_users`, `num_of_active_users_using_top_events`.

### Jobs & operations (additive — OK to sum)
`number_of_jobs`, `number_of_done_jobs`, `number_of_paid_jobs`, `number_of_jobs_paid_or_done`, `jobs_revenue`, `done_jobs_revenue`, `estimates`, `won_estimates`, `number_of_leads`, `number_of_jobs_from_calls`, `total_calls_rvenue` (sic — typo in source), `first_job_date`, `last_job_date`.

### Phone usage (additive)
`total_calls_paid`, `total_minutes`, `total_text_paid`, `num_inbound_calls`, `num_outgoing_calls`, `total_missed_calls`, `missed_calls_8_17` (during business hours), `num_of_phone_numbers`, `package_minutes`, `package_sms`, `on_demand_minutes`, `on_demand_sms`, `package_minutes_no_phone_plan`, `package_sms_no_phone_plan`.

### Fintech (additive volumes / fees)
- Aggregate: `fintech_total_volume`, `fintech_total_fee`, `num_of_succeed_transactions`, `num_of_succeed_charge_card_transactions`.
- Adoption flags: `has_workizpay`, `has_workiz_card`, `has_instant_payout`, `has_installments`, `has_tap_to_pay`.
- Per-processor: `stripe_standard_*`, `stripe_custom_*`, `stripe_instant_payout_*`, `adyen_*`, `adyen_ach_*`, `adyen_instant_payout_*`, `wepay_*`, `ach_*`, `interac_*`, `wisetack_*`, `sunbit_*`. Each has `_jobs`, `_fee`, `_volume` (the instant-payout and interac variants carry `_fee` and `_volume` only).
- Charge cards: `active_charge_cards`, `charge_card_status`, `charge_cards_credit_limit`, `charge_card_fee`, `num_cards_on_files`.
- Risk: `payments_denylist_date`, `payments_denylist_reason`.
- Number of tap-to-pay transactions: `number_of_tap_to_pay_transactions`.

### Payment methods used by their customers
`cash_amount`, `check_amount`, `credit_amount`, `charge_amount`, `bank_transfer_amount`, `bank_transfer_offline_amount`, `cash_app_amount`, `zella_amount`, `venmo_amount`, `consumer_financings_amount`, `number_of_check_payments`. *(These are amounts the account's clients paid them — not amounts the account paid Workiz.)*

### AI / Jessica
`jessica_total_calls`, `jessica_total_messages`, `jessica_total_call_duration_min`, `jessica_conversations`, `num_of_jobs_created_by_jessica_calls`, `num_of_jobs_created_by_jessica_messages`, `num_of_jobs_done_by_jessica_calls`, `num_of_jobs_done_by_jessica_messages`, `jobs_created_revenue_by_jessica_calls`, `jobs_done_revenue_by_jessica_calls`, `jobs_created_revenue_by_jessica_messages`, `jobs_done_revenue_by_jessica_messages`, `num_of_activities_by_jessica_calls`, `num_of_activities_by_jessica_messages`, `ai_threads_3plus`, `number_of_on_demand_ai_calls`, `on_demand_ai_calls_charge`.

### Marketing Genius
`number_of_campaigns_created`, `number_of_campaigns_went_live`, `total_revenue_by_campaigns`.

### Complex feature usage (adoption signals — useful for retention/expansion analysis)
- Templates: `templates_used_count`.
- Sales proposals: `sp_estimate_total_count`, `sp_estimate_with_proposals_count`, `sp_proposals_generated_count`, `sp_created_from_template_count`, `sp_created_custom_count`, `sp_approved_count`, `sp_declined_count`, `sp_won_count`, `sp_total_proposals_sent`, `sp_won_estimates_from_proposals`.
- Purchase orders: `po_total_orders_count`, `po_completed_orders_count`.
- Equipment: `equip_new_items_created`, `equip_items_linked_to_job`.
- Service plans: `total_service_plans`, `svcp_active_created`, `svcp_paid_now`, `svcp_pending_billing`, `svcp_custom_billing_paid`.
- Payment scheduler: `sched_jobs_with_payment_schedules`, `sched_invoices_sent_with_schedules`.

### Communications & support
`num_of_messages`, `num_of_incomming_messages`, `num_of_outgoing_messages`, `num_of_tickets`, `subjects_concat` (concatenated ticket subjects), `has_saved_cancellation_ticket`, `saved_cancellation_ticket_date`.

### Onboarding
`onboarding_project_created_date`, `has_onboarding_ticket`, `onboarding_went_live_date`, `has_onboarding_went_live_ticket`, `onboarding_commission_eligible_date`, `has_onboarding_commission_eligible`, `number_of_onboarding_meetings_sat`.

### Open expansion deals (signals for upsell potential)
`open_sales_deal`, `open_workiz_pay_deal`, `open_workiz_pay_stripe_deal`, `open_workiz_card_deal`, `open_workiz_pay_adyen_deal`, `open_workiz_pay_sunbit_deal`, `open_genius_answering_deal`.

### Integrations
`angi_leads_created`, `thumbtack_leads_created`, `gls_jobs_created` (Google Local Services), `companycam_jobs_synced`, `online_booking_jobs_created`, `quickbooks_logs_synced`.

### Automations
`num_of_automations`, `num_of_invoice_automations`, `num_of_estimate_automations`.

### Payment processing setup
`gateway`, `stripe_connect_status`, `signed_stripe_tos_date`, `adyen_kyc_state`, `adyen_activatedDate`, `ACH_Status`.

### 10DLC (SMS compliance)
`dlc_status` — monthly status of 10DLC registration.

### Invoices
`invoices`, `stub_invoices_count`, `stub_invoices_total_revenue`.

## Common pitfalls

1. **Summing MRR across months gives a meaningless number.** "What was our MRR for the year?" doesn't mean SUM(MRR). It usually means average MRR or MRR at year-end.
2. **`is_churned` and `last_churn_month` are sticky.** A churned account still appears in months before they churned, and `is_churned` may be true on later rows. Use `last_churn_month = '<specific month>'` to count churn events in a period.
3. **Pay-per-use is included in `reported_mrr`.** Comparing `reported_mrr` MoM can move because of PPU swings — use `subscription_mrr` if you want to isolate subscription change.
4. **`package_name_bucket` is the current bucket; `last_package_name_bucket` is the prior one.** Use both together to detect upgrades/downgrades within a single row.
5. **Don't forget the active filter.** Without `SAASCharge > 0`, you'll include trial accounts, churned accounts in their dead months, and other non-paying rows.
6. **The window is 30 months.** Don't promise the user history beyond that.
7. **Self-serve accounts** behave very differently from sales-led — `self_serve_flag` is often a useful split.