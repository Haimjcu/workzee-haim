## Zendesk Support Data Interpretation

### Resource Types

- **Tickets**: Support cases with subject, description, status, priority, tags, assignee, and comments
- **Users**: End users and agents — identified by `email`, `name`, `external_id`
- **Organizations**: Company accounts — identified by `name`, `external_id` (= `account_id` from HubSpot/Workiz)

### Ticket Data Structure

Each ticket in the results may include:
- `id`: Zendesk ticket number
- `subject`: Ticket title
- `description`: Initial message
- `status`: open, pending, solved, closed, on-hold
- `priority`: low, normal, high, urgent
- `created_at` / `updated_at`: Timestamps
- `assignee_id`: Agent handling the ticket
- `requester_id`: Who filed it
- `organization_id`: Which company it belongs to
- `tags`: Array of tags (used for routing, categorization)
- `custom_fields`: Array of `{id, value}` pairs with Workiz-specific data
- `comments`: Array of conversation messages (only present for first 5 tickets in search results)

### Interpreting Ticket Comments

Comments are the conversation thread on a ticket. Each comment has:
- `author_id`: Who wrote it (match against users to get name/role)
- `body`: The message text
- `public`: `true` = customer-visible, `false` = internal agent note
- `created_at`: When it was posted

When summarizing conversations:
- Distinguish between customer messages and agent responses
- Note internal-only comments separately ("Internal note from agent: ...")
- Present chronologically (oldest first)
- If comments are truncated, mention that only a partial history is available

### Search Behavior

The fetcher uses Zendesk's full-text search API (`/api/v2/search.json`). This means:
- Search terms match across subject, description, comments, tags, and requester name
- Results are relevance-ranked, not exact matches
- If 0 results, the search term may not match any ticket content — suggest broadening the search

### Linking to HubSpot

- Zendesk Organization `external_id` maps to HubSpot Company `account_id`
- Zendesk User `email` maps to HubSpot Contact `email`
- HubSpot Tickets have a `zendesk_ticket_id_text` property that stores the Zendesk ticket ID

### What Zendesk Data Does NOT Contain

- CRM data (deals, lifecycle stage, MQL status) — use HubSpot for that
- Revenue or billing information — use BigQuery
- Automation workflow details — use the automation docs (FAISS)
