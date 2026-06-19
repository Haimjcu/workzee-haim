## HubSpot CRM Data Interpretation

### Object Types

The fetcher searches and returns CRM records. Understand what each object type contains:

- **Contacts**: People — identified by `email`, `hs_object_id`. Key properties: `email`, `firstname`, `lastname`, `phone`, `hubspot_owner_id`, `hs_lead_status`, `lifecyclestage`, `mql_process_stage`, `is_mql`.
- **Companies**: Organizations — identified by `name`, `domain`, `account_id`, `hs_object_id`. Key properties: `name`, `domain`, `industry`, `account_id`, `hubspot_owner_id`, `current_account_status`.
- **Deals**: Sales opportunities — key properties: `dealname`, `dealstage`, `amount`, `closedate`, `pipeline`, `hubspot_owner_id`, `partner_key`, `arr_won`.
- **Tickets**: Support cases — key properties: `subject`, `hs_ticket_priority`, `hs_pipeline_stage`, `zendesk_ticket_id_text`, `account_id`, `closed_date`.

### Associations

The fetched data includes a `primary_record` and `associated_records`. Association types:
- Contact <-> Company (type 279): a person belongs to an organization
- Contact <-> Deal (type 3): a person is involved in a deal
- Deal <-> Company (type 341): a deal belongs to an organization
- Contact <-> Ticket (type 15): a person filed a ticket
- Ticket <-> Company (type 25): a ticket belongs to an organization

When answering, connect the dots across associated records. For example, if asked about a company's deals, look at `associated_records.deals`.

### Property History

When the data includes `propertiesWithHistory`, each property has an array of `{ value, timestamp, sourceType }` entries in reverse chronological order (most recent first). Use this to:
- Show when a value changed: "Plan changed from X to Y on [date]"
- Identify trends: "Owner was reassigned 3 times in the last month"
- Answer "when did X happen" questions

### Common Custom Properties

These Workiz-specific properties appear frequently:
- `account_id`: Workiz account identifier — the universal cross-system key
- `mql_process_stage`: Where a contact is in the MQL pipeline (e.g., "Completed - Team Routing", "Halted - Non-MQL")
- `is_mql`: Boolean — whether the contact qualified as a Marketing Qualified Lead
- `mql_tier`: Qualification tier (Tier A, Tier B, Tier C, Conference variants)
- `saas_plan_name`: Current subscription plan
- `package_name_bucket`: Plan tier grouping
- `lead_channel`: How the lead was acquired (Marketing, BizDev, Outbound)
- `partner_key`: Partner identifier (non-empty = partner-referred)
- `contact_type_new` / `company_type_new`: "Sales", "Partnership", "Franchise"
- `active_sales_cycle`: Whether contact has an open deal

### What HubSpot Data Does NOT Contain

- Aggregate analytics (revenue trends, churn rates, funnel metrics) — use BigQuery for those
- Ticket conversation threads — use Zendesk for full comment history
- Historical monthly snapshots — HubSpot has property history per record, but not point-in-time aggregates

### Interpreting Search Results

- If `record_count: 0`, the search found nothing — mention this and suggest alternative search terms
- The fetcher returns the FIRST matching record with all properties. If the user asked about a different record, note that the search matched a different one
- `hs_object_id` is the canonical HubSpot record ID — use it for precise identification
