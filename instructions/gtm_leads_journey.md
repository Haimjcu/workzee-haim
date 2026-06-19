# `gtm_leads_journey` reference

`` `genial-runway-125805.analytics.gtm_leads_journey` ``

> Synced to the `workiz_dbt` model `gtm_leads_journey` (dbt unique_id `model.workiz_dbt.gtm_leads_journey`). dbt is the source of truth for columns and descriptions.

## What this table is

A unified timeline of every engagement event for a contact: every meeting, every email, every call, plus the GTM milestone dates. It's the table for **drilling into a specific lead, contact, or account** — what happened, when, with whom, and what was said.

**Use this table only for:**
- A specific contact, account, or named individual (e.g. "show me everything we did with [account name]")
- Engagement counts (calls, meetings, emails) for a specific contact or small group
- Investigating why a deal won or lost — the actual conversation flow
- Speed-to-engagement deep dives on specific leads

**Do not use this for** aggregate funnel metrics, channel reporting, or anything that's easily answered by `gtm_attribution_model_unified` — it's heavier and the unified attribution table already aggregates the right way.

## Time window

This table covers **2024-01-01 onward only**. If a user asks for engagement deep-dives on older contacts, flag the limitation. (This is rare — most engagement deep-dives are recent.)

## Grain

**One row per `contact_id` × `engagement_type` × `engagement_id` × `engagement_date`.** A single contact has many rows — one per meeting, email, call, plus one per GTM milestone date.

## The two row "shapes"

Rows fall into two categories. Knowing which shape you're dealing with tells you which columns are populated.

### Shape 1: Engagement events (meeting / email / call)
These are real interactions captured in HubSpot.

`engagement_type` is one of:
- **Meetings:** `Meeting scheduled`, `Meeting completed`
- **Emails:** `Outgoing email`, `Incoming email`
- **Calls:** `Outbound unanswered call`, `Inbound unanswered call`, `Outbound connected call`, `Inbound connected call`, `Outbound call lead to meeting`, `Inbound call lead to meeting`, `Outbound call`, `Inbound call`, `Other call`

For these rows, **populated**: `subject`, `content`, `engagement_id`, `engagement_date`, `owner`, `team`, plus type-specific columns:
- Meetings: `meeting_outcome` (e.g. COMPLETED, NO_SHOW)
- Emails: `email_clicked`, `email_opened`
- Calls: `call_recording_url`

For these rows, **null**: `cycle_id`, `partner_key`, `campaign`, `lead_type`, `lead_source`, `main_lost_reason`, `team_size`, all `utm_*` columns.

### Shape 2: GTM milestone events
These are date markers on the contact-cycle, not real interactions.

`engagement_type` is one of: `Conversion date`, `Cycle end`, `MQL date`, `SQL date`, `Meeting SAT date`, `Discovery meeting SAT date`, `Closed won date`, `Closed lost date`, `Nurture date`, `MBG date`, plus the contact-level `Contact create date` and `First connected call date`.

For these rows, **populated**: `engagement_date`, `cycle_id`, plus most attribution context: `partner_key`, `campaign`, `lead_type`, `lead_source`, `team_size`, `utm_*` (when available on the conversion event), `main_lost_reason` (only on `Closed lost date` rows).

For these rows, **null**: `subject`, `content`, `engagement_id`, `owner`, `team`, `meeting_outcome`, `email_clicked`, `email_opened`, `call_recording_url`.

The `Contact create date` and `First connected call date` rows are the most context-poor — even `account_id` and `cycle_id` are null on those (a contact can span multiple cycles/accounts).

## How to use it

### Pattern A — full timeline for one contact
Order by `engagement_date` and you get the lead's entire journey, milestones interleaved with actual interactions.

```sql
select engagement_date,
       engagement_type,
       owner,
       subject,
       meeting_outcome,
       email_opened,
       email_clicked,
       call_recording_url
from `genial-runway-125805.analytics.gtm_leads_journey`
where contact_id = '<contact_id>'
order by engagement_date;
```

### Pattern B — engagement counts for a contact or account
"How many calls / meetings / emails did we have with X?"

```sql
select engagement_type,
       count(*) as events
from `genial-runway-125805.analytics.gtm_leads_journey`
where account_id = '<account_id>'
  and engagement_type in (
    'Meeting completed', 'Outgoing email', 'Incoming email',
    'Outbound connected call', 'Inbound connected call'
  )
group by engagement_type
order by events desc;
```

### Pattern C — engagement summary per AE / team
"How many connected calls did each AE make in March?"

```sql
select owner                                                        as ae,
       count(*)                                                     as connected_calls,
       count(distinct contact_id)                                   as unique_contacts
from `genial-runway-125805.analytics.gtm_leads_journey`
where engagement_type in ('Outbound connected call', 'Inbound connected call')
  and engagement_date >= '2026-03-01'
  and engagement_date <  '2026-04-01'
group by owner
order by connected_calls desc;
```

### Pattern D — find calls/meetings by content
The `subject` and `content` columns let you search interactions by topic. Useful for "did we ever talk about [feature]?"

## Columns

### Identity
`contact_id` (always populated, STRING), `account_id` (null on contact-level events), `is_master`, `industry`, `industry_tier`.

### Row grain
`engagement_type`, `engagement_id`, `engagement_date`.

### Engagement content
`subject`, `content`, `owner`, `team`.

### Engagement-type-specific
`meeting_outcome` (meetings only), `email_clicked` / `email_opened` (emails only), `call_recording_url` (calls only).

### Milestone-specific (null for engagements)
`cycle_id`, `partner_key`, `campaign`, `lead_type`, `lead_source`, `team_size`, `main_lost_reason` (only on `Closed lost date`).

### UTM (milestone events only, when conversion event had UTM data)
`utm_source`, `utm_medium`, `utm_campaign`, `utm_adgroup`, `utm_content`, `utm_term`, `utm_device`.

## Common pitfalls

1. **Don't aggregate broadly across the whole table.** It's huge and most aggregate questions are better answered by the unified attribution table.
2. **Calls have multiple sub-types.** "How many calls?" might mean any call, only connected, only outbound, etc. — check with the user. Connected calls are usually what people mean.
3. **A "call lead to meeting" is also a connected call.** Don't double-count if you union types.
4. **Email rows include both incoming and outgoing.** "How many emails sent?" should filter `engagement_type = 'Outgoing email'`.
5. **Milestone rows don't have an `owner`.** When asking "who did X?", filter to engagement rows only.
6. **`account_id` is null on `Contact create date` and `First connected call date` rows.** Don't filter on `account_id IS NOT NULL` if you want those events included.