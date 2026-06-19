# Glossary

Plain-English business terms used in the Workiz analytics tables. When a user asks "what is X?" or when you reference a term in an answer, use these definitions.

## Revenue terms

**MRR (Monthly Recurring Revenue)** — Recurring revenue per month from an account. The default column is `reported_mrr`, which includes pay-per-use. `subscription_mrr` excludes PPU. All MRR is in USD.

**ARR (Annual Recurring Revenue)** — `MRR × 12`. The annualized version of recurring revenue.

**New ARR** — Total ARR from deals won in a period. The Tableau-blessed name for "ARR Won". Formula on the unified attribution table: `SUM(IF object_type = 'Deal Closed' AND is_deal_won = 1 THEN arr_won END)`.

**New customer** — Two canonical definitions, picked by context:
- **`first_payment_date` in period** — started paying / new subscription / new ARR cohort. Default for revenue/cohort questions.
- **`truely_created` in period** — started a trial / signed up. Default for acquisition/funnel questions.

**Calendar quarter** — Workiz uses calendar quarters: Q1 = Jan–Mar, Q2 = Apr–Jun, Q3 = Jul–Sep, Q4 = Oct–Dec. No fiscal-year offset.

**Franchise child / franchise group** — A franchise account in the c360 table is one row with one `account_id`. Franchise children are **individual customers** by default — count each separately. Only roll up to `parent_id` when the user explicitly asks for franchise-group view.

**UTM (source attribution)** — The modeled tables expose a single `utm_*` set (source, medium, campaign, adgroup, term, device, content), not a first-touch/last-touch split. On `gtm_attribution_model_unified` the `utm_*` values come from the lifecycle event that opened the cycle; on `gtm_leads_journey` they're populated on milestone rows when the conversion event had UTM data. There are no `first_utm_*` / `last_utm_*` columns — first-touch source lives upstream in HubSpot only.

**NDR (Net Dollar Retention)** — Of an existing customer base, how much revenue we kept and grew, including upsells, minus contraction and churn. > 100% is healthy.

**GRR (Gross Revenue Retention)** — Of an existing customer base, how much revenue we kept, **excluding** any expansion. Caps at 100%; measures pure leakage from churn and contraction.

**PPU (Pay-Per-Use)** — Usage-based charges (voice, SMS, AI) on top of subscription. Included in `reported_mrr`, excluded from `subscription_mrr`.

**Subscription MRR** — recurring subscription only (no PPU).

## Funnel & sales terms

**Lead** — A contact who came inbound (not outbound, not an existing customer). Flag: `is_lead`.

**MQL (Marketing Qualified Lead)** — A lead that hit the MQL lifecycle event in HubSpot. Flag: `is_mql`.

**SQL (Sales Qualified Lead)** — A deal was created for the contact. Flag: `is_sql`.

**SAT (Meeting Sat)** — A meeting was completed (the prospect actually showed up). Flag: `is_sat`. There's also a `discovery_meeting_sat` flag for the specific discovery meeting.

**Closed Won** — Deal closed successfully. Flag: `is_deal_won`. Revenue: `arr_won`.

**Closed Lost** — Deal lost. See `closed_lost_date`, `main_lost_reason`.

**Pipeline** — Expected ARR from open or recent SQLs. `viable_pipeline_generated` is capped at $40K (post Jul 2024) per deal; `total_pipeline_generated` is uncapped. Self-Serve is excluded from both.

**MBG (Money-Back Guarantee)** — A refund within 3 months of close. A win can become a "loss" via MBG retroactively. Flag: `is_mbg`.

**Speed-to-Lead** — Minutes from cycle start to first sales engagement (call, meeting, or Zendesk ticket). The "good" threshold is **3 hours**. There's also a 15-minute flag. Columns: `speed_to_lead_minutes`, `speed_to_lead_bucket`, `is_speed_to_lead`, `is_speed_to_lead_15_min`, `eligible_for_speed_to_lead_in_control`.

**Connect Rate** — Of assigned leads, how many we actually engaged with (any call, meeting, ticket, email). Flag: `is_connected`.

**Win Rate** — `SUM(is_deal_won) / SUM(is_sql)`. Of deals created, how many closed won.

## Channel & attribution terms

**Lead Channel** — The top-level channel attribution on `gtm_attribution_model_unified` (`lead_channel`). As of May 2026, one of **three** values, decided by a priority waterfall:
1. **Outbound** — outbound-originated contact, or Outbound SDR created the deal
2. **BizDev** — franchise, "New Headquarters" deal, conference/webinar with BizDev attendance, or non-Influencer partnership
3. **Marketing** — default for everything else, including Influencers

**Outreach** — Used to be a top-level `lead_channel` value; **retired in May 2026**. Now a sub-cut, typically within Marketing: `opening_cycle_conversion = 'Outreach CE'` means the cycle was opened via an Outreach conversion event (with a matching MQL within 24h — see `gtm_attribution_first_cycle` for the exact rule). Everything else within the channel is "Inbound".

**Inbound (within a channel)** — Within a `lead_channel` (typically Marketing), the leads that are NOT Outreach — i.e., `opening_cycle_conversion IS DISTINCT FROM 'Outreach CE'`. Includes regular CE conversions, MQL-opened cycles, and deal-creation cycles.

**ICP (Ideal Customer Profile)** — Whether the contact matches our target profile. Flag: `is_icp`.

**Self-Serve** — Account that signed up and started paying without a sales rep. Flag: `self_serve_flag` on c360, `seller = 'Self Serve'` on attribution.

**Partner / Distributor** — `partner_key`, `partnership_type` (Influencer / Integrated / Referral), `distributor` (e.g. Trane, American Standard).

## Account & segmentation terms

**Account** — A Workiz customer organization. Identified by `account_id`. The unit of analysis on `general_customer_360`.

**Contact** — A person in HubSpot. Identified by `contact_id`. The unit of analysis on `gtm_attribution_model_unified`. An account can have multiple contacts.

**Cycle** — One attribution journey for a contact. Up to 5 cycles per contact. Each cycle starts with a CE/MQL/Deal Creation event and ends at the first close/nurture or after 6 months.

**Industry / Vertical / Vertical Bucket** — Industry classification. `vertical_buckets` is the highest-level cut (Service / Complex / Recurring/Non-Categorized).

**Industry Tier** — Core vertical vs non-core vertical (`industry_tier`).

**Account Tier** — Internal tiering of accounts (`account_tier`: SMB / Mid Market / Enterprise; used for prioritization).

**Package Bucket** — Grouped SaaS package (Ultimate / Standard / Pro / Kickstart, etc.). On c360: `package_name_bucket` (current) and `last_package_name_bucket` (prior month).

**Franchise** — A multi-location parent-child account structure. `is_franchise_account`, `is_franchise_child`, `parent_id`.

## Product / feature terms

**Workiz / SaaS** — The core platform. Charge: `SAASCharge`.

**Phone Plan** — Voice/SMS product. `has_phone_plan`, `phone_plan_name`, `phone_package_charge`.

**Genius Answering / Genius AI** — AI-powered answering service (Jessica). `has_answering_package`, `GeniusAnsweringCharge`. Variants: After Hours, Call Center, Receptionist.

**Marketing Genius** — Marketing campaigns product. `has_marketing_genius_package`, `marketing_genius_charge`.

**Price Book Pro** — Pricing/proposal product. `has_price_book_pro`, `price_book_pro_charge`.

**WorkizPay** — Payment processing. `has_workizpay`, plus per-processor breakdowns (Stripe / Adyen / WePay).

**Workiz Card** — Charge card product. `has_workiz_card`, `active_charge_cards`.

**Jessica** — The AI assistant brand name (handles calls and messages). All `jessica_*` columns.

**10DLC** — SMS compliance registration. Status tracked in `dlc_status`.

**Sales Proposals (sp_*)** — Quote/proposal feature. Various `sp_*` columns track adoption.

**Service Plans (svcp_*)** — Recurring service contracts feature. Various `svcp_*` columns.

**Equipment Tracking (equip_*)** — Equipment management feature.

**Payment Scheduler (sched_*)** — Installment payment plans feature.

## Time terms

**Month** — In `general_customer_360`, always the first day of the month (DATE_TRUNC). Snapshot date.

**Cycle End** — When an attribution cycle closed (deal close, nurture, or 6-month timeout). Column: `cycle_end`.

**Conversion Date** — When the lead's cycle started (CE / MQL / deal creation event). On the unified table this is the `date` value for `object_type = 'Lead'` rows.