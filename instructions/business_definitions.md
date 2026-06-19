# Business definitions

Canonical definitions for the most common terms used in the analytics tables. Sourced from Workiz's BizOps Confluence (BZ space) and the Tableau data source. Use these when the user asks "what counts as an MQL?" / "what's an SMB account?" / "which industries are core?" — and use them to interpret column values correctly.

When in doubt, the Confluence pages are the source of truth:
- [Vertical Segmentation & MQL Definition](https://workiz.atlassian.net/wiki/spaces/BZ/pages/2365063923) (last updated 2026-02)
- [MQL Definition](https://workiz.atlassian.net/wiki/spaces/BZ/pages/2126741505) (last updated 2026-01)
- [SQL Definition](https://workiz.atlassian.net/wiki/spaces/BZ/pages/2219606074) (last updated 2026-03)
- [Account Tiers](https://workiz.atlassian.net/wiki/spaces/BZ/pages/2190114829) (last updated 2025-04)
- [Attribution - UTM Params](https://workiz.atlassian.net/wiki/spaces/BZ/pages/3756097542) (last updated 2026-01)

---

## Account Tiers (`account_tier` on c360)

Account tier is determined initially from the Closed Won deal amount (or partner/franchise status), and updated as ARR changes. **Tier never goes backwards** — even if ARR drops below the threshold, the account stays in its highest-ever tier.

| Tier | Condition |
|---|---|
| **SMB** | ARR < $6,000 |
| **Mid Market** | $6,000 ≤ ARR < $15,000 |
| **Enterprise** | ARR ≥ $15,000 **OR** Partner key = American Standard / Trane **OR** known Franchise Key **OR** Package = "Influencers Plan" |

When a user asks about "SMB customers" or "Enterprise accounts", filter on `account_tier` directly — don't try to recompute from MRR (the no-downgrade rule means computed tiers won't match).

---

## Vertical Buckets (`vertical_buckets` on c360 and unified attribution)

Industries are grouped into four buckets that drive ICP / MQL / SQL eligibility. The column value is one of:

### Complex (highest-value verticals)
Garage Doors, HVAC, Plumbing, Electrical Contracting, Roofing, Landscaping, Restoration, Chimney Sweep, Flooring, Gutter, Alarm & Security, Alarm & Smart Home, Installation, Manufacturing Equipment, Energy and Utilities, Insulation, Solar Installation, Commercial Equipment, Oil and Gas, Sliding Doors & Windows.

### Service
Locksmith, Appliance Repair, Air Duct Cleaning, Carpet Cleaning, Handyman, Auto Glass, Junk Removal, Moving (Movers), Tree Care, Automotive, Detailing, Vehicle Repairs & Services, Service Dispatch, Computer Repair, Real Estate Photography, Waste Management, Pressure Washing, Home Remodeling.

### Recurring / Excluded
Towing, Cleaning Services (Maid & Cleaning), IT Services, Lawn Care, Pest Control, Janitorial Service, Pool & Spa Services, Limo & Shuttle, Window Cleaning, Pet Services, Medical Devices, Industrial Equipment, Communications, Aquarium Care, Insurance, Information Technology, Healthcare Services, Snow Removal, Car Wash, Construction, Property Management / Maintenance, Painting, General Contracting, Transportation.

### Non-Categorized
Everything else.

**Rule of thumb:** Complex + Service together are the ICP. Recurring/Excluded means we don't actively pursue them — they can use Workiz but typically don't have a successful journey. When the user asks for "ICP customers" or "core verticals", filter on `vertical_buckets IN ('Complex', 'Service')`.

---

## Core Verticals (a subset of Complex/Service)

A separate, tighter list of the verticals Workiz serves best regardless of tier. Useful when someone asks for "our top verticals" or "core business":

- HVAC
- Plumbing
- Garage Door
- Electrical / Electrical Contracting / Electrician
- Appliance Repair
- Locksmiths

These are also called **Primary Verticals** in the SQL Definition page.

---

## MQL Definition (`is_mql` on unified attribution)

A lead is marked as an MQL in HubSpot if **all** of these are true:

1. Based in **North America** (incl. Hawaii & Alaska), **Canada**, or **Israel** (timezone)
2. **Not** in a Recurring/Excluded vertical (see Vertical Buckets above)
3. **Doesn't belong to a converted account** (i.e. not an existing customer)
4. **Team-size carve-outs** (added June 2025):
   - Handyman: only if more than 2 techs
   - Junk Removal: only if more than 2 techs
   - Other: only if 11+ techs
5. **Webinar leads:** attendees only (not registrants)

### Conference / event MQL ratings
Conference attendees are graded A / B / C; only A and B are opened as MQLs:

- **A** — meeting booked during the conference
- **B** — high intent, explicitly said they want to speak to a sales rep
- **C** — low intent, opened as Lead only (not MQL)

When someone asks "how many MQLs", `SUM(IF object_type = 'Lead' THEN is_mql END)` is correct — the criteria above are already encoded in the flag.

---

## SQL Definition (`is_sql` on unified attribution)

An SQL is a deal that meets these criteria:

1. **Industry is known** and not in excluded verticals
2. **Company size:** 2+ employees (one-person companies / owner-operators never qualify regardless of tier)
3. **Secondary verticals (see list below) require 3+ team size**
4. The lead must meet one of four tier conditions:

| Tier | Conditions |
|---|---|
| **A** | Current FSM is in the Tier A list (Jobber, Housecall Pro, Service Fusion, FieldPulse, ServiceTitan, FieldEdge, Sera, Payzer/WEXFSM) |
| **B** | Current FSM ≠ Tier A; Role = Owner/Manager; Interest level ≥ 3; Has Budget = True |
| **C** | Current FSM ≠ Tier A; Role ≠ Owner/Manager; Interest level ≥ 4; Has Budget = True |
| **D** | Current FSM ≠ Tier A; Interest level ≥ 3; Has Budget = True; Timeline ≤ 90 days. Role doesn't matter. |

Sales reps can override the criteria with documented justification — so `is_sql = 1` rows that don't match the textbook criteria are real, not data bugs.

### SQL vertical lists (slightly different from the segmentation page)

**Primary Verticals** (same as Core): Plumbing, HVAC, Garage Door, Electrical, Appliance Repair, Locksmiths.

**Secondary Verticals:** Junk Removal, Alarm & Home Automations, Power Washing / Residential Window Cleaning, Fencing, Landscaping, Insulation, Chimney Sweep, Roofing, Carpet Cleaning, Restoration, Handyman, Moving, Air Duct Cleaning, Home Remodeling / Sliding Windows & Doors / Flooring / Kitchen and Bath, Solar, Power Generation (Generators / Battery Tanks / EV Charging), Water Filtration, Waste Management and Sewage.

**Excluded Verticals:** Towing, Cleaning Services, IT Services, Lawn Care, Pest Control, Janitorial, Pool & Spa, Limo & Shuttle, Commercial Window Cleaning, Pet Services, Medical Devices, Industrial Equipment, Communications, Aquarium Care, Insurance, IT, Healthcare, Snow Removal, Car Wash, Construction, Property Management, Painting, General Contracting, Transportation.

---

## UTM attribution

UTM properties are stored at multiple levels in HubSpot. In HubSpot, first-touch UTMs only exist at the **contact and company** level, while deals and lifecycle events carry **last-touch** UTMs.

**In the modeled tables, there is no first-touch/last-touch split** — neither `gtm_attribution_model_unified` nor `gtm_leads_journey` exposes separate `first_utm_*` / `last_utm_*` columns:

- **`gtm_attribution_model_unified`** carries a single `utm_*` set (`utm_source`, `utm_medium`, `utm_campaign`, `utm_adgroup`, `utm_term`, `utm_device`, `utm_content`) taken from the **lifecycle event that opened the cycle**.
- **`gtm_leads_journey`** carries `utm_*` (`utm_source`, `utm_medium`, `utm_campaign`, `utm_adgroup`, `utm_content`, `utm_term`, `utm_device`) on milestone rows, populated when the underlying conversion event had UTM data.

So "what campaign / source drove this?" is answered by the single `utm_*` set on the relevant table. If a user specifically needs the contact's original first-touch source, that lives upstream in HubSpot and isn't queryable from these two tables.

---

## Tier A FSMs (competitive intelligence)

When `current_solution` (on attribution) is one of these, the lead skips most qualification and is automatically Tier A SQL — these are the FSMs we compete most directly with:

- Jobber
- Housecall Pro
- Service Fusion
- FieldPulse
- ServiceTitan
- FieldEdge
- Sera
- Payzer / WEXFSM

---

## Common interpretive questions this section answers

- "How many ICP leads did we have?" → `vertical_buckets IN ('Complex','Service')` AND `object_type = 'Lead'`
- "How many SMB customers?" → `account_tier = 'SMB'` on c360
- "Which verticals are excluded?" → see the Recurring / Excluded list above
- "Who are our biggest competitors?" → the Tier A FSM list
- "Why is this account Enterprise?" → check ARR, partner key, franchise key, or package — any of the four conditions can trigger it