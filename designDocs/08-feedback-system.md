# Feedback System

## Overview

Every answer posted to Slack includes interactive buttons for the user to rate the response. Feedback is stored in PostgreSQL alongside the original Q&A log, enabling quality tracking over time. The feedback API is implemented in TypeScript using Fastify, running on Railway.

## Feedback Flow

```
1. User clicks "Helpful" / "Partially helpful" / "Not helpful" button in Slack
2. Slack sends interactive payload to Make.com webhook
3. Make.com extracts qa_log_id, user_id, rating from the payload
4. Make.com POSTs to Railway (Fastify) /feedback endpoint
5. Railway saves feedback to database
6. Make.com updates the Slack message to replace buttons with confirmation text
7. (Optional) If "Not helpful", bot asks for a comment in the thread
8. (Optional) User replies with comment, Make.com sends PATCH to /feedback
```

## API Endpoints

These endpoints are defined as Fastify routes in the Railway service. Request and response schemas are validated using Zod.

### POST /feedback

Creates a new feedback record linked to a Q&A log.

**Request**:
```json
{
  "qa_log_id": "a1b2c3d4-e5f6-...",
  "user_id": "U12345",
  "rating": "helpful",
  "comment": null
}
```

**Validation**:
- `qa_log_id` must exist in the `qa_logs` table. Return 404 if not found.
- `rating` must be one of: `helpful`, `partially_helpful`, `not_helpful`
- `user_id` must be a non-empty string
- If a feedback record already exists for this `qa_log_id` + `user_id` combination, update it (upsert) rather than creating a duplicate

**Response**:
```json
{
  "status": "saved",
  "feedback_id": "f1g2h3i4-..."
}
```

### PATCH /feedback/{feedback_id}

Updates an existing feedback record with a comment. Used when the user provides a text explanation after clicking a button.

**Request**:
```json
{
  "comment": "The billing amount was wrong. Our plan is $3,600/year not $4,200."
}
```

**Response**:
```json
{
  "status": "updated",
  "feedback_id": "f1g2h3i4-..."
}
```

## What Gets Stored

The feedback record connects to the Q&A log. Together they capture the full lifecycle:

```
qa_logs table (one record per question):
  - The question asked
  - The final answer given
  - The raw (pre-verification) answer
  - Which sources were used
  - The router's plan and reasoning
  - The verification notes and confidence level
  - A summary of what data was fetched
  - Timestamps, user info, Slack metadata

feedback table (one record per feedback action):
  - Which qa_log it's about
  - Who gave the feedback
  - The rating
  - Optional comment explaining the rating
  - Timestamp
```

This pairing is valuable: when someone marks an answer as "not helpful" and adds a comment, you can review the full pipeline — what was the question, what did the router plan, what data came back, what did synthesis produce, what did verification change, and why the user was unhappy. This drives prompt improvements.

## Quality Metrics (Future Use)

With the stored data, you can build dashboards for:

- **Accuracy rate**: % of answers rated "helpful" over time
- **Source reliability**: Which data sources are most associated with "not helpful" ratings
- **Common failure patterns**: Questions that frequently get bad ratings (indicates a gap in data or prompts)
- **Verification effectiveness**: How often the verification agent catches real issues vs passes everything through
- **Response time distribution**: P50/P95 of total pipeline duration

These don't need to be built in v1. The schema captures enough data to compute all of these later with simple SQL queries against the qa_logs and feedback tables.

## Privacy Considerations

- Slack user IDs and display names are stored. These are internal team members, not external customers.
- The questions themselves may contain customer names, emails, or account details. This is internal operational data accessed by authorized team members.
- Database should be accessible only to the Railway service (Railway manages network isolation for its managed Postgres).
- Consider a retention policy: auto-delete qa_logs older than 12 months to avoid accumulating stale customer data.
