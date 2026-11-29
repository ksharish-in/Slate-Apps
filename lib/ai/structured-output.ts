/**
 * Structured AI Output Validation & Grounded Citation Verification.
 *
 * Supports both:
 * 1. Strict JSON structured output validation (`validateStructuredResponse`).
 * 2. Streaming prose + trailing structured metadata block parsing
 *    (`SLATE_META_START ... SLATE_META_END`) so Ask Slate streams tokens live
 *    AND produces schema-validated citations, follow-up suggestions, and action proposals.
 */

import { z } from 'zod';
import { AiCoreError } from './errors';
import type {
  AiCitation,
  ProposedActionDraft,
  RetrievedContextItem,
  StructuredAiResponse,
} from './types';

export const SLATE_META_START = '<<<SLATE_META>>>';
export const SLATE_META_END = '<<<END_SLATE_META>>>';

export const citationSchema = z.object({
  sourceId: z.string().trim().min(1).max(32),
  title: z.string().trim().max(200).optional().default(''),
  module: z.string().trim().max(40).optional().default(''),
  excerpt: z.string().trim().max(400).optional().default(''),
});

export const proposedActionDraftSchema = z.object({
  toolName: z.string().trim().min(2).max(64),
  title: z.string().trim().min(2).max(200),
  summary: z.string().trim().min(2).max(600),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

export const structuredAiResponseSchema = z.object({
  answer: z.string().trim().min(1),
  summary: z.string().trim().min(1).max(400),
  confidence: z.enum(['high', 'medium', 'low']).default('medium'),
  citations: z.array(citationSchema).max(12).default([]),
  followUpSuggestions: z.array(z.string().trim().min(3).max(160)).max(4).default([]),
  proposedActions: z.array(proposedActionDraftSchema).max(3).default([]),
  dataLimitations: z.array(z.string().trim().min(2).max(260)).max(5).default([]),
});

export const streamingMetaBlockSchema = z.object({
  summary: z.string().trim().min(1).max(400).optional(),
  confidence: z.enum(['high', 'medium', 'low']).default('medium'),
  citations: z.array(citationSchema).max(12).default([]),
  followUpSuggestions: z.array(z.string().trim().min(3).max(160)).max(4).default([]),
  proposedActions: z.array(proposedActionDraftSchema).max(3).default([]),
  dataLimitations: z.array(z.string().trim().min(2).max(260)).max(5).default([]),
});

/**
 * Verifies every model-emitted citation against the actual server-retrieved context
 * items so the assistant can never fabricate nonexistent source citations.
 */
export function verifyCitationsAgainstContext(
  rawCitations: ReadonlyArray<AiCitation>,
  retrievedContext: ReadonlyArray<RetrievedContextItem>,
): AiCitation[] {
  const byId = new Map(retrievedContext.map((item) => [item.sourceId, item]));
  const seen = new Set<string>();
  const verified: AiCitation[] = [];

  for (const cite of rawCitations) {
    const match = byId.get(cite.sourceId);
    if (!match || seen.has(cite.sourceId)) continue;
    seen.add(cite.sourceId);
    verified.push({
      sourceId: match.sourceId,
      title: match.title,
      module: match.module,
      excerpt: cite.excerpt.slice(0, 260) || match.excerpt.slice(0, 260),
      isDemo: match.isDemo,
    });
  }

  return verified;
}

/**
 * Extracts and validates a strict JSON StructuredAiResponse.
 */
export function validateStructuredResponse(
  rawText: string,
  retrievedContext: ReadonlyArray<RetrievedContextItem>,
  allowedToolNames?: ReadonlySet<string>,
): StructuredAiResponse {
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripped);
  } catch (err) {
    throw new AiCoreError({
      code: 'STRUCTURED_OUTPUT_INVALID',
      message: 'Model returned malformed JSON for structured output.',
      publicMessage: 'The AI response did not match the expected structured format.',
      cause: err,
    });
  }

  const result = structuredAiResponseSchema.safeParse(parsedJson);
  if (!result.success) {
    const detail = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new AiCoreError({
      code: 'STRUCTURED_OUTPUT_INVALID',
      message: `Structured AI output failed schema validation: ${detail}`,
      publicMessage: 'The AI response failed structured schema validation.',
    });
  }

  const verifiedCitations = verifyCitationsAgainstContext(
    result.data.citations,
    retrievedContext,
  );
  const filteredActions: ProposedActionDraft[] = allowedToolNames
    ? result.data.proposedActions.filter((a) => allowedToolNames.has(a.toolName))
    : result.data.proposedActions;

  return {
    ...result.data,
    citations: verifiedCitations,
    proposedActions: filteredActions,
  };
}

/**
 * Parses a streamed response containing natural markdown prose followed by an
 * optional `<<<SLATE_META>>>{...}<<<END_SLATE_META>>>` JSON metadata trailer.
 */
export function parseStreamedStructuredOutput(
  fullRawText: string,
  retrievedContext: ReadonlyArray<RetrievedContextItem>,
  allowedToolNames?: ReadonlySet<string>,
): StructuredAiResponse {
  const startIdx = fullRawText.indexOf(SLATE_META_START);
  const answerPart = (startIdx >= 0 ? fullRawText.slice(0, startIdx) : fullRawText).trim();

  const fallbackSummary =
    answerPart
      .split(/\n+/)
      .find((line) => line.trim().length > 0)
      ?.replace(/^#+\s*/, '')
      .slice(0, 220) || 'Workspace intelligence response.';

  if (startIdx < 0) {
    return {
      answer: answerPart || 'No response text was generated.',
      summary: fallbackSummary,
      confidence: retrievedContext.length > 0 ? 'medium' : 'low',
      citations: [],
      followUpSuggestions: [],
      proposedActions: [],
      dataLimitations: [],
    };
  }

  const afterStart = fullRawText.slice(startIdx + SLATE_META_START.length);
  const endIdx = afterStart.indexOf(SLATE_META_END);
  const metaJsonRaw = (endIdx >= 0 ? afterStart.slice(0, endIdx) : afterStart)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(metaJsonRaw);
    const validated = streamingMetaBlockSchema.safeParse(parsed);
    if (!validated.success) {
      return {
        answer: answerPart,
        summary: fallbackSummary,
        confidence: 'medium',
        citations: [],
        followUpSuggestions: [],
        proposedActions: [],
        dataLimitations: [],
      };
    }

    const verifiedCitations = verifyCitationsAgainstContext(
      validated.data.citations,
      retrievedContext,
    );
    const filteredActions: ProposedActionDraft[] = allowedToolNames
      ? validated.data.proposedActions.filter((a) => allowedToolNames.has(a.toolName))
      : validated.data.proposedActions;

    return {
      answer: answerPart || validated.data.summary || 'Response completed.',
      summary: validated.data.summary || fallbackSummary,
      confidence: validated.data.confidence,
      citations: verifiedCitations,
      followUpSuggestions: validated.data.followUpSuggestions,
      proposedActions: filteredActions,
      dataLimitations: validated.data.dataLimitations,
    };
  } catch {
    return {
      answer: answerPart,
      summary: fallbackSummary,
      confidence: 'medium',
      citations: [],
      followUpSuggestions: [],
      proposedActions: [],
      dataLimitations: [],
    };
  }
}

/**
 * Stateful stream filter that emits visible prose deltas immediately while holding
 * back the `<<<SLATE_META>>>` delimiter and JSON trailer so raw JSON never flashes in the chat UI.
 */
export class StreamProseExtractor {
  private buffer = '';
  private inMetaBlock = false;
  private emittedLength = 0;

  push(chunk: string): string {
    if (!chunk) return '';
    this.buffer += chunk;

    if (this.inMetaBlock) {
      return '';
    }

    const markerIdx = this.buffer.indexOf(SLATE_META_START);
    if (markerIdx >= 0) {
      this.inMetaBlock = true;
      const visible = this.buffer.slice(this.emittedLength, markerIdx);
      this.emittedLength = markerIdx;
      return visible;
    }

    // Hold back at most (marker.length - 1) characters in case the delimiter spans two chunks
    const safeEnd = Math.max(this.emittedLength, this.buffer.length - (SLATE_META_START.length - 1));
    const visible = this.buffer.slice(this.emittedLength, safeEnd);
    this.emittedLength = safeEnd;
    return visible;
  }

  flush(): { remainingVisible: string; fullRaw: string } {
    if (this.inMetaBlock) {
      return { remainingVisible: '', fullRaw: this.buffer };
    }
    const remainingVisible = this.buffer.slice(this.emittedLength);
    this.emittedLength = this.buffer.length;
    return { remainingVisible, fullRaw: this.buffer };
  }
}
