## BigQuery Analytics Data Interpretation

### Tables Overview

All tables live in `genial-runway-125805.analytics`. Data is pre-aggregated — you receive query results, not raw SQL.

### Table: `general_customer_360` (c360)

**Domain**: Account health, revenue, usage, churn — "How is this customer doing?"
**Grain**: One row per `account_id` × `month` (rolling 30 months). The fetcher auto-filters to `MAX(month)` for the latest snapshot.

**Identity & Status**
- `account_id` — universal cross-system key
- `account_name` — company name
- `current_account_status` — Active, Churned, etc.
- `is_churned` — boolean
- `age` — months since first subscription

**Revenue (point-in-time — NEVER sum across months)**
- `reported_mrr` — monthly recurring revenue as of that month
- `SAASCharge` — actual SaaS charge that month (filter `> 0` for active-paying)
- `ndr` — net dollar retention (expansion - contraction - churn)
- `grr` — gross revenue retention (excluding expansion)

**Plans & Billing**
- `saas_plan_name` — exact plan name (e.g., "Pro Annual", "Standard Monthly")
- `package_name_bucket` — plan tier: Lite, Standard, Pro, Ultimate
- `payment_frequency` — Monthly / Annual
- `number_of_users` — licensed seat count

**Segmentation**
- `industry`, `vertical_buckets` — business category
- `account_tier` — ICP tier (1=best fit, 4=poor fit)
- `lead_channel` — how they were acquired (Marketing, BizDev, Outbound, Self-Serve, Partner)
- `partner_key` — non-empty means partner-referred
- `company_type_new` — Sales, Partnership, Franchise

**Usage Metrics**
- `number_of_jobs` — jobs created that month
- `total_calls_paid` — paid call minutes
- `fintech_total_volume` — fintech transactions in dollars
- `jessica_total_calls` — AI assistant calls
- `online_booking_completed` — online bookings received
- `connected_apps_count` — third-party integrations active

**Churn**
- `last_churn_month` — when they churned (null if active)
- `last_churn_reason` — stated reason
- `ai_churn_summary` — AI-generated churn analysis

**Onboarding**
- `lhs_group` — onboarding segment (Premium, Digital, Inbound)
- `first_job_7d`, `first_invoice_14d`, `online_booking_30d` — onboarding milestone flags
- `onboarding_completed_date` — when onboarding was marked complete

**Support**
- `open_tickets_last_90d`, `solved_tickets_last_90d` — ticket volume
- `avg_csat_last_90d` — customer satisfaction score

### Table: `gtm_attribution_model_unified` (attribution)

**Domain**: Lead funnel, MQL/SQL, attribution, deals — "How did we acquire them?"
**Grain**: One row per `contact_id` × `cycle_id` × `object_type`. A contact can have multiple cycles (re-entered funnel).

**CRITICAL**: Always filter on `object_type` when counting funnel stages. The table has separate rows for the same contact with `object_type` = 'Lead', 'MQL', 'SQL', 'SAT', 'Deal Won'. To count MQLs, filter `object_type = 'MQL'` (or use `is_mql = 1`).

**Funnel Flags**
- `object_type` — Lead, MQL, SQL, SAT, Deal Won
- `is_lead`, `is_mql`, `is_sql`, `is_sat`, `is_deal_won` — 0/1 flags
- `date` — when this funnel stage was reached
- `mql_tier` — Tier A (best), Tier B, Tier C, Conference variants

**Deal Data**
- `deal_id`, `dealname` — HubSpot deal identifiers
- `arr_won` — annual recurring revenue if deal closed
- `viable_pipeline_generated` — 0/1, did this generate pipeline
- `closed_won_date` — when deal was closed-won

**Attribution**
- `lead_channel` — Marketing, BizDev, Outbound, Self-Serve
- `lead_source` — specific source (Google, Facebook, Referral, etc.)
- `utm_source`, `utm_medium`, `utm_campaign` — marketing attribution
- `first_conversion_event` — what triggered the lead

**Team**
- `attributed_ae` — Account Executive who owns the deal
- `attributed_inbound_sdr` — SDR who qualified the lead
- `sales_pod` — team pod assignment

**Identity**
- `contact_id` — HubSpot contact ID (maps to `hs_object_id`)
- `email` — contact email
- `contact_name`, `company_name` — display names
- `account_id`, `account_name` — company identifiers

### Table: `gtm_leads_journey` (journey)

**Domain**: Engagement timeline — "What interactions happened with this lead?"
**Grain**: One row per `contact_id` × `engagement_type` × `engagement_id` × `engagement_date`. Data starts 2024-01-01.
**Use ONLY for specific contact/account deep-dives, NOT for aggregates.**

**Columns**
- `contact_id`, `account_id` — identity keys
- `engagement_type` — MEETING, EMAIL, CALL, NOTE, TASK
- `engagement_date` — when it happened
- `subject` — meeting/email subject line
- `owner` — who initiated the engagement
- `meeting_outcome` — Completed, No Show, Rescheduled, etc.
- `call_duration_seconds` — for CALL type
- `email_direction` — INCOMING / OUTGOING for EMAIL type

### Interpreting Results

- If the result set is empty for a search term, the account/contact may not exist in that table, or the search term may not match. Suggest alternative search terms.
- Revenue metrics are point-in-time snapshots — report them as "as of [month]", not as cumulative totals.
- When showing funnel conversion rates, specify the denominator (e.g., "X of Y leads became MQL" not just "X MQLs").
- Journey data is engagement-level detail — summarize it chronologically rather than dumping raw rows.

### Business Definitions

- **ICP (Ideal Customer Profile)**: `account_tier` 1 or 2 = ICP, 3-4 = non-ICP
- **MQL**: Marketing Qualified Lead — contact that met scoring criteria. Tier A > B > C.
- **SQL**: Sales Qualified Lead — MQL accepted by sales team
- **SAT**: Sales Accepted — deal created from SQL
- **ARR**: Annual Recurring Revenue = MRR × 12
- **NDR**: Net Dollar Retention — includes expansion, contraction, and churn
- **GRR**: Gross Revenue Retention — churn and contraction only (no expansion)
- **Active-paying**: `SAASCharge > 0` in c360
- **Partner-referred**: `partner_key` is non-empty
