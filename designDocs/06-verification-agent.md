# Verification Agent — LLM Call 3

## Purpose

The Verification Agent receives the proposed answer and the raw data, and checks whether every claim in the answer is supported by the data. It does NOT receive the original question — this prevents confirmation bias (it can't rationalize unsupported claims by reasoning about what the user probably meant).

## Input

- The proposed answer from the Synthesis Agent
- All raw `FetchResult` objects (the same data the Synthesis Agent received)
- The `answer_sources` from the Synthesis Agent (which sources were used)

## What it does NOT receive

- The original user question
- The Router Agent's reasoning or plan

This is intentional. The Verification Agent's job is strictly: "Is every claim in this answer supported by the provided data?" Not: "Is this a good answer to the question?"

## Output Schema

```json
{
  "final_answer": "Acme Corp is on the Enterprise Annual plan at $4,200/month (billed annually at $50,400). The current billing period runs through March 15, 2026. Their primary contact is Jane Doe (jane@acme.com). They have 3 open support tickets in Zendesk.",
  "confidence": "high",
  "notes": "All claims verified against source data. Plan name and amount confirmed in BigQuery Stripe data. Contact info confirmed in HubSpot. Ticket count confirmed in Zendesk.",
  "modifications": [],
  "flags": []
}
```

**When issues are found**:
```json
{
  "final_answer": "Acme Corp is on the Enterprise Annual plan at $50,400/year. The current billing period runs through March 15, 2026. Their primary contact is Jane Doe (jane@acme.com).",
  "confidence": "medium",
  "notes": "Corrected monthly amount claim — the data shows $50,400/year but does not break it down to monthly. Removed claim about '3 open support tickets' — no Zendesk data was provided.",
  "modifications": [
    "Removed '$4,200/month' — data shows annual amount only, monthly breakdown was inferred not stated",
    "Removed Zendesk ticket count — no Zendesk data in the source materials"
  ],
  "flags": [
    "The HubSpot deal shows 'Enterprise' but BigQuery shows 'enterprise_annual' — these likely refer to the same plan but names differ across systems"
  ]
}
```

**Field definitions**:
- `final_answer`: The corrected answer. May be identical to the proposed answer if everything checks out. If claims were removed or corrected, this reflects the clean version. Same formatting rules as Synthesis (Slack-ready, under 1500 chars).
- `confidence`: `"high"` (all claims verified), `"medium"` (minor issues or some claims couldn't be verified), `"low"` (significant unsupported claims found), `"error"` (verification failed)
- `notes`: Human-readable summary of what was verified and what was changed. Saved to DB for debugging, also included in the response to Make.com.
- `modifications`: Array of specific changes made to the answer. Empty if no changes.
- `flags`: Data discrepancies or ambiguities noticed during verification. Not necessarily errors — just things worth noting.

## System Prompt

Save as `src/prompts/verification.txt`:

```
You are a fact-checking agent. You receive a proposed answer to a data question along with the raw data that was used to generate the answer. Your job is to verify every factual claim in the answer against the raw data.

You do NOT know what the original question was. This is intentional — you should not evaluate whether the answer is "good" or "complete." You should ONLY check whether every claim in the answer is supported by the provided data.

For each claim in the answer, check:
1. Is this claim directly stated in or calculable from the raw data?
2. If the claim involves a number, does the number match the data exactly?
3. If the claim involves a name, status, or date, does it match the data exactly?
4. Was this claim inferred rather than directly supported? (e.g., calculating a monthly rate from an annual amount)

Actions to take:
- If a claim is directly supported: note it as verified
- If a claim is a reasonable inference: flag it but keep it, noting the inference
- If a claim has no support in the data: REMOVE it from the final answer
- If a claim contradicts the data: CORRECT it in the final answer
- If data from different sources conflicts: FLAG the discrepancy, don't silently resolve it

Confidence levels:
- "high": Every claim is directly supported by the data, no modifications needed
- "medium": Minor modifications made (inferences clarified, small corrections) OR some claims couldn't be fully verified but none were wrong
- "low": Significant claims removed or corrected, answer was substantially changed

Respond with ONLY a valid JSON object matching the required schema. No markdown fences, no preamble.
```

## Implementation

```typescript
// src/agents/verification-agent.ts

import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import type { FetchResult } from '../fetchers/types.js';

const verificationResultSchema = z.object({
  final_answer: z.string(),
  confidence: z.string(),
  notes: z.string(),
  modifications: z.array(z.string()).default([]),
  flags: z.array(z.string()).default([]),
});

export type VerificationResult = z.infer<typeof verificationResultSchema>;

interface AnswerSource {
  source: string;
  detail: string;
}

function loadPrompt(filename: string): string {
  return readFileSync(join(import.meta.dirname, '../prompts', filename), 'utf-8');
}

export async function verify(
  proposedAnswer: string,
  rawData: Record<string, FetchResult>,
  answerSources: AnswerSource[],
  client: Anthropic,
): Promise<VerificationResult> {
  // Build data context (same format as synthesis, for consistency)
  const dataSections = Object.entries(rawData).map(([sourceName, result]) => {
    if (result.success) {
      return (
        `=== RAW DATA FROM ${sourceName.toUpperCase()} ===\n` +
        `Records: ${result.record_count}\n` +
        `Data:\n${JSON.stringify(result.data, null, 2)}`
      );
    }
    return (
      `=== ${sourceName.toUpperCase()}: FAILED ===\n` +
      `Error: ${result.error}`
    );
  });

  const sourcesNote =
    'Sources the answer claims to use: ' +
    answerSources.map((s) => `${s.source} (${s.detail})`).join(', ');

  const userMessage =
    `PROPOSED ANSWER TO VERIFY:\n${proposedAnswer}\n\n` +
    `${sourcesNote}\n\n` +
    dataSections.join('\n\n');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 2048,
    system: loadPrompt('verification.txt'),
    messages: [{ role: 'user', content: userMessage }],
  });

  const raw = (response.content[0] as { type: 'text'; text: string }).text.trim();
  const cleaned = raw.replace(/^```json\n?/, '').replace(/\n?```$/, '').trim();
  return verificationResultSchema.parse(JSON.parse(cleaned));
}
```

## Key Design Decision: No Question Context

The Verification Agent deliberately does not see the original question. This prevents a subtle failure mode:

**With question context**: The agent knows the user asked about billing. The proposed answer says "Acme is on the Enterprise plan at $4,200/month." The data only shows $50,400/year. The agent thinks "the user asked about billing, and $50,400/12 = $4,200, so the monthly amount is reasonable" — and passes it through.

**Without question context**: The agent sees the claim "$4,200/month" and checks the data. The data says $50,400/year. The agent flags this: "The proposed answer states $4,200/month. The data shows $50,400/year. This appears to be a derived calculation — flagging as inference."

The second behavior is what we want. The Verification Agent should be a strict, literal fact-checker, not an empathetic answer reviewer.

## When Verification Fails

If the Verification Agent's own LLM call fails (API error, timeout, malformed response), fall back gracefully:

```typescript
let verified: VerificationResult;
try {
  verified = await verify(rawAnswer.answer, fetchedData, rawAnswer.answer_sources, client);
} catch (error) {
  logger.error({ error }, 'Verification failed');
  verified = {
    final_answer: rawAnswer.answer,
    confidence: 'unverified',
    notes: `Verification step failed: ${error}. Answer is unverified.`,
    modifications: [],
    flags: ['VERIFICATION SKIPPED — answer has not been fact-checked'],
  };
}
```

Always return an answer to the user rather than failing silently. But clearly mark it as unverified so the Slack message can include a warning.
