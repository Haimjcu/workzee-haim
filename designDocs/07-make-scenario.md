# Make.com Scenarios — Slack Integration

## Overview

Two Make.com scenarios handle the Slack integration. Make.com's only job is bridging Slack and the Railway service — no AI logic runs in Make.

## Scenario 1: Question Flow

**Trigger**: Slack — Watch for new messages in a specific channel

**Configuration**:
- Channel: Select the designated Q&A channel (e.g., `#data-questions`)
- Filter: Ignore bot messages (to avoid responding to its own posts). Filter on `subtype` not equal to `bot_message`, and `user` is not the bot's user ID.
- Also ignore thread replies — only trigger on top-level messages. Filter: `thread_ts` is empty OR `thread_ts` equals `ts` (meaning it's the parent message, not a reply).

### Module Chain

```
1. Slack: Watch Channel Messages
   ↓
2. Router (filter)
   - Condition: message.subtype != "bot_message"
   - Condition: message.text is not empty
   - Condition: message.text does not start with "!" (reserved for commands)
   ↓
3. HTTP: Make a Request
   - URL: https://your-app.up.railway.app/ask
   - Method: POST
   - Headers:
     - Content-Type: application/json
     - X-API-Key: {{API_SECRET_KEY}}
   - Body (JSON):
     {
       "question": "{{1.text}}",
       "user_id": "{{1.user}}",
       "user_name": "{{1.user_profile.display_name}}",
       "channel_id": "{{1.channel}}",
       "thread_ts": "{{1.ts}}"
     }
   - Timeout: 60 seconds
   ↓
4. JSON: Parse Response
   - Parse the HTTP response body into structured fields
   ↓
5. Slack: Post Message (reply in thread)
   - Channel: {{1.channel}}
   - Thread Timestamp: {{1.ts}}  (replies in thread under the original question)
   - Text: (see message template below)
   - Blocks: (see blocks JSON below for interactive buttons)
```

### Slack Response Message Template

Use Slack Block Kit for the response. This supports rich formatting and interactive feedback buttons.

```json
{
  "blocks": [
    {
      "type": "section",
      "text": {
        "type": "mrkdwn",
        "text": "{{4.answer}}"
      }
    },
    {
      "type": "context",
      "elements": [
        {
          "type": "mrkdwn",
          "text": "Sources: {{4.sources_used}} | Confidence: {{4.confidence}}"
        }
      ]
    },
    {
      "type": "divider"
    },
    {
      "type": "actions",
      "block_id": "feedback_{{4.qa_log_id}}",
      "elements": [
        {
          "type": "button",
          "text": { "type": "plain_text", "text": "Helpful" },
          "style": "primary",
          "action_id": "feedback_helpful",
          "value": "{{4.qa_log_id}}"
        },
        {
          "type": "button",
          "text": { "type": "plain_text", "text": "Partially helpful" },
          "action_id": "feedback_partial",
          "value": "{{4.qa_log_id}}"
        },
        {
          "type": "button",
          "text": { "type": "plain_text", "text": "Not helpful" },
          "style": "danger",
          "action_id": "feedback_not_helpful",
          "value": "{{4.qa_log_id}}"
        }
      ]
    }
  ]
}
```

### Error Handling in Make

Add an error handler route on the HTTP module:

- If the HTTP request times out (60s) or returns a non-2xx status:
  - Post to the Slack thread: "Sorry, I wasn't able to process this question. The system returned an error. Please try again or rephrase your question."
  - Include the error status code in a `context` block for debugging

---

## Scenario 2: Feedback Flow

**Trigger**: Slack — Watch for interactive message actions (button clicks)

This requires a Slack App with an Interactivity Request URL pointing to a Make.com webhook.

### Setup

1. In the Slack App settings → Interactivity & Shortcuts → enable Interactivity
2. Set the Request URL to a Make.com webhook URL (created when you add the Slack Interactive trigger module)

### Module Chain

```
1. Slack: Watch Interactive Events (or Webhook)
   - Receives the interactive payload when a user clicks a feedback button
   - Payload includes: action_id, value (qa_log_id), user.id
   ↓
2. Router (switch on action_id)
   ├── "feedback_helpful" → rating = "helpful"
   ├── "feedback_partial" → rating = "partially_helpful"
   └── "feedback_not_helpful" → rating = "not_helpful"
   ↓
3. HTTP: Make a Request
   - URL: https://your-app.up.railway.app/feedback
   - Method: POST
   - Headers:
     - Content-Type: application/json
     - X-API-Key: {{API_SECRET_KEY}}
   - Body:
     {
       "qa_log_id": "{{1.actions[0].value}}",
       "user_id": "{{1.user.id}}",
       "rating": "{{2.rating}}",
       "comment": null
     }
   ↓
4. Slack: Update Message
   - Replace the feedback buttons with a confirmation:
   - Update the original message's blocks to replace the "actions" block with:
     {
       "type": "context",
       "elements": [
         {
           "type": "mrkdwn",
           "text": "Feedback recorded: {{2.rating}} by <@{{1.user.id}}>"
         }
       ]
     }
```

### Follow-up for "Not Helpful" Feedback

When the user clicks "Not helpful", optionally prompt for more detail:

**Option A (simpler)**: After recording the feedback, post a thread reply: "Thanks for the feedback. Could you reply in this thread with what was wrong or what you expected? I'll save your comment."

Then add a third Make scenario that watches for thread replies to bot messages and, if the parent message has a `qa_log_id` in its blocks, sends the reply text as a feedback comment update:

```
PATCH /feedback/{feedback_id}
{ "comment": "The billing amount was wrong, it should be $3,600 not $4,200" }
```

**Option B (richer UX)**: Use a Slack modal (dialog) triggered by the button click. The modal has a text input field for the comment. This requires the Make scenario to respond to the Slack interaction with a `trigger_id` to open the modal. More complex to build but better UX.

**Recommendation**: Start with Option A. It's simpler and works. Upgrade to Option B later if needed.

---

## Slack App Configuration Checklist

1. Create a Slack App at api.slack.com
2. Bot Token Scopes needed:
   - `channels:history` (read messages in public channels)
   - `channels:read` (list channels)
   - `chat:write` (post messages)
   - `chat:write.customize` (post with custom username/icon)
   - `reactions:read` (optional, for emoji-based feedback)
   - `users:read` (get user display names)
3. Enable Event Subscriptions → subscribe to `message.channels`
4. Enable Interactivity → set Request URL to Make webhook
5. Install app to workspace
6. Invite the bot to the `#data-questions` channel

## Make.com Webhook URL for Railway

The Railway service URL will be something like:
`https://your-project-name.up.railway.app`

This is a stable URL that doesn't change between deploys. Set it as a Make.com variable so you only update it in one place.
