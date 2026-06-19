# Workiz MQL Process — Complete Reference

**Purpose:** This document fully describes the Marketing Qualified Lead (MQL) process at Workiz. It is intended both as a reference for human stakeholders who need to understand or modify the process, and as a knowledge base for an AI agent diagnosing why a specific lead did or did not become an MQL.

**Source:** Built from 6 HubSpot workflows and 2 n8n workflows.

**Last updated:** April 2026

---

## Table of Contents

1. [How to Use This Document (AI Agent Guide)](#1-how-to-use-this-document-ai-agent-guide)
2. [Workflow Chain Overview](#2-workflow-chain-overview)
3. [Full Narrative Walkthrough](#3-full-narrative-walkthrough)
4. [Mermaid Flowchart](#4-mermaid-flowchart)
5. [Key Properties Reference Table](#5-key-properties-reference-table)
6. [Common Reasons a Lead is NOT an MQL](#6-common-reasons-a-lead-is-not-an-mql)

---

## 1. How to Use This Document (AI Agent Guide)

When asked "why is this lead not an MQL?", follow this decision tree in order. For each check, look at the lead's current `mql_process_stage` and the relevant properties listed.

### Step 1 — Check `mql_process_stage`

The stage value tells you exactly where the pipeline stopped. Match it to one of the halt states below:

| Stage value | Root cause |
|---|---|
| Halted - Identified Franchise/Partner Lead | `contact_type_new` or `company_type_new` = Partnership or Franchise |
| Halted - Identified Junk Lead | Matched a hardcoded junk pattern (domain, name, test flag) |
| Halted - Active Sales Cycle | Duplicate check found an open deal already being worked |
| Halted - Converted Account | Contact is already a paying customer |
| Completed - IPQS Junk | Both email and phone failed IPQS validation |
| Halted - Non-MQL | Failed geo, vertical tier, or ICP/size check in [3] |
| Completed - Outbound Originated | Lead came from outbound — it exits the MQL pipeline entirely |
| Processing - Junk Salvation | IPQS failed but salvage check is running |

### Step 2 — If the stage is `Halted - Non-MQL`, check in order:

1. **phone** — does it start with `1`, `+1`, `972`, or `+972`? If not, it failed the geography check.
2. **hs_timezone / time_zone___text_copy** — does it contain `america`, `jerusalem`, `canada`, `us_slash`, or `pacific_slash_honolulu`? Does it contain `Jamaica`? If timezone is wrong geography, that caused the halt.
3. **vertical_tier** — is it exactly `"Recurring "` (with trailing space)? If yes, that caused the halt.
4. **industry_final** and **company_size_range** — check Non-ICP combos listed in [Section 6](#8-non-icp-industry-and-company-size-combination).
5. **mql_manual_override** — is it `true`? It should have bypassed the above. If the lead halted despite override = true, that is a bug.

### Step 3

If the stage is somewhere in `Processing - ...`, the pipeline is still running or stalled mid-run. Look at the timestamp from `mql_process_timestamp` to determine if it's stuck.

### Step 4

For any halt, check `mql_manual_override`. If set to `true`, it forces the lead through geo, vertical, and ICP checks. If a lead should be an MQL despite failing those checks, set this property to `true`.

---

## 2. Workflow Chain Overview

The MQL process is a chain of six numbered workflows plus one passive monitoring workflow and one entry trigger. They execute in sequence:

```
Form Submit
    ↓
Forms Trigger          → sets new_lead_timestamp
    ↓
[0] Stage Timestamp    → passive; timestamps every stage change (runs throughout)
    ↓
[1] Lead Initialization → triggered by new_lead_timestamp; routes to [2]
    ↓
[2] Validation & Enrichment → junk/dup/IPQS/AI checks; routes to [3]
    ↓
[3] MQL Check          → geo/vertical/ICP checks; sets is_mql and mql_tier; routes to [4]
    ↓
[4] Routing            → assigns rep/team; routes to [5]
    ↓
[5] Open Lead Cadence  → assigns to sequence/cadence → DONE
```

A lead that completes the full chain exits with `mql_process_stage = "Completed - Assigned to Cadence"` and `is_mql = true`.

---

## 3. Full Narrative Walkthrough

### Entry — Forms Trigger

The pipeline begins when a contact submits one of 13 specific HubSpot form IDs. The trigger fires and immediately sets the property `new_lead_timestamp = NOW`. This timestamp is what fires Workflow [1]. Without a form submission against one of those 13 forms, a contact never enters the MQL pipeline automatically.

### Workflow 0 — Stage Timestamp (Passive)

This workflow runs in the background throughout the entire process. It is triggered any time `mql_process_stage` has a known value or changes, and it re-enrolls on every change. Its only action is to set `mql_process_timestamp = NOW`. This creates a full audit trail showing how long a lead spent in each stage — useful for diagnosing bottlenecks.

### Workflow 1 — Lead Initialization

**Trigger:** The custom event `new_lead_timestamp` is set to a known value.

**First actions:** Post an entry record to the audit log API, then set `mql_process_stage = "Lead Initialization"`.

The workflow then evaluates three branches in order:

#### Branch A — Outbound Originated (exits MQL pipeline)

If ALL of the following are true:

- `outbound_originated = true`
- `franchise_key` is NOT `32272550233` (i.e., not the Aerus franchise)
- A specific sentinel value is present in `nm_comment_detail`

Then: wait 5 minutes → set stage `"Completed - Outbound Originated"` → enroll in the separate outbound workflow (flow 1682545710) → send a Slack alert → **END**.

This lead exits the main MQL pipeline entirely. Outbound leads are handled through a different process.

#### Branch B — Demo or Guided Tour

If `lead_type` is `Guided Tour` or `DEMO`:

Wait 5 minutes, then enroll in Workflow [2]. The delay allows any associated data (company record, enrichment) to settle before validation runs.

#### Default — All Other Lead Types

All other `lead_type` values proceed immediately to Workflow [2] with no wait.

### Workflow 2 — Validation and Enrichment

This is the most complex workflow. It runs a series of checks to filter out leads that should never become MQLs, and enriches the remaining leads before passing them to the MQL check. Checks run in the sequence described below.

#### Check 1 — Franchise or Partnership Lead (HALT)

If ANY of the following are true:

- `contact_type_new` is `Partnership` or `Franchise`
- The associated company's `company_type_new` is `Partnership` or `Franchise`

Then: set `mql_process_stage = "Halted - Identified Franchise/Partner Lead"` → **END**.

These organizations have dedicated partnership workflows and should not enter the standard sales pipeline.

**If not a franchise/partner:**
Set `contact_type_new = "Sales"` and set stage `"Processing - Junk Lead Identification"`.

#### Check 2 — Hardcoded Junk Patterns (HALT)

If ANY of the following are true:

- `account_name` contains `"workizcandidate"`
- `hs_email_domain = "workiz.com"` (internal Workiz employees)
- `email` contains `"+workiztest"` (test submissions)
- `hs_lead_status = "JUNK"` (already marked junk from a previous process)
- `lastname` contains `"yoda"` (known test name)
- `firstname` contains `"yoda"` (known test name)

Then: set `mql_process_stage = "Halted - Identified Junk Lead"` and `hs_lead_status = "JUNK"` → **END**.

**If not hardcoded junk:**
Set stage `"Processing - Active Sales & Converted Account & Dup Check"`.

#### Duplicate / Active Account Validation (n8n call)

A POST request is sent to `https://n8n6.workiz.run/webhook/dup-validation`. The n8n workflow searches HubSpot for other contacts sharing the same phone number or email address, in order to detect three conditions:

- **Flag 1** (passed dup check): The contact appears to be unique — no matching active deals or existing customers found.
- **Flag 2** (active_sales_cycle): This contact (or a duplicate) already has an open deal being actively worked by a sales rep.
- **Flag 3** (is_converted_account): This contact is already a paying Workiz customer.

##### If Flag 1 = true (new, unique lead):

Two sub-paths:

- If `single_channel_cadence_flag` IS KNOWN on the contact → skip IPQS validation and jump directly to the Industry Completion check.
- Otherwise → continue to IPQS Validation below.

##### If Flag 2 = true (active sales cycle):

- If `partner_sales_rep_email` or `partner_sales_rep_name` IS KNOWN (this is a partner-referred lead):
  - Fire a Make.com webhook to notify the partner rep about the re-submission.
  - Continue to IPQS Validation (partner leads are not halted here).
- If not a partner lead:
  - Check whether `lead_verification_ai_recommendation` IS KNOWN (meaning the Gemini AI already ran previously for this contact):
    - If already known → skip to the halt action.
    - If not known → run Gemini AI verification (see AI section in Workflow [3]) → save AI scores → proceed to halt.
  - Set `mql_process_stage = "Halted - Active Sales Cycle"`.
  - If `lead_type = Webinar` → create a task on the owner's record: "Webinar Signup".
  - If `lead_type = Conference` → create a task on the owner's record: "Conference Form Submission".
  - **END**.

##### If Flag 3 = true (converted/existing customer):

- Set `mql_process_stage = "Halted - Converted Account"`.
- If `hs_lead_status = "CONVERETED"` (already marked) → add contact to suppression list 87537.
- Otherwise → set `hs_lead_status = "Existing customer"` → add to suppression list 87537.
- **END**.

##### If none of the three flags were actionable (unexpected response):

Send a Slack error alert → **END**. This is an edge case / error state that should be investigated.

#### IPQS Validation

Reachable from: the "passed dup check" path, and from the "active sales cycle partner" path.

Set stage `"Processing - IPQS Validation"`, then POST to `https://n8n6.workiz.run/webhook/ipqs-validation`.

##### If the n8n call returns HTTP 200:

Enroll in the IPQS processing sub-flow, which evaluates the result:

**If IPQS result = FAILED** (both email AND phone are invalid):

- Check if this is a partner lead (`partner_sales_rep_email` or `partner_sales_rep_name` IS KNOWN):
  - If yes → jump directly to Industry Completion (partner leads are never marked junk from IPQS).
- Wait 4 minutes, then check for a "salvageable" contact:
  - If `email_validation_result = "true"` OR `phone_validation_result = "true"` → set stage `"Processing - Junk Salvation"` → enroll in Junk Salvation flow (1724518169) — this flow attempts to recover partially-valid contacts.
  - If truly junk (neither email nor phone is valid):
    - Set stage `"Completed - IPQS Junk"`.
    - If `lead_type = Outreach` → set `nuture_reason = "Bizops"`, `nurture_reason_main = "System"`, `hs_lead_status = "NURTURE"`, append `junk_reason = "Email/Phone Validation (IPQS)"` → create a pinned note → **END**. (Outreach leads get NURTURE status rather than JUNK, preserving them for re-attempts.)
    - All other lead types → set `nuture_reason = "Bizops"`, `hs_lead_status = "JUNK"`, append `junk_reason = "Email/Phone Validation (IPQS)"` → create a pinned note → **END**.

**If IPQS result = PASSED:** Continue to Industry Completion.

##### If the n8n call returns an HTTP error (non-200):

Set stage `"Processing - IPQS Error - Skipping"` → send a Slack alert → continue to Industry Completion. IPQS failure is not fatal — the lead keeps moving forward.

#### Industry Completion Check

Before proceeding to the MQL check, the pipeline ensures the industry field is usable.

- If `industry` IS UNKNOWN, OR `industry` is one of [`Window Cleaning`, `Construction`, `Cleaning Services`, `Other`, `Handyman`] (values considered insufficiently specific):
  - Set stage `"Processing - Industry Completion"` → enroll in the AI Industry Enrichment flow (1706713770).
  - That flow populates `industry_final` with a more accurate classification, then re-enters Workflow [3].
- Otherwise (industry is known and specific): proceed directly to Workflow [3] MQL Check.

### Workflow 3 — MQL Check

This workflow makes the final MQL determination. It runs three sequential disqualification checks (geography, vertical tier, ICP), and if the lead passes all three, it sets `is_mql = true`, assigns a tier, and prepares the lead for routing.

**First actions:** POST to audit log → set stage `"Processing - MQL Check"` → copy `time_zone___text_copy = hs_timezone` (creates a text copy of the timezone field for string matching).

#### Geographic Check

Workiz targets the US, Canada, and Israel. A lead passes the geographic check if EITHER of these conditions is met:

- **Condition A (phone-based):** `phone` starts with `1`, `+1`, `972`, or `+972`, AND `hs_timezone` is NOT `America/Jamaica` (Jamaica is excluded despite having a +1 prefix).
- **Condition B (timezone-based):** `lead_type` is one of [`TRIAL`, `Webinar`, `Outreach`, `zendesk_chat`, `DEMO`, `Conference`] AND `time_zone___text_copy` contains any of [`america`, `jerusalem`, `canada`, `us_slash`, `pacific_slash_honolulu`] AND does NOT contain `Jamaica` or `jamaica`.

**If the lead is outside the target geography:**

- Check `mql_manual_override`:
  - If `true` → override: force the lead through as MQL (skip this halt).
  - If not set → set `is_mql = false`, set stage `"Halted - Non-MQL"`, create a pinned note (wrong location: only US/Canada/Israel) → **END**.

#### Vertical Tier Check

If the lead passed the geographic check:

- If `vertical_tier` equals exactly `"Recurring "` (note: there is a trailing space in this value — this is the exact stored string):
  - Check `mql_manual_override`:
    - If `true` → override: force through.
    - If not set → set `is_mql = false`, set stage `"Halted - Non-MQL"`, create a pinned note (recurring vertical, not Workiz's target market) → **END**.
- If `vertical_tier` is anything other than `"Recurring "` → continue to ICP check.

#### ICP (Ideal Customer Profile) Check

Workiz does not consider very small companies in weak verticals to be in its ideal customer profile. A lead is **Non-ICP** if ANY of the following combinations are true:

- `industry_final` is `Handyman` or `Junk Removal` AND `company_size_range = 1` (solo operator)
- `industry_final = Handyman` AND `company_size_range = 2` (1–2 person company)
- `industry_final` is `Other` or `other` AND `company_size_range` is `6_10`, `1`, `2`, or `3_5`

**If Non-ICP:**

- Check `mql_manual_override`:
  - If `true` → override: force through.
  - If not set → set `is_mql = false`, set stage `"Halted - Non-MQL"`, create a pinned note (not MQL: industry/team size too small) → **END**.

**If the lead passes all three checks:** Set `is_mql = true`.

#### MQL Confirmed — Property Setup

Now that the lead is confirmed as an MQL, the following properties are set:

- Clear `mql_manual_override`
- Set `hs_lead_status = "New"`
- Clear `nuture_reason` and `nurture_reason_main`
- Set `open_date = NOW` and `open_date_time = NOW`

#### AI Verification (Gemini 2.5 Flash)

> **Note:** the AI verification does NOT block MQL classification — `is_mql` is already true at this point. The AI results are stored for use by routing and cadence logic.

- If `lead_verification_ai_recommendation` IS ALREADY KNOWN (AI ran earlier during an active-sales-cycle check in [2]) → skip the AI call, go to "set marketable."
- If not yet known:
  - Call the Twilio Identity Match webhook at n8n6 → save result to `identity_match_summary_score`.
  - Run Gemini 2.5 Flash with the full lead profile: name, email, phone, website, account_name, state, country, industry, first_session_time, website_url_source, and scraped website data.
  - AI returns: `confidence_score` (1–100), `recommendation` (ACCEPT or REJECT), `reasoning` text, `red flags`, and `positive signals`.
  - Save to: `lead_verification_ai_confidence`, `lead_verification_ai_recommendation`, `lead_verification_ai_reason`, `lead_verification_ai_red_flags`, `lead_verification_ai_positive_signals`.

**After AI (or skip):**

- Set contact as marketable (GDPR/subscription status).
- POST to Make.com webhook to trigger creation of the Lead CRM object.

#### Create Lead CRM Object

A HubSpot `hs_lead` record is created:

- If `lead_type = Outreach` → `hs_lead_type = "RE_ATTEMPTING"`
- All other lead types → `hs_lead_type = "NEW_BUSINESS"`

The following properties are copied from the contact onto the lead object: `lead_type`, `industry_final`, `mql_tier`, `sdr_campaign_v2`, `company_size_range`, `vertical_tier`, `lead_channel`, `partner_key`, `source_picklist`, `nurture_pool_type`.

#### Conference and Webinar Tier Assignment

If `lead_type` is `Conference` or `Webinar`, the tier is assigned here based on the event context:

- **Tier A** — `partner_lead_type = "Conference Live"` AND `lead_type = Conference` AND `event_follow_up_request = tier-a` (demos/AE-level attendees)
- **Tier B** — `partner_lead_type = "Conference Live"` AND `lead_type = Conference` AND `event_follow_up_request` is `tier-b` or `tier-c`
- **Tier C** (default) — `lead_type = Webinar`, OR `partner_lead_type = "Conference Ad-hoc"`, OR Conference Live with `tier-c`

Non-conference/webinar leads proceed to the standard MQL Tier Assignment below.

#### MQL Tier Assignment (standard leads)

For all non-conference/webinar leads, tiers are evaluated in order — the first match wins:

**Tier A** (highest priority):

- Has a valid `partner_key` (known AND not equal to `---N/A---`) AND `lead_type` is NOT `Outreach` or `zendesk_chat`
- OR `lead_source_type_last = "High Intent"` AND `industry_final != "Other"` AND `company_size_range` is one of [`6_10`, `2`, `3_5`, `11+`] AND `lead_type` is NOT `Outreach` or `zendesk_chat`

**Tier B:**

- `company_size_range` is `6_10`, `2`, `3_5`, or `11+` AND `industry_final` is one of: `Plumbing`, `HVAC`, `Electrical`, `Junk Removal`, `Appliance Repair`, `Locksmith`, `Garage Doors`, `Air Duct Cleaning`, `Carpet Cleaning`, `Pressure Washing`, `Roofing` AND `lead_type` is NOT `Outreach` or `zendesk_chat`
- OR `vertical_tier` is NOT `"Recurring"` AND `lead_type = DEMO`

**Tier C** — everything else (default)

The result is stored in `mql_tier`.

#### MQL Lifecycle Event

A lifecycle event of type MQL is created as a CRM object, unless `lead_type = Outreach`.

#### Meeting Already Scheduled Check (DEMO leads from RevHero)

For DEMO leads that were already booked via the RevHero scheduling tool:

- If ALL of: `hs_lead_status = MEETING_SCHEDULED` AND `lead_type = DEMO` AND `rh_router_name = "Website Inbound Router"` AND `rh_meeting_status = upcoming` AND `rh_meeting_created_at` is within the last 24 hours:
  - Set stage `"Completed - Meeting Scheduled, No Routing Required"` → copy owner to the associated deal → log to Google Sheet → skip Workflow [4] Routing entirely.
- Otherwise:
  - Set `hs_lead_status = "OPEN"` → set `open_date = NOW` → enroll in Workflow [4] Routing.

#### Pinned MQL Note

After a short wait (up to 5 minutes) for the engagement score event to fire, a pinned note is written on the contact record summarizing: `lead_type`, `mql_tier`, HubSpot predictive score, `industry`/`industry_final`/`vertical_tier`, `company_size_range`, timezone, and `attributed_ae`.

### Workflow 4 — Routing

**First actions:** POST to audit log → set stage `"Processing - Team Routing"`.

This workflow assigns the lead to the appropriate sales rep or SDR team.

#### Pre-Routing Branch: Lead Method Preference

Before main routing, three special cases are checked:

**Hot Transfer** — if `preferred_demo_contact_method = "I want a demo now"` AND `lead_type != Outreach` AND `ebook_flag != true`:

- Clear `hubspot_owner_id` → post to Slack asking who can take the lead in 10 minutes.
- Wait up to 10 minutes watching for `hubspot_owner_id` to be set (a rep claims it).
- If claimed → set stage `"Completed - Hot Transfer"` → copy owner to company → create a high-priority CALL task → **END**.
- If not claimed within 10 minutes → fall through to standard routing.

**Jessica Standalone** — if `interest = genius_answering`:

- Assign to fixed owner (ID: `634211624`) → wait 5 minutes → enroll in Workflow [5] → **END**.

**Default** (most leads):

- Set `specialized_cadence_name = "MQL {mql_tier}"` → continue to main routing.

#### Main Routing (priority order — first match wins)

1. **E-book Lead** (`ebook_flag = true`): round-robin among 7 AE users → copy owner to company → set stage `"Completed - Team Routing"` → set `sales_owner_assignment_date` → enroll in [5].
2. **Closed Lost Re-engage** (`gtm_initiative = "Closed Lost Re-Engage (Feb 2026)"`): round-robin among 4 AEs → routing complete → enroll in [5].
3. **No Show Re-engage** (`gtm_initiative = "No Show Re-Engage (Feb 2026)"`): round-robin among 4 AEs → routing complete → enroll in [5].
4. **Aerus Franchise** (`franchise_key = 32272550233`): assign to a specific fixed owner → routing complete → enroll in [5].
5. **Partner Sales Rep Form** (`partner_key` IS KNOWN AND `partner_lead_type = "Partner Sales Rep Form"`): send to SDR routing flow (1666082410).
6. **Conference or Webinar** (`event_key` IS KNOWN AND `lead_type = Conference` OR `lead_type = Webinar`): send to SDR routing flow (1666082410).
7. **Trial Leads** (`lead_type = TRIAL`): send to SDR routing flow (1666082410).
8. **Consultation** (`gtm_initiative = "Consultation Demo (March 2026)"` OR `bulk = "Consultation"`): send to SDR routing flow (1666082410).
9. **Re-Attempting / Outreach** (`lead_type = Outreach`):
   - If `nurture_pool_type` is `AE Outbound` or `AE Ramp` → assign owner from `nurture_pool_assigned_to` → copy owner to company and deal → clear pool properties → enroll in [5].
   - Otherwise → SDR routing flow (1666082410).
10. **Default** (DEMO and most inbound): SDR routing flow (1666082410) → append `gtm_initiative = "Demo Leads to SDRs (Jan 2026)"` → add to HubSpot list 91977.

### Workflow 5 — Open Lead Cadence

This is the final workflow. It assigns the lead to the appropriate HubSpot sequence or cadence based on lead characteristics. Every path through this workflow ends with `mql_process_stage = "Completed - Assigned to Cadence"`.

Cadence assignment logic (checked in order):

1. **E-book** → e-book-specific cadence
2. **Consultation** → consultation cadence
3. **Single Channel Cadence** (if `single_channel_cadence_flag` is set) → email-only or call-only cadence
4. **Jessica Standalone** → dedicated cadence for Genius Answering interest
5. **Re-Attempting / Outreach leads:**
   - `nurture_pool_type = AE Ramp` → assigned AE ramp cadence
   - `nurture_pool_type = Nurture Engaged` → specific nurture-engaged cadence
   - All other Outreach → standard re-attempting cadence
6. **Conference** → conference-specific cadence; `specialized_cadence_name` is set to `"Conference Lead - {conference_name}"`
7. **Webinar** → webinar cadence
8. **Partner Sales Rep known** → partner cadence
9. **Friend Referral** (`friend_referrer_account_id` or `friend_referrer_user_id` known) → referral cadence
10. **Trial** → trial cadence
11. **DEMO** → demo cadence
12. **ZenDesk Chat** → zendesk cadence
13. **Default** → standard demo/re-open cadence

All paths set: `mql_process_stage = "Completed - Assigned to Cadence"`.

---

## 4. Mermaid Flowchart

```mermaid
flowchart TD
    A[Form Submitted<br>one of 13 HubSpot forms] --> B[Set new_lead_timestamp = NOW]
    B --> C[Workflow 1<br>Lead Initialization]

    C --> D{outbound_originated = true?}
    D -->|Yes| E[Completed - Outbound Originated<br>Exits to outbound pipeline]
    D -->|No| F{lead_type = Guided Tour or DEMO?}
    F -->|Yes| G[Wait 5 min]
    F -->|No| H[Workflow 2<br>Validation & Enrichment]
    G --> H

    H --> I{Franchise or Partner lead?}
    I -->|Yes| J[Halted - Identified Franchise/Partner Lead]
    I -->|No| K[Set contact_type_new = Sales]
    K --> L{Hardcoded junk pattern matched?}
    L -->|Yes| M[Halted - Identified Junk Lead]
    L -->|No| N[n8n: Dup Validation call]

    N --> O{Which flag returned?}
    O -->|Flag 1: Passed dup check| P{single_channel_cadence_flag known?}
    P -->|Yes| Q[Skip to Industry Completion]
    P -->|No| R[IPQS Validation]

    O -->|Flag 2: Active sales cycle| S{Partner lead?}
    S -->|Yes| T[Notify partner rep via Make.com]
    T --> R
    S -->|No| U[Halted - Active Sales Cycle]

    O -->|Flag 3: Converted account| V[Halted - Converted Account]
    O -->|Error non-200| W[Slack error alert]

    R --> X{IPQS result?}
    X -->|Passed| Y[Continue to Industry Completion]
    X -->|Failed: both email + phone bad| Z{Partner lead?}
    Z -->|Yes| Y
    Z -->|No| AA{Any valid email or phone?}
    AA -->|Yes| AB[Processing - Junk Salvation flow]
    AA -->|No| AC{lead_type = Outreach?}
    AC -->|Yes| AD[Completed - IPQS Junk<br>Status = NURTURE]
    AC -->|No| AE[Completed - IPQS Junk<br>Status = JUNK]

    Y --> AF{industry unknown or generic value?}
    AF -->|Yes| AG[AI Industry Enrichment<br>flow 1706713770<br>sets industry_final]
    AF -->|No| AH[Workflow 3<br>MQL Check]
    AG --> AH

    AH --> AI{Geo check:<br>phone starts 1/+1/972/+972<br>or valid timezone?}
    AI -->|Fails geo| AJ{mql_manual_override = true?}
    AJ -->|Yes| AK[Force MQL]
    AJ -->|No| AL[Halted - Non-MQL<br>note: wrong geography]

    AI -->|Passes| AM{vertical_tier = "Recurring " with trailing space?}
    AM -->|Yes| AN{mql_manual_override = true?}
    AN -->|Yes| AK
    AN -->|No| AO[Halted - Non-MQL<br>note: recurring vertical]
    AM -->|No| AP{Non-ICP combo?<br>Handyman/Junk Removal size 1,<br>Handyman size 2,<br>Other industry size 1/2/3_5/6_10}
    AP -->|Non-ICP| AQ{mql_manual_override = true?}
    AQ -->|Yes| AK
    AQ -->|No| AR[Halted - Non-MQL<br>note: industry/size too small]
    AP -->|ICP| AK

    AK --> AS[is_mql = true<br>hs_lead_status = New<br>open_date = NOW]
    AS --> AT[Gemini 2.5 Flash AI verification<br>stored for info only<br>does not block MQL]
    AT --> AU[Create Lead CRM object<br>hs_lead record]

    AU --> AV{lead_type = Conference or Webinar?}
    AV -->|Yes| AW[Assign tier A/B/C<br>based on event context<br>and follow-up request]
    AV -->|No| AX[Evaluate tier:<br>partner_key, lead_source_type_last<br>industry_final, company_size_range]
    AW --> AY[Set mql_tier = A, B, or C]
    AX --> AY

    AY --> AZ{DEMO + RevHero meeting<br>already scheduled?}
    AZ -->|Yes| BA[Completed - Meeting Scheduled<br>No Routing Required]
    AZ -->|No| BB[Workflow 4<br>Routing]

    BB --> BC{preferred_demo_contact_method = now?}
    BC -->|Yes| BD{Rep claims lead within 10 min?}
    BD -->|Yes| BE[Completed - Hot Transfer]
    BD -->|No| BF[Standard routing]
    BC -->|No| BF

    BF --> BG{Routing rule<br>first match}
    BG -->|ebook_flag = true| BH[Round-robin 7 AEs]
    BG -->|GTM initiative matches| BI[Round-robin 4 AEs]
    BG -->|Aerus franchise| BJ[Fixed owner]
    BG -->|Partner/Conference/Webinar/Trial/Consultation/Default| BK[SDR Routing flow 1666082410]
    BG -->|Outreach + AE pool| BL[Assign from nurture_pool_assigned_to]

    BH --> BM[Workflow 5<br>Open Lead Cadence]
    BI --> BM
    BJ --> BM
    BK --> BM
    BL --> BM

    BM --> BN[Match lead type or flag to cadence]
    BN --> BO[Assign to appropriate HubSpot sequence/cadence]
    BO --> BP[Completed - Assigned to Cadence<br>is_mql = true]
```

---

## 5. Key Properties Reference Table

| Property | Description | Where it matters |
|---|---|---|
| `new_lead_timestamp` | Set when a form is submitted; this event fires the entire pipeline | Entry / [1] trigger |
| `mql_process_stage` | Text label of the current pipeline stage; the primary audit/debug field | All stages |
| `mql_process_timestamp` | Timestamp of the most recent stage change; set by [0] passively | [0] audit trail |
| `is_mql` | Boolean — true if the lead passed all MQL checks | [3] output |
| `mql_tier` | Tier assigned to the MQL: A, B, or C | [3] output; [4] routing; [5] cadence |
| `mql_manual_override` | Set to true to force a lead through geo, vertical, and ICP blocks | [3] override checks |
| `outbound_originated` | true if the lead came from an outbound action | [1] outbound branch |
| `lead_type` | TRIAL, DEMO, Webinar, Conference, Outreach, zendesk_chat, Guided Tour | Multiple stages |
| `contact_type_new` | Partnership, Franchise, or Sales | [2] franchise check |
| `company_type_new` | Company-level type (Partnership, Franchise) | [2] franchise check |
| `franchise_key` | Franchise identifier; value 32272550233 = Aerus | [1], [2], [4] routing |
| `partner_key` | Partner identifier; ---N/A--- means not set | [3] Tier A; [4] routing |
| `partner_sales_rep_email` | Partner rep email — if set, lead is partner-referred | [2] dup path; [4] routing |
| `partner_sales_rep_name` | Partner rep name — if set, lead is partner-referred | [2] dup path |
| `partner_lead_type` | Conference Live, Conference Ad-hoc, Partner Sales Rep Form | [3] conference tier; [4] routing |
| `event_key` | Conference/event identifier | [4] routing |
| `event_follow_up_request` | tier-a, tier-b, or tier-c | [3] conference tier assignment |
| `conference_name` | Name of the conference | [2] tasks; [5] cadence name |
| `hs_lead_status` | JUNK, NURTURE, OPEN, MEETING_SCHEDULED, CONVERETED, Existing customer, New | Multiple |
| `junk_reason` | Appended text explaining why lead was junked | [2] IPQS junk path |
| `email_validation_result` | "true" or "false" (from IPQS) | [2] IPQS salvage check |
| `phone_validation_result` | "true" or "false" (from IPQS) | [2] IPQS salvage check |
| `email_deliverability` | IPQS email deliverability score | [2] IPQS |
| `is_phone_active` | IPQS phone active check result | [2] IPQS |
| `single_channel_cadence_flag` | If known, skips IPQS and goes straight to industry completion | [2] dup path |
| `phone` | Contact phone number; must start with 1, +1, 972, or +972 to pass geo | [3] geography check |
| `hs_timezone` | Contact timezone (structured value) | [3] geography check |
| `time_zone___text_copy` | Text copy of hs_timezone; used for string-contains matching | [3] geography check |
| `ip_state` | IP geolocation state | [3] geography (informational) |
| `industry` | Raw industry value from the form | [2] industry completion trigger |
| `industry_final` | AI-enriched, normalized industry value | [3] ICP check; [3] Tier B |
| `vertical_tier` | Must be exactly "Recurring " (with trailing space) to trigger halt | [3] vertical check |
| `company_size_range` | 1, 2, 3_5, 6_10, 11+ | [3] ICP check; [3] Tier B |
| `in_icp` | ICP flag written during MQL lifecycle event | [3] MQL event |
| `lead_source_type_last` | "High Intent" pushes leads to Tier A | [3] Tier A |
| `preferred_demo_contact_method` | "I want a demo now" triggers Hot Transfer path | [4] pre-routing |
| `ebook_flag` | true if the lead came via an e-book download | [4] routing rule 1 |
| `gtm_initiative` | Go-to-market campaign tag | [4] routing rules 2, 3, 8 |
| `bulk` | "Consultation" triggers consultation routing | [4] routing rule 8 |
| `interest` | "genius_answering" routes to Jessica standalone path | [4] pre-routing |
| `nurture_pool_type` | AE Outbound, AE Ramp, Nurture Engaged | [4] Outreach routing; [5] cadence |
| `nurture_pool_assigned_to` | Pre-assigned AE owner for Outreach leads from AE pool | [4] Outreach routing |
| `attributed_ae` | AE previously associated with this contact | [3] pinned note |
| `hubspot_owner_id` | Contact owner (AE or SDR) | [4] routing assignment |
| `sales_owner_assignment_date` | Timestamp when owner was assigned | [4] output |
| `open_date` | Date the lead was opened as MQL | [3] output |
| `open_date_time` | Datetime the lead was opened as MQL | [3] output |
| `nuture_reason` | Nurture reason (note: intentional typo in property name) | [2] junk/nurture |
| `nurture_reason_main` | Main category of nurture reason | [2] junk/nurture |
| `specialized_cadence_name` | Cadence label set during routing | [4], [5] |
| `lead_verification_ai_confidence` | Gemini AI confidence score (1–100) | [2]/[3] AI verification |
| `lead_verification_ai_recommendation` | ACCEPT or REJECT (from Gemini) | [2]/[3] AI verification |
| `lead_verification_ai_reason` | Gemini AI reasoning text | [2]/[3] AI verification |
| `lead_verification_ai_red_flags` | Red flags identified by Gemini | [2]/[3] AI verification |
| `lead_verification_ai_positive_signals` | Positive signals identified by Gemini | [2]/[3] AI verification |
| `identity_match_summary_score` | Twilio identity match score | [3] AI input |
| `gemini_validation` | Raw response from Gemini | [3] AI |
| `website_url_source` | How website was sourced: contact / email / search / ai | [3] AI input |
| `rh_router_name` | RevHero router name | [3] meeting check |
| `rh_meeting_status` | RevHero meeting status (upcoming) | [3] meeting check |
| `rh_meeting_created_at` | When the RevHero meeting was created | [3] meeting check |
| `nm_comment_detail` | Sentinel value used to identify outbound-originated leads | [1] outbound branch |
| `sdr_campaign_v2` | SDR campaign name | Lead CRM object |
| `outbound_retargeting_trigger` | Outbound retargeting flag | Lead CRM object |
| `lead_channel` | Lead channel classification | Lead CRM object |
| `source_picklist` | Source | Lead CRM object |
| `is_master` | Master contact flag | MQL lifecycle event |
| `friend_referrer_account_id` | Friend referral account ID | MQL lifecycle event; [5] cadence |
| `friend_referrer_user_id` | Friend referral user ID | MQL lifecycle event; [5] cadence |
| `years_in_business` | Company age | MQL lifecycle event |

---

## 6. Common Reasons a Lead is NOT an MQL

Use this section to diagnose a specific lead. Each entry includes the `mql_process_stage` value that will be set, the properties to inspect, and how to fix or override the issue.

### 1. Franchise or Partnership Lead

**Stage set:** `Halted - Identified Franchise/Partner Lead`

**Cause:** The contact or their associated company is classified as a partner or franchise, not a regular sales prospect.

**Properties to check:**

- `contact_type_new` — is it "Partnership" or "Franchise"?
- `company_type_new` on the associated company — is it "Partnership" or "Franchise"?

**Fix:** If the classification is wrong, update `contact_type_new` to "Sales" and correct `company_type_new` on the company record, then re-submit.

### 2. Hardcoded Junk Lead

**Stage set:** `Halted - Identified Junk Lead`

**Cause:** The contact matched one of the hardcoded test/internal/junk patterns checked in Workflow [2].

**Properties to check:**

- `account_name` — contains "workizcandidate"?
- `hs_email_domain` — equals "workiz.com"?
- `email` — contains "+workiztest"?
- `hs_lead_status` — already "JUNK" before entering the pipeline?
- `lastname` or `firstname` — contains "yoda"?

**Fix:** These are intentional filters. If a lead was caught incorrectly (e.g., a legitimate contact with an unusual name), correct the offending property and re-enroll.

### 3. Active Sales Cycle

**Stage set:** `Halted - Active Sales Cycle`

**Cause:** The n8n duplicate validation found that this contact (or a contact with the same phone/email) already has an open deal being worked by a sales rep. The system prevents creating a duplicate pipeline entry.

**Properties to check:**

- Look for existing open deals associated with this contact or associated contacts.
- `mql_process_stage` — if set to this halt, there is an active deal somewhere.

**Fix:** If the existing deal is stale or the lead is genuinely new, close or archive the old deal, then re-enroll the contact.

**Special case:** If `lead_type` is `Webinar` or `Conference`, a task is created on the owner's record even when halted — the owner should be aware of the re-engagement.

### 4. Converted Account (Existing Customer)

**Stage set:** `Halted - Converted Account`

**Cause:** The contact is already a paying Workiz customer. They are added to suppression list 87537.

**Properties to check:**

- `hs_lead_status` — is it "CONVERETED" (note: this is a typo in the system, one 'T') or "Existing customer"?
- Is the contact on suppression list 87537?

**Fix:** If the contact is legitimately re-engaging (e.g., churned and wants to return), remove from suppression list 87537 and coordinate with the Customer Success team before re-enrolling.

### 5. IPQS Email and Phone Validation Failed

**Stage set:** `Completed - IPQS Junk` (or `Processing - Junk Salvation` if partially valid)

**Cause:** Both the email address and phone number failed the IPQS quality check — they appear to be invalid, disposable, or inactive.

**Properties to check:**

- `email_validation_result` — is it "false"?
- `phone_validation_result` — is it "false"?
- `junk_reason` — contains "Email/Phone Validation (IPQS)"?
- `hs_lead_status` — set to "JUNK" (or "NURTURE" if `lead_type = Outreach`)?

**Fix:** If the contact provided a legitimate email and phone, check whether IPQS had a data error. You can manually correct `email_validation_result` and `phone_validation_result` to "true" and re-enroll. Partner leads bypass this block entirely — if the contact has a known `partner_sales_rep_email`, they will not be junked by IPQS.

### 6. Outside Target Geography

**Stage set:** `Halted - Non-MQL` (pinned note says: wrong location, only US/Canada/Israel)

**Cause:** The lead's phone number and/or timezone indicate they are outside the US, Canada, or Israel — the regions Workiz sells into.

**Properties to check:**

- `phone` — does it start with `1`, `+1`, `972`, or `+972`? If not, it fails Condition A.
- `hs_timezone` / `time_zone___text_copy` — does the timezone contain `america`, `jerusalem`, `canada`, `us_slash`, or `pacific_slash_honolulu`? Does it contain `Jamaica`? Jamaica uses +1 prefix but is excluded.
- `lead_type` — Condition B only applies to `TRIAL`, `Webinar`, `Outreach`, `zendesk_chat`, `DEMO`, and `Conference` leads.

**Fix:** If the geography data is wrong (e.g., phone was entered without country code, or timezone was auto-detected incorrectly), correct `phone` and `hs_timezone`, then re-enroll. Alternatively, set `mql_manual_override = true` to bypass the geography check entirely for this lead.

### 7. Recurring Vertical

**Stage set:** `Halted - Non-MQL` (pinned note says: recurring vertical, not target market)

**Cause:** `vertical_tier` is set to `"Recurring "` (with a trailing space — this is the exact stored value). Workiz focuses on project/job-based field service businesses, not subscription/recurring-service businesses.

**Properties to check:**

- `vertical_tier` — is it exactly `"Recurring "` (with trailing space)?

**Fix:** If the vertical classification is wrong, update `vertical_tier` to the correct value and re-enroll. Alternatively, set `mql_manual_override = true` to force through.

> **Important:** The trailing space in `"Recurring "` is intentional and significant — the pipeline uses an exact-match check. A value of `"Recurring"` without the trailing space would NOT trigger this halt.

### 8. Non-ICP Industry and Company Size Combination

**Stage set:** `Halted - Non-MQL` (pinned note says: not MQL, industry/team size too small)

**Cause:** The lead's industry and company size combination falls outside Workiz's ideal customer profile. Very small operators in lower-value verticals are not expected to convert.

The disqualifying combinations are:

| industry_final | company_size_range | Result |
|---|---|---|
| Handyman | 1 (solo) | Non-ICP |
| Junk Removal | 1 (solo) | Non-ICP |
| Handyman | 2 (1–2 people) | Non-ICP |
| Other | 1, 2, 3_5, or 6_10 | Non-ICP |
| other (lowercase) | 1, 2, 3_5, or 6_10 | Non-ICP |

**Properties to check:**

- `industry_final` — what value is set?
- `company_size_range` — what value is set?

**Fix:** If either value is incorrect (e.g., the AI enrichment misclassified the industry, or the company size was entered wrong), correct `industry_final` and/or `company_size_range` and re-enroll. Alternatively, set `mql_manual_override = true` to bypass ICP checks for this lead.

### 9. Outbound Originated (Different Pipeline)

**Stage set:** `Completed - Outbound Originated`

**Cause:** The lead was flagged as originating from an outbound action (`outbound_originated = true`). This is not a disqualification — it is a routing decision. These leads are intentionally sent to a separate outbound workflow rather than the standard inbound MQL pipeline.

**Properties to check:**

- `outbound_originated` — is it true?
- `nm_comment_detail` — is the sentinel value present?
- `franchise_key` — if `32272550233` (Aerus), this branch is skipped even if `outbound_originated = true`.

**Fix:** If a lead was incorrectly flagged as outbound, set `outbound_originated = false` and re-enroll.

### 10. The `mql_manual_override` Flag

Not a halt reason — this is the fix for geo, vertical, and ICP halts.

Setting `mql_manual_override = true` on a contact will force it through the geographic check, vertical tier check, and ICP check in Workflow [3]. It does **NOT** bypass the franchise, junk, dup, or IPQS checks in Workflow [2].

After `mql_manual_override` forces a lead through, the property is automatically cleared by the system.
