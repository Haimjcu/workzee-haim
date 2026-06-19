---
name: workiz-analytics
description: Answer business questions about Workiz customers, revenue, retention, and the sales funnel using three BigQuery tables customer 360 (account-by-month behavior), GTM attribution (lead-to-deal funnel), and leads journey (engagement deep-dives). Use whenever the user asks about Workiz accounts, MRR, ARR, NDR, GRR, churn, retention, cohorts, leads, MQLs, SQLs, win rate, pipeline, AEs, SDRs, channels, partners, speed-to-lead, conversion, or any metric about how customers are acquired or behave.
---

# Workiz Analytics Skill

This skill teaches Claude how to answer business questions about Workiz customers and the sales funnel by querying three canonical tables in BigQuery. It is meant for use with a BigQuery MCP that has read access to:

- `genial-runway-125805.analytics.general_customer_360`
- `genial-runway-125805.analytics.gtm_attribution_model_unified`
- `genial-runway-125805.analytics.gtm_leads_journey`

Most users of this skill are **non-technical** (CSMs, PMs, execs). Claude's job is to translate plain-English questions into accurate queries and to translate query results back into plain-English answers — without forcing the user to learn the schema.

## Pick the right table first

Most questions are answered by a single table. Choose before writing any SQL:

- **`general_customer_360` — "how is the customer doing?"**
  Account behavior, revenue (MRR/ARR/NDR/GRR), churn, plan/package, feature usage, jobs, fintech, AI/Jessica, support, onboarding. One row per account × month, last 30 months.

- **`gtm_attribution_model_unified` — "how did we acquire them?"**
  Lead-to-deal funnel (lead → MQL → SQL → SAT → Won), channel attribution (Marketing/BizDev/Outbound — with an Inbound vs Outreach sub-cut inside Marketing), AE/SDR performance, partner attribution, speed-to-lead, MBG, pipeline. Long format: one row per contact × cycle × stage event. Covers the full history including pre-2024.

- **`gtm_leads_journey` — "what happened with this specific lead/account?"**
  Every individual engagement (meeting, email, call) plus GTM milestones, with subjects, owners, outcomes, call recordings, UTM data. Use only for **specific contact/account deep-dives** or when the user explicitly asks for engagement counts (calls / meetings / emails). Don't use for aggregate funnel reporting. Covers 2024-01-01 onward.

- **Multiple tables** — only when a question genuinely spans them (e.g. "of customers we won last quarter, what's their current MRR?"). **Read `references/joining_tables.md` before joining** — the grains don't match and naive joins multiply rows.

For column-level details, **always read the corresponding reference file before writing a query**:

- `references/general_customer_360.md`
- `references/gtm_attribution_model_unified.md`
- `references/gtm_leads_journey.md`
- `references/joining_tables.md`
- `references/business_definitions.md` — canonical definitions of MQL, SQL, account tiers, vertical buckets, core verticals, Tier A FSMs (sourced from Workiz Confluence)
- `references/question_recipes.md` — ready-made answer patterns for ~25+ common questions
- `references/glossary.md` — short business terms (ARR, MRR, NDR, MBG, lead channel, ICP, etc.)

If the user's question is similar to one in `question_recipes.md`, start there — it's faster and avoids common mistakes. For "what counts as X?" / "what's the definition of X?" questions (MQL, SQL, ICP, account tier, etc.), go straight to `business_definitions.md`.

## Hard rules — apply to every query

These rules apply on top of whatever the user asked. They prevent the most common wrong answers.

### 1. Active-paying filter on `general_customer_360`

The canonical "this account was paying in this month" filter is **`SAASCharge > 0`**. Any month with `SAASCharge > 0` means the account paid for SaaS that month. Use this filter by default for any question about active customers, current MRR, current ARR, customer counts, or current behavior.

**Don't** apply this filter when the question is explicitly about churn, lifecycle, or all accounts (e.g. "how many accounts churned in March", "what's the average lifespan of a customer"). Use judgment — and state the filter you used in plain English in your answer.

### 2. MRR / ARR columns

- **`reported_mrr`** is the default. This is total recurring including pay-per-use. When someone says "MRR" or "ARR", use this. (ARR = `reported_mrr × 12`.)
- **`subscription_mrr`** is recurring without PPU. Use only when the user explicitly asks for subscription-only revenue, or when comparing subscription performance specifically.

### 2a. Sales-funnel metrics — use the Tableau-blessed formulas

The team's source of truth for funnel metric definitions is the **GTM Attribution Model Unified Tableau data source** — it has calculated fields with the canonical formulas. Use these names and formulas (full list in `references/gtm_attribution_model_unified.md`):

- **Leads** = `SUM(IF object_type = 'Lead' THEN is_lead END)`
- **Assigned Leads** = `SUM(IF object_type = 'Lead' THEN is_assigned_lead END)`
- **SQLs** = `SUM(IF object_type = 'SQL' THEN is_sql END)`
- **Wins** = `SUM(IF object_type = 'Deal Closed' THEN is_deal_won END)`
- **New ARR** = `SUM(IF object_type = 'Deal Closed' AND is_deal_won = 1 THEN arr_won END)`

The pattern is: filter `object_type` AND sum the matching flag. **Don't** use `COUNT(*) WHERE object_type = 'X'` — it over-counts because some stage rows have the flag set to 0.

### 3. Don't sum non-additive metrics

These are point-in-time or ratio columns — **do not sum across months**:

- `reported_mrr`, `subscription_mrr`, all per-charge columns (`SAASCharge`, `phone_package_charge`, etc.)
- `ndr`, `grr`
- Anything that's a "current state" flag (`has_phone_plan`, `package_name_bucket`, etc.)

For these, take the **latest month** (or a specific month). Summing them is always wrong and produces inflated answers.

Counts and volumes (`number_of_jobs`, `total_calls_paid`, `fintech_total_volume`) are additive and **can** be summed across months.

### 4. Default time window: most recent complete month

The current calendar month is always partial in the data. Unless the user specifies otherwise:

- For "this month" / "current MRR" / "right now" — use the **most recent complete month**: `month = (SELECT DATE_TRUNC(CURRENT_DATE() - INTERVAL 1 MONTH, MONTH) FROM ...)` or equivalent.
- For trends / time series — exclude the partial current month or label it clearly.
- Always tell the user which month you used.

### 5. Counting accounts vs counting rows

Because `general_customer_360` is account × month, a naive `COUNT(*)` counts account-months, not accounts. **Always use `COUNT(DISTINCT account_id)`** when the user asks "how many customers / accounts".

On `gtm_attribution_model_unified`, each contact appears multiple times (once per stage event per cycle, up to 5 cycles). For people-counts use `COUNT(DISTINCT contact_id)`. For funnel-stage counts, filter `object_type = '<stage>'` and count rows. See the unified table reference for details.

On `gtm_leads_journey`, a contact has many rows (one per engagement + one per milestone). Always aggregate per contact before counting people.

### 6. State the grain and filters in plain English before any number

Every answer to a non-technical user should start with one short sentence describing what's being counted and how it's filtered. Examples:

> *"Looking at paying accounts in March 2026 (most recent complete month):"*
> *"Across all closed-won deals in Q1 2026, by attributed AE:"*
> *"Counting unique accounts that churned at any point in the last 6 months:"*

This is the single biggest thing that makes outputs trustworthy for non-technical readers. Never skip it.

### 7. Round and format numbers for humans

- MRR / ARR / revenue → round to nearest dollar, format with `$` and commas (**always USD** — the data is in a single currency, no conversion needed)
- Percentages → one decimal place, with `%`
- Account counts → integer with commas
- When showing trends, show absolute change AND % change

### 8. Don't show SQL by default

The audience is non-technical. **Do not include the SQL query in the answer unless the user explicitly asks** ("show me the SQL", "how did you compute that", "what query did you run"). The plain-English framing + the numbers is the deliverable.

If the user does ask, follow the SQL formatting preferences in the bottom section.

### 9. Sanity-check before reporting

Before presenting numbers to the user, ask "does this look right?":

- **Zero rows or `null` results** — almost always a filter mistake, not actual zero data. Don't report "we have no customers" — flag the result, walk through the filter logic with the user, and ask whether the filter is right before re-running.
- **Suspiciously round numbers** (exactly 0, exactly 100%) — same. Surface to the user.
- **Counts that contradict known scale** — Workiz has thousands of accounts, not millions; if a count is wildly off from that, double-check.

When flagging, be specific: "I got 0 customers matching that filter — the filter was X. Want me to widen it to Y?"

### 10. Calendar quarters

When the user says "this quarter" / "Q1" / "last quarter", use **calendar quarters**:
- Q1 = Jan 1 – Mar 31
- Q2 = Apr 1 – Jun 30
- Q3 = Jul 1 – Sep 30
- Q4 = Oct 1 – Dec 31

No fiscal-year offset.

### 11. Franchise accounts count individually

Franchise children are **separate customers**, not rollups to a parent. `COUNT(DISTINCT account_id)` is the right count. Don't aggregate up to `parent_id` unless the user explicitly asks for "by franchise group" or "rolled up to parent".

The c360 table has no test-account or internal-account filter — all rows are real customers. No exclusion filter needed.

### 12. "New customer" — two canonical definitions

The phrase "new customer" is ambiguous. Pick by what the user is asking about:

- **"Started paying" / "new subscription" / "new cohorts"** → use `first_payment_date` in the period. This is the standard "new customer" / "new ARR cohort" definition.
- **"Started a trial" / "signed up"** → use `truely_created` in the period. Earlier in the funnel, includes accounts that may never pay.

If it's ambiguous, ask one short clarifying question. Default to `first_payment_date` if the user is talking about revenue/cohorts/ARR, and `truely_created` if they're talking about acquisition/signups.

### 13. Result size & cost control — `LIMIT 1000`

The journey table is large; the c360 table is wide. Before running any query that could return more than ~1000 rows:

- For aggregate queries (counts, sums, group-bys with a small number of groups) — no LIMIT needed.
- For row-level queries that return per-account / per-contact / per-engagement rows — **add `LIMIT 1000`**. Then in the answer, tell the user "this is the first 1000 rows; let me know if you want more or want to narrow the filter."
- If the user's question genuinely needs all rows (e.g. exporting a full customer list), **ask first**: "this would return roughly N rows — proceed, or narrow it down?"

Default to caution. Better to ask than to scan a multi-GB table.

## Workflow

1. Read the user's question and identify which table(s) it needs.
2. If similar to a recipe in `references/question_recipes.md`, follow that recipe.
3. Otherwise, read the relevant reference file(s) for the table(s).
4. Write the BigQuery SQL, applying the hard rules above.
5. Run the query via the BigQuery MCP.
6. Present the answer in plain English first, with the grain and filter context, then the numbers, then any caveats.

## Workiz SQL formatting preferences

Only relevant when the user explicitly asks to see the SQL (per hard rule #8). When showing it:

- Lowercase keywords (`select`, `from`, `where`, `group by`)
- Vertical alignment of column aliases
- Named columns in `GROUP BY` (not positional `GROUP BY 1, 2`)
- Brief inline comments on non-obvious output columns
- Use fully-qualified table names: `` `genial-runway-125805.analytics.<table_name>` ``

## Asking clarifying questions

Ask **one** focused question rather than guessing, but only when the ambiguity actually changes the answer. Don't over-ask. Common ambiguities worth a clarifier:

- "How many customers?" — paying right now, all-time, or in a specific month?
- "New customers" — started paying (`first_payment_date`) or started a trial (`truely_created`)? See hard rule #12.
- "Top AE" — by deals won, by New ARR, or by win rate?
- A query that would return more than ~1000 rows — see hard rule #13.