import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { loadAiConfig } from '@/lib/ai/config';
import { buildConversationContext } from '@/lib/ai/context';
import { generateReply } from '@/lib/ai/generate';
import { contactNameForAi } from '@/lib/ai/contact-name';
import {
  briefTranscriptMessages,
  buildHandoffBriefPrompt,
  fallbackBrief,
  knownNamesFromTranscript,
  parseHandoffBrief,
  productoFromTags,
  type HandoffBrief,
} from '@/lib/ai/handoff-brief';
import { firstNameFromContact } from '@/lib/ai/handoff-message';
import { logAiUsage } from '@/lib/ai/usage';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { AiError, type GenerateResult } from '@/lib/ai/types';

/**
 * POST /api/ai/handoff-brief  (agent+)
 *
 * Body: { conversation_id }
 * Returns: { brief, producto, contact_first_name, error_code? }
 *
 * Structured summary of a Fernanda thread for the executive who will
 * continue it from their own WhatsApp ("Continuar en WhatsApp" in the
 * inbox). Read-only: it never sends or stores anything.
 *
 * The button must always work, so every AI problem (not configured,
 * inactive, key decrypt failure, provider error, empty thread) still
 * answers 200 with `brief.fallback === true` and an `error_code` the UI
 * can surface. Only a missing body field (400), a conversation outside
 * the caller's account (404) and the rate limiter (429) are hard errors.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');

    const userLimit = checkRateLimit(
      `ai-handoff:${userId}`,
      RATE_LIMITS.aiDraft
    );
    if (!userLimit.success) return rateLimitResponse(userLimit);
    const accountLimit = checkRateLimit(
      `ai-handoff-acct:${accountId}`,
      RATE_LIMITS.aiDraftAccount
    );
    if (!accountLimit.success) return rateLimitResponse(accountLimit);

    const body = await request.json().catch(() => null);
    const conversationId =
      body && typeof body.conversation_id === 'string'
        ? body.conversation_id
        : '';
    if (!conversationId) {
      return NextResponse.json(
        { error: 'conversation_id is required' },
        { status: 400 }
      );
    }

    // RLS scopes the SSR client to the caller's account, so a missing
    // row means "not yours / not found" either way.
    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id, contact:contacts(id, name, contact_tags(tags(name)))')
      .eq('id', conversationId)
      .maybeSingle();
    if (convErr) {
      console.error('[ai/handoff-brief] conversation lookup error:', convErr);
      return NextResponse.json(
        { error: 'Failed to load conversation' },
        { status: 500 }
      );
    }
    if (!conversation) {
      return NextResponse.json(
        { error: 'Conversation not found' },
        { status: 404 }
      );
    }

    const contact = unwrapContact(conversation.contact);
    const tags = (contact?.contact_tags ?? [])
      .map((ct) => unwrapTag(ct.tags)?.name)
      .filter((n): n is string => typeof n === 'string');
    const producto = productoFromTags(tags);
    const contactFirstName = firstNameFromContact(contact?.name);

    const respond = (brief: HandoffBrief, errorCode?: string) =>
      NextResponse.json({
        brief,
        producto,
        contact_first_name: contactFirstName,
        ...(errorCode ? { error_code: errorCode } : {}),
      });

    let config;
    try {
      config = await loadAiConfig(supabase, accountId, {
        requireActive: false,
      });
    } catch (err) {
      console.error('[ai/handoff-brief] loadAiConfig error:', err);
      return respond(fallbackBrief(producto), 'key_decrypt_failed');
    }
    if (!config) return respond(fallbackBrief(producto), 'ai_not_configured');

    const messages = await buildConversationContext(supabase, conversationId);
    if (messages.length === 0)
      return respond(fallbackBrief(producto), 'no_messages');

    const systemPrompt = buildHandoffBriefPrompt({
      producto,
      contactName: contactNameForAi(contact?.name),
    });

    let generation: GenerateResult;
    try {
      // The thread is quoted inside one user message; passing it as live
      // chat turns makes the model reply as Fernanda instead of summarising.
      generation = await generateReply({
        config,
        systemPrompt,
        messages: briefTranscriptMessages(messages),
      });
    } catch (err) {
      const code = err instanceof AiError ? err.code : 'ai_error';
      console.error('[ai/handoff-brief] generation failed:', code);
      return respond(fallbackBrief(producto), code);
    }

    // Best-effort spend log on the account's BYO key, same shape as the
    // draft route; must never fail or delay the response.
    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId,
        mode: 'draft',
        provider: config.provider,
        model: config.model,
        usage: generation.usage,
      });
    } catch (logErr) {
      console.error('[ai/handoff-brief] usage log skipped:', logErr);
    }

    // Names the client never wrote (and that are not on file) are treated
    // as invented and knock the sentence back to the generic one.
    return respond(
      parseHandoffBrief(generation.text, producto, {
        knownNames: knownNamesFromTranscript(
          messages,
          contactNameForAi(contact?.name)
        ),
      })
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}

// PostgREST returns an embedded to-one relation as an object, but the
// generated client type may widen it to an array; accept both.
interface EmbeddedTag {
  name: string | null;
}
interface EmbeddedContact {
  id: string;
  name: string | null;
  contact_tags: { tags: EmbeddedTag | EmbeddedTag[] | null }[] | null;
}

function unwrapContact(
  value: EmbeddedContact | EmbeddedContact[] | null | undefined
): EmbeddedContact | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function unwrapTag(
  value: EmbeddedTag | EmbeddedTag[] | null
): EmbeddedTag | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}
