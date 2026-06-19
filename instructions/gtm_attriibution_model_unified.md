# `gtm_attribution_model_unified` reference

`` `genial-runway-125805.analytics.gtm_attribution_model_unified` ``

> Synced to the `workiz_dbt` model `gtm_attribution_model_unified` (dbt unique_id `model.workiz_dbt.gtm_attribution_model_unified`). dbt is the source of truth for columns and descriptions. The column list below reflects the 131 columns currently in the model.

## What this table is

The unified GTM attribution model — the **primary table for all funnel and channel reporting**. It pivots the underlying attribution model into a long format: each source row (from `gtm_attribution_model` for 2024+, and `gtm_contacts_report_data_for_attribution_before_2024` for pre-2024) is replicated into one row per funnel-stage event that has a date, with a single `date` column for that event. It covers the **full history including pre-2024**.

**Use this table for:** lead volume, MQLs, SQLs, meetings sat, deals won, channel performance, AE/SDR performance, partner attribution, speed-to-lead, MBG, pipeline, cohort analysis, time-series funnel reporting.

**Do not use this for:** post-sale customer behavior (use `general_customer_360`), or specific contact engagement deep-dives like "list every meeting we had with this lead" (use `gtm_leads_journey`).

## Grain — read this before any query

**One row per `contact_id` × `cycle_id` × `object_type`** (deduplicated via `DISTINCT`; up to 5 cycles per contact, up to 6 stage events per cycle).

The key field is **`object_type`** — it tells you which funnel stage this row represents. Possible values:

| `object_type` | What `date` means |
|---|---|
| `Lead` | conversion date — when the lead came in |
| `SQL` | deal creation date |
| `Meeting Sat` | meeting completed date |
| `Deal Closed` | deal close date (won or lost) |
| `Nurture` | nurture event date |
| `MBG` | money-back-guarantee refund date |

The source date columns (`conversion_date`, `mql_date`, `sql_date`, `meeting_sat_date`, `deal_closedate`, `nurture_date`, `mbg_date`) are excluded and replaced by the unified `object_type` + `date` pair. A single contact-cycle can have multiple rows: e.g. a lead that became an SQL, sat a meeting, and won will have rows for `Lead`, `SQL`, `Meeting Sat`, and `Deal Closed`.

## How to use the long format

Funnel reporting becomes simple — filter by `object_type` AND sum the matching flag.

```sql
-- Total leads in March 2026
select sum(is_lead) as leads
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where object_type = 'Lead'
  and date >= '2026-03-01'
  and date <  '2026-04-01';

-- Funnel by month for the last 12 months — all stages in one query
select date_trunc(date, month)                                         as event_month,
       sum(if(object_type = 'Lead',                       is_lead, 0)) as leads,
       sum(if(object_type = 'SQL',                        is_sql,  0)) as sqls,
       sum(if(object_type = 'Meeting Sat',                is_sat,  0)) as meetings_sat,
       sum(if(object_type = 'Deal Closed', is_deal_won,           0))  as wins
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where date >= date_trunc(date_sub(current_date(), interval 12 month), month)
group by event_month
order by event_month;
```

For **rate calculations** (connect rate, win rate, MBG rate), it's still cleanest to count each stage and divide:

```sql
-- Win rate (SQL → Won) for Q1 2026
with stage_counts as (
  select sum(if(object_type = 'SQL',                                       is_sql,      0)) as sqls,
         sum(if(object_type = 'Deal Closed' and is_deal_won = 1, is_deal_won,           0)) as wins
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where date between '2026-01-01' and '2026-03-31'
)
select wins,
       sqls,
       safe_divide(wins, sqls) as win_rate
from stage_counts;
```

## Cohort analysis — this is where unified shines

Because the same contact-cycle can have multiple rows tied to different dates, cohort analysis ("of the leads from Jan, how many became SQLs / wins?") works by anchoring on the `Lead` row and looking at later events for the same `contact_id + cycle_id`.

```sql
-- Of leads from Jan 2026, how many converted to SQL / Won?
with lead_cohort as (
  select contact_id,
         cycle_id
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where object_type = 'Lead'
    and date >= '2026-01-01'
    and date <  '2026-02-01'
),
events as (
  select u.contact_id,
         u.cycle_id,
         u.object_type,
         u.is_deal_won
  from `genial-runway-125805.analytics.gtm_attribution_model_unified` u
  inner join lead_cohort lc using (contact_id, cycle_id)
)
select count(distinct case when object_type = 'Lead'                    then contact_id end) as leads,
       count(distinct case when object_type = 'SQL'                     then contact_id end) as sqls,
       count(distinct case when object_type = 'Deal Closed'
                       and  is_deal_won = 1                              then contact_id end) as wins
from events;
```

## The funnel — flag columns are still here

Each row carries the **full set of flag columns** from the underlying attribution model: `is_master`, `is_lead`, `is_assigned_lead`, `is_mql`, `is_sql`, `is_sat`, `is_deal_won`, `is_connected`, `is_nurtured`, `is_reopen`, `is_speed_to_lead`, `is_speed_to_lead_15_min`, `eligible_for_speed_to_lead_in_control`, `is_mbg`, `is_icp`, `discovery_meeting_sat`, `any_meeting_sat`, `phone_package_signed_flag`, `pricebook_pro_signed_flag`, `genius_marketing_plan_signed_flag`.

These flags describe the **contact-cycle as a whole**, not just the row. So a `Lead` row will have `is_deal_won = 1` if that lead eventually won. This is what makes cohort analysis clean — a single row can answer "did this lead eventually become X?".

**Practical rule:** if you want events that happened in a period (e.g. "deals closed in March"), filter on `object_type` + `date`. If you want outcomes for a cohort, anchor on the `Lead` rows and use the flags.

## Lead channel — the three values and how they're decided

`lead_channel` is the primary dimension for channel reporting. The dbt column description is: *"Attributed lead channel: Outbound, BizDev, or Marketing. Marketing includes both Inbound and Outreach sub-categories."* Every lead is classified into exactly one of **three** values via this priority waterfall:

1. **Outbound** — contact is outbound-originated, or deal was created by an Outbound SDR.
2. **BizDev** — franchise key exists, OR deal is "New Headquarters", OR conference/webinar with BizDev attendance, OR non-Influencer partnership.
3. **Marketing** — default for all other inbound leads (this includes Influencer partnerships).

Influencers are Marketing, not BizDev. Common mistake.

### Outreach is no longer a top-level channel — it's a sub-cut of Marketing

As of May 2026, **Outreach was retired as a `lead_channel` value**. It now lives as a sub-attribute inside the existing channels (mostly Marketing) and is read off **`opening_cycle_conversion`**:

- **Outreach** = `opening_cycle_conversion = 'Outreach CE'` — the cycle was opened via an Outreach conversion event.
- **Inbound** = any other `opening_cycle_conversion` value (`'CE'`, `'MQL'`, `'Deal Creation'`, etc.) within the channel.

When the user asks for "Outreach leads / SQLs / wins", filter the channel (usually Marketing) AND `opening_cycle_conversion = 'Outreach CE'`. When they ask for "Inbound only" within a channel, filter `opening_cycle_conversion != 'Outreach CE'` (or `IS DISTINCT FROM 'Outreach CE'` to be null-safe).

#### What "Outreach CE" actually means upstream

The classification lives in the dbt model **`gtm_attribution_first_cycle`** (Branch 4 of the `first_cycle_start` CTE, added 28 Apr 2026 as part of the Outreach deprecation). A row gets `opening_cycle_conversion = 'Outreach CE'` when **all** of the following are true on a HubSpot lifecycle event (`base_hubspot_lifecycle_events`):

- `event_type = 'conversion'`
- `conversion_type = 'Outreach'`
- `trial_status` is `'completed'` or `NULL`
- `company_account_status_at_lce_creation` is NOT in (`'converted'`, `'declined'`), or is `NULL`
- **An MQL event exists for the same contact within 24 hours after the Outreach CE.** Without that downstream MQL, the Outreach conversion does not open a cycle.

The cycle's conversion date is set to the Outreach CE's `created_date_time` (per the GTM spec). The 24h-MQL requirement is the main reason Outreach lead counts can look very low — Outreach conversions that don't convert to MQL within 24h are not represented in the unified model at all.

**Do not confuse with `attributed_inbound_sdr_source`.** That field describes how an Inbound SDR engaged the lead, not whether the cycle opened as Outreach. The canonical Outreach split is on `opening_cycle_conversion`, not on `attributed_inbound_sdr_source`.

**Historical note:** before the May 2026 attribution refresh, `lead_channel` had a fourth value `'Outreach'`. Old queries / dashboards / saved screenshots that show `Outreach` as a channel are stale — those leads are now classified as Marketing (mostly) or BizDev, with `opening_cycle_conversion = 'Outreach CE'` when they satisfy the rule above.

## Canonical metric formulas — these are the team's blessed definitions

These are the exact formulas used in the **GTM Attribution Model Unified Tableau data source**, where the team's analytics live. Use these names when the user asks for a metric — they correspond to specific Tableau calculated fields.

| Tableau name | BigQuery formula |
|---|---|
| **Leads** | `SUM(IF object_type = 'Lead' THEN is_lead END)` |
| **Assigned Leads** | `SUM(IF object_type = 'Lead' THEN is_assigned_lead END)` |
| **MQLs** | `SUM(IF object_type = 'Lead' THEN is_mql END)` |
| **SQLs** | `SUM(IF object_type = 'SQL' THEN is_sql END)` |
| **Wins** | `SUM(IF object_type = 'Deal Closed' THEN is_deal_won END)` |
| **New ARR** | `SUM(IF object_type = 'Deal Closed' AND is_deal_won = 1 THEN arr_won END)` |
| **Leads → Assigned Leads** | `Assigned Leads / Leads` |
| **SQLs → Assigned Leads** | `SQLs / Assigned Leads` |
| **Win Rate (SQL→Win)** | `Wins / SQLs` (over the same period) |
| **Connect Rate** | `SUM(IF object_type = 'Lead' THEN is_connected END) / Assigned Leads` |
| **Speed-to-Lead Rate** | `SUM(IF object_type = 'Lead' THEN is_speed_to_lead END) / SUM(IF object_type = 'Lead' THEN eligible_for_speed_to_lead_in_control END)` |
| **Viable Pipeline** | `SUM(IF object_type = 'SQL' THEN viable_pipeline_generated END)` |
| **Total Pipeline** | `SUM(IF object_type = 'SQL' THEN total_pipeline_generated END)` |
| **MBG Rate** | `(COUNT(*) WHERE object_type = 'MBG') / Wins` |
| **Total Meetings Sat** | `SUM(IF object_type = 'Meeting Sat' THEN is_sat END)` |

**The pattern is: filter on `object_type` AND sum the matching flag.** This is critical — using `COUNT(*) WHERE object_type = 'X'` over-counts because `is_*` flags can be 0 on stage rows (e.g. non-master leads). Sum the flag.

### Why this works

Each contact-cycle has up to 6 stage rows (`Lead`, `SQL`, `Meeting Sat`, `Deal Closed`, `Nurture`, `MBG`). The `is_*` flags are deduped on the matching stage row. So:
- `SUM(is_lead)` filtered to `Lead` rows = number of true leads (excluding non-master rows where `is_lead = 0`)
- `SUM(is_deal_won)` filtered to `Deal Closed` rows = number of wins (since `is_deal_won` is 0 on the `Deal Closed` row of a lost deal)
- `SUM(arr_won)` filtered to `Deal Closed` rows where `is_deal_won = 1` = total New ARR

### Pipeline cap nuance
- `viable_pipeline_generated` is capped at $40K (post Jul 2024) or $25K (pre Jul 2024) for non-Self-Serve SQLs.
- `total_pipeline_generated` is uncapped, non-Self-Serve only.
- For "pipeline" reporting, viable is the standard.

## Common pitfalls

1. **Forgetting to filter `object_type`.** `COUNT(*)` across the whole table is a meaningless number — it's the sum of all stage events across all contacts. Always filter `object_type` first.
2. **Double-counting flag sums.** Don't `SUM(is_lead)` across all rows — you'll multiply by however many stages the lead reached. Anchor on a single `object_type` (usually `Lead`).
3. **`account_id` is sparse.** Only populated when the deal is linked to a Workiz account (mostly closed-won and a subset of others). Don't filter `account_id IS NOT NULL` unless you specifically want only-account-linked rows.
4. **Self-serve mixes with sales-led.** Many metrics behave very differently for `seller = 'Self Serve'` vs `seller = 'Sales'`. Pipeline metrics already exclude Self Serve.
5. **MBG hides recent wins.** A win can become a loss via MBG up to 3 months later. Recent monthly win counts may revise downward.
6. **Lead channel is the cleanest cut.** When in doubt about how to split a metric, `lead_channel` (Marketing / BizDev / Outbound) is usually the right first cut. For the Inbound/Outreach split within a channel, use `opening_cycle_conversion` (`'Outreach CE'` = Outreach; everything else = Inbound). The classification rule lives in the `gtm_attribution_first_cycle` dbt model — see the Outreach section above.
7. **No SAT row when there's no meeting.** Not every contact-cycle has a `Meeting Sat` row. Treat its absence as "no meeting", not as missing data.
8. **There is one UTM set, not first/last touch.** This table exposes a single `utm_*` set taken from the lifecycle event that *opened the cycle* — there are no `first_utm_*` / `last_utm_*` columns here. (Contact-level first-touch vs last-touch UTMs live upstream in HubSpot, not in this model.)

## Columns by area

> This list matches the live dbt model. If you reference a column that isn't here, it doesn't exist in this table — check the name before querying.

### Row-grain columns (always populated)
`object_type`, `date`, `contact_id`, `cycle_id`.

### Cycle metadata
`opening_cycle_conversion` (CE / MQL / Deal Creation), `cycle_end`, `company_id`, `account_id`.

### Funnel flags (apply to the whole contact-cycle)
`is_master`, `is_lead`, `is_assigned_lead`, `is_mql`, `is_sql`, `is_sat`, `is_deal_won`, `is_connected`, `is_nurtured`, `is_reopen`, `is_speed_to_lead`, `is_speed_to_lead_15_min`, `eligible_for_speed_to_lead_in_control`, `is_mbg`, `is_icp` (STRING), `discovery_meeting_sat`, `discovery_meeting_sat_date`, `any_meeting_sat`, `phone_package_signed_flag`, `genius_marketing_plan_signed_flag`, `pricebook_pro_signed_flag`.

### Deal financials
`first_deal_amount`, `arr_created`, `arr_won`, `phone_arr_won`, `saas_arr_won`, `viable_pipeline_generated`, `total_pipeline_generated`, `deal_discount`.

### Deal info
`deal_id`, `dealname`, `dealstage`, `deal_link`, `closed_won_date`, `closed_lost_date`, `main_lost_reason`, `deal_time_period`, `deal_time_to_close_days`, `deal_company_size` (bucketed: 1, 2, 3_5, 6_10, 11+), `deal_company_size_raw`, `current_solution`, `saas_package`, `saas_package_signed`, `phone_package_signed`, `genius_ai_phone_package_signed`, `payment_frequency`, `number_of_user_signed`, `number_of_monthly_jobs`.

### Contact identity
`contact_id`, `contact_name`, `email`, `phone`, `contact_link`, `current_lead_status`, `interest_level`, `buyer_timeline`, `socialsignup`, `sequence_enrollment`, `city`, `state`, `account_id`, `account_name`, `company_id`, `company_name`, `contact_create_date`, `contact_last_conversion_date`, `contact_last_open_date`.

### Segmentation
`industry`, `industry_tier`, `vertical_buckets`, `package_name_bucket`, `lead_company_size`, `have_dispatcher`, `sdr_lead_type`.

### Lead source / attribution
`lead_channel`, `lead_source`, `source_picklist`, `lead_type`, `conversion_type`, `device`, `campaign`, `ad_set`, `conference_webinar_name`, `gtm_initiative`, `sdr_campaign`.

**UTM (single set, from the cycle-opening lifecycle event):** `utm_source`, `utm_medium`, `utm_campaign`, `utm_adgroup`, `utm_term`, `utm_device`, `utm_content`. There is no first-touch/last-touch split on this table — all seven describe the conversion event that opened the cycle. When the user asks "what campaign / source drove this cycle?", these are the columns to use.

### Team attribution
`attributed_ae`, `attributed_sales_team_lead`, `attributed_inbound_sdr`, `attributed_first_team_owner` (Outbound / Inbound SDRs / AEs / Self Serve / Unassigned), `attributed_inbound_sdr_source`, `seller` (Self Serve / Sales), `sales_pod`.

### Partnership / distributor
`partner_key`, `partnership_type` (Influencer / Integrated / Referral), `partner_owner`, `partner_sales_rep_name`, `partner_sales_rep_email`, `distributor` (referring / Trane / American Standard), `state_province`, `trane_ames_submmision_attribution`.

### Speed-to-lead
`speed_to_lead_minutes`, `speed_to_lead_bucket` (0-15 min / 15-60 / 1-3h / 3-5h / >5h), `is_speed_to_lead`, `is_speed_to_lead_15_min`, `eligible_for_speed_to_lead_in_control`, `speed_to_lead_first_contact_event` (CALL / MEETING / ZENDESK), `first_connected_call_date`, `first_connected_call_duration_sec`.

### Nurture / reopen
`nurture_reason`, `is_nurtured`, `is_reopen`, `reopen_reason`.

### Timing metrics
`deal_time_to_close_days`, `lead_time_to_close_days`, `lead_time_to_sql_days`, `lead_time_to_win_days`, `win_to_sql_days`.

### Other
`adopted_workizpay`, `participate_in_onboarding`, `mbg_months_to_refund`, `gmv_flag` (1/0 from `general_all_valid_accounts` — account total GMV over $10K), `experiment_name`, `experiment_version` (A/B-test tagging fields; currently undocumented in dbt), `general_helper` (constant 1, BI aggregation helper), `last_updated_at`.