## Automation Documentation Interpretation

### What This Data Is

The docs source returns chunks from a FAISS vector search over 1,273+ internal markdown documents describing Workiz automations across three platforms: HubSpot Workflows, Make scenarios, and n8n flows.

Each chunk has:
- `title` — document title (usually the automation name)
- `content` — a section of the automation's documentation
- `score` — similarity score (lower = more relevant)

### How to Use These Chunks

1. **Identify the platform**: Look for platform indicators in the content:
   - HubSpot Workflows: mention of "workflow", "enrollment triggers", "if/then branches", HubSpot property names
   - Make scenarios: mention of "modules", "routes", "webhooks", "scenario", Make-specific module names
   - n8n flows: mention of "nodes", "triggers", "workflow", n8n-specific node types

2. **Explain automation logic**: Translate technical automation steps into plain-English descriptions of what happens and why. The user is asking "how does this work?" — answer at the business logic level, not the technical config level.

3. **Connect to CRM properties**: Many automations read or write HubSpot properties (e.g., `mql_process_stage`, `is_mql`, `lead_channel`). When explaining an automation, note which properties it depends on or modifies — this helps the user understand how data flows between systems.

4. **Cite your sources**: When your answer relies on a specific automation doc, mention it by name: "According to the [Automation Name] workflow, ...". This helps the user find the original document if they need more detail.

5. **Handle partial matches**: Vector search returns the most similar chunks, but they may not perfectly answer the question. If the retrieved chunks are tangentially related but don't directly answer the question, say so: "The closest matching documentation is about [X], which is related but doesn't directly address [Y]."

### What NOT to Do

- Don't treat automation docs as the source of truth for live data — they describe how processes are configured, not current record values. Use HubSpot/Zendesk/BigQuery for actual data.
- Don't assume an automation is still active — docs describe the intended configuration, which may have been modified or disabled since documentation was generated.
- Don't combine chunks from different automations into a single coherent narrative unless you're sure they're part of the same process.
