# Joining the analytics tables

Most questions are answered by **one** table. Reach for a join only when the question genuinely spans them.

## Join keys

- **`account_id`** — links any of the three tables together at the account level. But it's **sparse** on `gtm_attribution_model_unified` (only populated when a deal is linked to a Workiz account, primarily for closed-won deals) and **null on a couple of row types** in `gtm_leads_journey` (`Contact create date`, `First connected call date`).
- **`contact_id`** — links `gtm_attribution_model_unified` ↔ `gtm_leads_journey` directly. Always populated on both.

## The grain mismatch

| | `general_customer_360` | `gtm_attribution_model_unified` | `gtm_leads_journey` |
|---|---|---|---|
| Grain | account × month | contact × cycle × stage event | contact × engagement event |
| Rows per account | up to 30 | up to 30 (5 cycles × 6 stages) × contacts | many (every interaction) |
| Time dimension | `month` | `date` (per stage event) | `engagement_date` |
| History | last 30 months | full (incl. pre-2024) | 2024-01-01 onward |

A naive join between any two of these will multiply rows. **Always aggregate one side first to the desired grain, then join.**

## Recipe 1 — "For accounts we won in period X, what's their current MRR?"
*(c360 + attribution unified)*

```sql
with won_deals as (
  select account_id,
         sum(arr_won)              as arr_won_total,
         max(date)                 as last_won_date
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where object_type = 'Deal Closed'
    and is_deal_won = 1
    and date >= '2026-01-01'
    and account_id is not null
  group by account_id
),
latest_c360 as (
  select c.account_id,
         c.reported_mrr,
         c.package_name_bucket,
         c.is_churned
  from `genial-runway-125805.analytics.general_customer_360` c
  inner join (
    select account_id,
           max(month) as latest_month
    from `genial-runway-125805.analytics.general_customer_360`
    where SAASCharge > 0
    group by account_id
  ) m
    on  c.account_id = m.account_id
    and c.month      = m.latest_month
)
select w.account_id,
       w.arr_won_total,
       l.reported_mrr             as current_mrr,
       l.package_name_bucket      as current_package,
       l.is_churned               as is_churned_now
from won_deals w
left join latest_c360 l
  on w.account_id = l.account_id;
```

## Recipe 2 — "Current MRR by lead channel"
*(c360 + attribution unified)*

Pick one channel per account from attribution (most recent won deal), then join to latest c360.

```sql
with channel_per_account as (
  select account_id,
         array_agg(lead_channel order by date desc limit 1)[offset(0)] as lead_channel
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where object_type = 'Deal Closed'
    and is_deal_won = 1
    and account_id is not null
  group by account_id
),
latest_c360 as (
  select account_id,
         reported_mrr
  from `genial-runway-125805.analytics.general_customer_360`
  where month = (
    select max(month)
    from `genial-runway-125805.analytics.general_customer_360`
  )
    and SAASCharge > 0
)
select c.lead_channel,
       count(distinct l.account_id) as accounts,
       sum(l.reported_mrr)          as total_mrr
from latest_c360 l
left join channel_per_account c
  on l.account_id = c.account_id
group by c.lead_channel
order by total_mrr desc;
```

## Recipe 3 — "Engagement counts for a specific won deal's contact"
*(attribution unified + leads journey)*

```sql
with won_contacts as (
  select contact_id,
         arr_won
  from `genial-runway-125805.analytics.gtm_attribution_model_unified`
  where object_type = 'Deal Closed'
    and is_deal_won = 1
    and account_id  = '<account_id>'
)
select w.contact_id,
       w.arr_won,
       count(*) filter (where engagement_type in ('Outbound connected call','Inbound connected call')) as connected_calls,
       count(*) filter (where engagement_type  = 'Meeting completed')                                  as meetings_sat,
       count(*) filter (where engagement_type  = 'Outgoing email')                                     as emails_sent
from won_contacts w
left join `genial-runway-125805.analytics.gtm_leads_journey` j
  on w.contact_id = j.contact_id
group by w.contact_id,
         w.arr_won;
```
*(BigQuery doesn't support `FILTER` on aggregates — use `COUNTIF` or `SUM(CASE WHEN ... THEN 1 ELSE 0 END)` instead. The pattern above is for clarity.)*

## When NOT to join

- The user only asks about funnel metrics → unified attribution alone.
- The user only asks about MRR / churn / usage → c360 alone.
- The user only asks about a specific contact's engagement history → journey alone.
- The user asks "what's our MRR" → just c360, no join needed even though attribution has revenue too. (Attribution's `arr_won` is deal-time ARR, not current state.)

If you can answer with one table, do.

## Quick checklist before joining

1. Does this really need both? (Often the answer is no.)
2. Which is the "spine" — accounts? deals? contacts?
3. Aggregate the other side to that spine's grain first.
4. For c360, decide which `month` (latest? same month as the deal close? specific month?).
5. State the grain clearly in the answer.