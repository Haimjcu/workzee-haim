# Question recipes

Plain-English questions a CSM/PM/exec might ask, mapped to the right table, columns, filters, and gotchas. If a user's question is similar to one of these, start here.

Each recipe assumes the hard rules from `SKILL.md` apply (active filter, latest complete month, plain-English framing, hide SQL by default, sanity-check zero/suspicious results, calendar quarters, USD, franchise children counted individually, no test-account filter, LIMIT 1000 on row-level queries, etc.).

All table references use the `analytics` dataset:
- `genial-runway-125805.analytics.general_customer_360`
- `genial-runway-125805.analytics.gtm_attribution_model_unified`
- `genial-runway-125805.analytics.gtm_leads_journey`

---

## REVENUE & GROWTH

### 1. "What's our MRR / ARR right now?"
**Table:** `general_customer_360`
**Filter:** latest complete `month`, `SAASCharge > 0`
**Metric:** `SUM(reported_mrr)` — and `× 12` for ARR
**Gotcha:** never sum across multiple months.

### 2. "How has MRR changed over the last 12 months?"
**Table:** `general_customer_360`
**Filter:** `SAASCharge > 0`
**Approach:** group by `month`, sum `reported_mrr` per month for the last 12 complete months. Show MoM absolute and % change.
**Gotcha:** exclude the partial current month or label it explicitly.

### 3. "What's our NDR / GRR?"
**Table:** `general_customer_360`
**Columns:** `ndr`, `grr` — pre-calculated ratios. Don't recompute, don't sum. Show latest month or trend over time.
**Gotcha:** confirm the user's definition of NDR/GRR if it might differ.

### 4. "MRR by industry / vertical / package"
**Table:** `general_customer_360`
**Filter:** latest complete month, `SAASCharge > 0`
**Group by:** `industry`, `vertical_buckets`, or `package_name_bucket`
**Metric:** `SUM(reported_mrr)`, `COUNT(DISTINCT account_id)`, average MRR per account.

### 5. "Top 20 accounts by MRR right now"
**Table:** `general_customer_360`
**Filter:** latest complete month, `SAASCharge > 0`
**Output:** `account_id`, `account_name`, `reported_mrr`, `package_name_bucket`, `industry` ordered by MRR desc.

---

## CHURN & RETENTION

### 6. "How many customers churned last month / last quarter?"
**Table:** `general_customer_360`
**Filter:** `last_churn_month` in the period in question. **Do not** apply the `SAASCharge > 0` filter.
**Metric:** `COUNT(DISTINCT account_id)`
**Gotcha:** an account can churn and reactivate; `last_churn_month` only counts the most recent churn event.

### 7. "What are the top churn reasons?"
**Table:** `general_customer_360`
**Filter:** `last_churn_month` in the desired period, exclude null `last_churn_reason`
**Group by:** `last_churn_reason`, `COUNT(DISTINCT account_id)` desc
**Bonus:** `ai_churn_reason` and `ai_churn_summary` are richer.

### 8. "Which paying accounts look like churn risks?"
**Table:** `general_customer_360`
**Filter:** latest complete month, `SAASCharge > 0`
**Risk signals (combine any):** `has_saved_cancellation_ticket = 1` recently; `subjects_concat` mentions cancellation/refund; recent drop in `number_of_done_jobs` or `num_users` MoM; `ndr < 1`; recent ticket spikes.
**Output:** account list with which signals fired.
**Gotcha:** there's no canonical "churn risk score" column.

### 9. "Cohort retention — how many of accounts that started in [month] are still paying?"
**Table:** `general_customer_360`
**Cohort definition:** `DATE_TRUNC(first_payment_date, MONTH) = '<cohort month>'` — accounts that started paying in that month.
**Approach:** for each subsequent `month`, count `DISTINCT account_id WHERE SAASCharge > 0` from that cohort.

```sql
with cohort as (
  select distinct account_id
  from `genial-runway-125805.analytics.general_customer_360`
  where date_trunc(first_payment_date, month) = '2025-01-01'
)
select c360.month,
       count(distinct c360.account_id)                         as paying_accounts,
       count(distinct c360.account_id) / (select count(*) from cohort) as retention_rate
from `genial-runway-125805.analytics.general_customer_360` c360
inner join cohort using (account_id)
where c360.SAASCharge > 0
  and c360.month >= '2025-01-01'
group by c360.month
order by c360.month;
```

### 9a. "How many new customers did we get in [period]?"
**Table:** `general_customer_360`
**Two definitions — pick one:**
- **Started paying** (default for "new customer", "new cohorts", "new logos") → `first_payment_date` in period
- **Started a trial** (for "new signups") → `truely_created` in period

```sql
-- New paying customers in March 2026
select count(distinct account_id) as new_paying_customers
from `genial-runway-125805.analytics.general_customer_360`
where first_payment_date >= '2026-03-01'
  and first_payment_date <  '2026-04-01';
```

If unclear which definition the user wants, ask.

### 9b. "QTD / MTD — how are we tracking this quarter / month?"
**Table:** `general_customer_360` (for revenue) or `gtm_attribution_model_unified` (for funnel)
**Approach:** filter the date range to start-of-period through today, AND ALSO compute the same period last year for comparison. Always label clearly that the current period is partial.

```sql
-- New ARR QTD vs same period last year
with this_qtd as (
  select sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won, 0)) as new_arr
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where date >= date_trunc(current_date(), quarter)
    and date <= current_date()
),
last_year_same_period as (
  select sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won, 0)) as new_arr
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where date >= date_sub(date_trunc(current_date(), quarter), interval 1 year)
    and date <= date_sub(current_date(), interval 1 year)
)
select t.new_arr   as qtd_new_arr,
       l.new_arr   as last_year_same_period_new_arr,
       safe_divide(t.new_arr - l.new_arr, l.new_arr) as yoy_change
from this_qtd t, last_year_same_period l;
```

**Gotcha:** comparing QTD to a full prior quarter is misleading — always compare to the same-length window in the prior year (or prior quarter). Label the partial-period clearly in the answer.

---

## EXPANSION & UPSELL

### 10. "Which paying accounts have open expansion deals?"
**Table:** `general_customer_360`
**Filter:** latest complete month, `SAASCharge > 0`, AND any of (`open_sales_deal`, `open_workiz_pay_deal`, `open_workiz_card_deal`, `open_genius_answering_deal`) `= 1`
**Output:** account list with which deals are open.

### 11. "Which accounts upgraded their package this month?"
**Table:** `general_customer_360`
**Filter:** latest complete month, `SAASCharge > 0`, `package_name_bucket != last_package_name_bucket`
**Output:** account, `last_package_name_bucket → package_name_bucket`, MRR change.
**Gotcha:** this catches both upgrades and downgrades; mention which.

### 12. "Adoption of [feature] among paying customers"
**Table:** `general_customer_360`
**Filter:** latest complete month, `SAASCharge > 0`
**Metrics:** % of paying accounts where the feature usage column > 0 (e.g. `templates_used_count`, `sp_total_proposals_sent`, `total_service_plans`, `has_workizpay`).
**Gotcha:** "adopters" usually means used at least once; clarify with the user if they want active adopters (e.g. used in the last 3 months).

---

## SALES FUNNEL — use `gtm_attribution_model_unified`

The unified table is in long format. **The blessed pattern is `SUM(IF object_type = '<stage>' THEN is_<flag> END)`** — this matches the Tableau calculated fields the team uses. Don't `COUNT(*) WHERE object_type = '<stage>'` — that over-counts because some stage rows have the flag set to 0.

### 13. "How many leads / MQLs / SQLs / wins did we have last month?"
**Table:** `gtm_attribution_model_unified`
**Approach:** sum each flag, gated by `object_type` match.

```sql
select sum(if(object_type = 'Lead',                       is_lead,         0)) as leads,
       sum(if(object_type = 'Lead',                       is_assigned_lead,0)) as assigned_leads,
       sum(if(object_type = 'Lead',                       is_mql,          0)) as mqls,
       sum(if(object_type = 'SQL',                        is_sql,          0)) as sqls,
       sum(if(object_type = 'Meeting Sat',                is_sat,          0)) as meetings_sat,
       sum(if(object_type = 'Deal Closed',                is_deal_won,     0)) as wins,
       sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won,    0)) as new_arr
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where date >= '2026-03-01'
  and date <  '2026-04-01';
```

**Gotcha:** each stage uses its own date — a lead from Jan that wins in Mar shows up in Mar's wins (correct), not Jan's. This is the "what happened in the period" view.

### 14. "What's our funnel conversion this quarter?" (cohort-style)
**Table:** `gtm_attribution_model_unified`
**Approach:** anchor on Lead rows for the period, then look at later events for the same `contact_id + cycle_id`. For cohort questions, **`COUNT(DISTINCT contact_id)` is appropriate** — you want unique people who reached each stage, not weighted flag sums.

```sql
with lead_cohort as (
  select contact_id,
         cycle_id
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where object_type = 'Lead'
    and is_lead    = 1
    and date between '2026-01-01' and '2026-03-31'
)
select count(distinct case when u.object_type = 'Lead'                                  then u.contact_id end) as leads,
       count(distinct case when u.object_type = 'SQL'                                   then u.contact_id end) as sqls,
       count(distinct case when u.object_type = 'Deal Closed' and u.is_deal_won = 1     then u.contact_id end) as wins
from `genial-runway-125805.analytics.gtm_attribution_model_unified` u
inner join lead_cohort lc using (contact_id, cycle_id);
```

**Gotcha:** anchoring by lead conversion period gives cohort-style funnel (good for "of this month's leads, what happened?"). Anchoring each stage by its own date (recipe 13) gives "what happened in the period" (good for monthly reports). Pick one and label it.

**Two patterns, two uses:**
- Aggregate funnel reporting → use `SUM(IF object_type = 'X' THEN is_X END)` (recipe 13 pattern, matches Tableau)
- Cohort funnel ("of these leads, how many converted?") → use `COUNT(DISTINCT contact_id)` joined back to the cohort (this recipe)

### 15. "Top AEs by ARR won / win rate this quarter"
**Table:** `gtm_attribution_model_unified`
**Filter:** `date in <quarter>`
**Group by:** `attributed_ae`
**Metrics:** wins = `SUM(IF object_type = 'Deal Closed' THEN is_deal_won END)`, New ARR = `SUM(IF object_type = 'Deal Closed' AND is_deal_won = 1 THEN arr_won END)`, win rate = wins / SQLs.

```sql
select attributed_ae,
       sum(if(object_type = 'SQL',                                        is_sql,      0)) as sqls,
       sum(if(object_type = 'Deal Closed',                                is_deal_won, 0)) as wins,
       sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won,                0)) as new_arr,
       safe_divide(
         sum(if(object_type = 'Deal Closed', is_deal_won, 0)),
         sum(if(object_type = 'SQL',         is_sql,      0))
       )                                                                                   as win_rate
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where date between '2026-01-01' and '2026-03-31'
group by attributed_ae
order by new_arr desc;
```

**Gotcha:** "win rate" can also mean Lead→Win or MQL→Win — clarify if needed. SQL→Win is the most common default.

### 16. "Pipeline generated by lead channel"
**Table:** `gtm_attribution_model_unified`
**Filter:** `date in <period>`
**Group by:** `lead_channel`
**Metric:** `SUM(IF object_type = 'SQL' THEN viable_pipeline_generated END)` (capped) or `total_pipeline_generated` (uncapped).

```sql
select lead_channel,
       sum(if(object_type = 'SQL', viable_pipeline_generated, 0)) as viable_pipeline,
       sum(if(object_type = 'SQL', total_pipeline_generated,  0)) as total_pipeline,
       sum(if(object_type = 'SQL', is_sql,                    0)) as sqls
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where date >= '2026-01-01'
  and date <  '2026-04-01'
group by lead_channel
order by viable_pipeline desc;
```

**Gotcha:** Self-Serve already excluded from pipeline columns.

### 17. "Speed-to-lead — how fast are we contacting new leads?"
**Table:** `gtm_attribution_model_unified`
**Filter:** anchor on `object_type = 'Lead'` rows; eligibility flag must be `= 1`
**Metrics:** rate = `SUM(is_speed_to_lead) / SUM(eligible_for_speed_to_lead_in_control)`. Distribution by `speed_to_lead_bucket`.

```sql
select speed_to_lead_bucket,
       sum(eligible_for_speed_to_lead_in_control) as eligible,
       sum(is_speed_to_lead)                      as on_time,
       safe_divide(sum(is_speed_to_lead), sum(eligible_for_speed_to_lead_in_control)) as on_time_rate
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where object_type = 'Lead'
  and date >= date_sub(current_date(), interval 90 day)
  and eligible_for_speed_to_lead_in_control = 1
group by speed_to_lead_bucket
order by speed_to_lead_bucket;
```

**Gotcha:** without the eligibility filter you'll dilute with leads that came in at night / on holidays.

### 18. "Performance by lead source / channel"
**Table:** `gtm_attribution_model_unified`
**Approach:** sum each flag gated by the matching `object_type`, group by `lead_channel`.

```sql
select lead_channel,
       sum(if(object_type = 'Lead',                       is_lead,         0)) as leads,
       sum(if(object_type = 'SQL',                        is_sql,          0)) as sqls,
       sum(if(object_type = 'Deal Closed',                is_deal_won,     0)) as wins,
       sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won,    0)) as new_arr
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where date >= date_sub(current_date(), interval 90 day)
group by lead_channel
order by wins desc;
```

**Gotcha:** `lead_channel` is the canonical three-way split (Marketing / BizDev / Outbound). For the Inbound vs Outreach sub-cut within a channel, filter on `opening_cycle_conversion` (`'Outreach CE'` = Outreach; everything else = Inbound). For finer cuts on where the lead came from, use `lead_source`, `source_picklist`, or `lead_type`.

---

## CONTACT / ACCOUNT DEEP-DIVES — use `gtm_leads_journey`

Only reach for this table when the question is about a specific contact, account, or a small set. It's heavy and the unified attribution table answers most aggregate questions better.

### 19. "Show me the full journey for [contact/account]"
**Table:** `gtm_leads_journey`
**Filter:** `contact_id = '...'` (or `account_id = '...'`)
**Order by:** `engagement_date`
**Output:** timeline of milestones + interactions with subjects, owners, outcomes, recordings.

### 20. "How many calls / meetings / emails did we have with [account]?"
**Table:** `gtm_leads_journey`
**Filter:** `account_id = '...'`, `engagement_type IN (...)`
**Group by:** `engagement_type` for breakdown, or single COUNTIF columns:

```sql
select countif(engagement_type in ('Outbound connected call','Inbound connected call')) as connected_calls,
       countif(engagement_type  = 'Meeting completed')                                  as meetings_sat,
       countif(engagement_type  = 'Outgoing email')                                     as emails_sent
from `genial-runway-125805.analytics.gtm_leads_journey`
where account_id = '<account_id>';
```

**Gotcha:** "calls" is ambiguous — confirm whether the user means connected only or all attempts. Connected is usually the right default.

---

## CROSS-TABLE

### 21. "Of customers we won last quarter, what's their current MRR / churn status?"
**Tables:** c360 + unified attribution. **Read `references/joining_tables.md` first.**
**Approach:** start from `gtm_attribution_model_unified` filtered to `object_type = 'Deal Closed' AND is_deal_won = 1` to get the won-account list with `arr_won`, then left-join the latest `general_customer_360` row per `account_id`.
**Gotcha:** some won deals have `account_id IS NULL` (data gap) — count them but show MRR as null.

### 22. "MRR by acquiring AE / lead channel"
**Tables:** c360 + unified attribution. Aggregate attribution to one row per `account_id` (most recent won deal's AE/channel), then join to latest c360 per account.
**Gotcha:** an account can have multiple won deals over time — pick the rule (most recent, first, biggest) and state it.

---

## ICP / SEGMENTATION (uses `references/business_definitions.md`)

### 23. "How many ICP customers / leads do we have?"
**ICP** = Complex or Service vertical buckets. Filter by `vertical_buckets IN ('Complex', 'Service')`.

For paying customers right now (c360):
```sql
select count(distinct account_id) as icp_paying_customers,
       sum(reported_mrr)          as icp_mrr
from `genial-runway-125805.analytics.general_customer_360`
where month = (select max(month) from `genial-runway-125805.analytics.general_customer_360`)
  and SAASCharge > 0
  and vertical_buckets in ('Complex', 'Service');
```

For leads / wins in a period (unified attribution):
```sql
select sum(if(object_type = 'Lead',                       is_lead,         0)) as icp_leads,
       sum(if(object_type = 'Deal Closed',                is_deal_won,     0)) as icp_wins
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where date >= '2026-01-01'
  and vertical_buckets in ('Complex', 'Service');
```

### 24. "MRR / customers by account tier (SMB / Mid Market / Enterprise)"
**Tables:** c360
**Column:** `account_tier`
**Gotcha:** account tier never goes backwards once set, so don't recompute it from current ARR — use the column directly.

```sql
select account_tier,
       count(distinct account_id) as accounts,
       sum(reported_mrr)          as total_mrr,
       avg(reported_mrr)          as avg_mrr_per_account
from `genial-runway-125805.analytics.general_customer_360`
where month = (select max(month) from `genial-runway-125805.analytics.general_customer_360`)
  and SAASCharge > 0
group by account_tier
order by total_mrr desc;
```

### 25. "Performance against Tier A competitors"
The "Tier A FSMs" are the eight FSMs we compete most directly with (see `business_definitions.md`). Use `current_solution` on attribution to filter.

```sql
select current_solution,
       sum(if(object_type = 'Lead',                                            is_lead,     0)) as leads,
       sum(if(object_type = 'Deal Closed',                                     is_deal_won, 0)) as wins,
       sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won,                     0)) as new_arr
from `genial-runway-125805.analytics.gtm_attribution_model_unified`
where date >= '2026-01-01'
  and current_solution in (
    'Jobber','Housecall Pro','Service Fusion','FieldPulse',
    'ServiceTitan','FieldEdge','Sera','Payzer','WEXFSM'
  )
group by current_solution
order by wins desc;
```

---

## NICHE BUT COMMON

### 26. "Roll up to franchise group" / "by parent account"
By default, franchise children are individual customers (per the hard rule). But the user may explicitly ask for franchise rollup. In that case, use `parent_id` to roll up; treat children with no `parent_id` as their own group.

```sql
select coalesce(parent_id, account_id) as franchise_group_id,
       count(distinct account_id)      as locations,
       sum(reported_mrr)               as group_mrr
from `genial-runway-125805.analytics.general_customer_360`
where month = (select max(month) from `genial-runway-125805.analytics.general_customer_360`)
  and SAASCharge > 0
group by franchise_group_id
order by group_mrr desc
limit 1000;
```

### 27. "How did [metric] change MoM / YoY?"
**Approach:** compute the metric for two periods, show absolute and % change.

```sql
-- New ARR for last complete month vs same month last year
with this_period as (
  select sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won, 0)) as new_arr
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where date_trunc(date, month) = date_trunc(date_sub(current_date(), interval 1 month), month)
),
last_year as (
  select sum(if(object_type = 'Deal Closed' and is_deal_won = 1, arr_won, 0)) as new_arr
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where date_trunc(date, month) = date_trunc(date_sub(current_date(), interval 13 month), month)
)
select t.new_arr                                      as this_period,
       l.new_arr                                      as last_year_same_period,
       t.new_arr - l.new_arr                          as abs_change,
       safe_divide(t.new_arr - l.new_arr, l.new_arr) as yoy_change
from this_period t, last_year l;
```

**Gotcha:** always state which two periods are being compared in the answer (e.g. "March 2026 vs March 2025"). Don't show only the percent; absolute change matters too — a 100% YoY change on a tiny base is less meaningful than a 5% change on a large one.

---

## WHEN A QUERY RETURNS NOTHING OR LOOKS WRONG

This isn't a recipe — it's a behavior. If a query returns 0 rows, an obviously-wrong number, or numbers that don't pass a smell test (e.g. 0% conversion, 100% retention, customer count higher than the org's known total):

1. **Don't report the number.** Stop.
2. **Walk the user through the filter logic** in plain English. "I filtered for paying accounts with `SAASCharge > 0` in March 2026 and got 0 rows."
3. **Hypothesize what might be wrong** — wrong column? Wrong period? Filter too narrow? Wrong table?
4. **Ask the user** before re-running.

This protects against silently-wrong answers, which are the most damaging failure mode for a non-technical audience.