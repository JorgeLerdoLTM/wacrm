'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import type {
  Contact,
  Conversation,
  ConversationStatus,
  Profile,
} from '@/types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { Button, buttonVariants } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';
import { WhatsappIcon } from '@/components/brand/whatsapp-icon';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  fallbackBrief,
  productoFromTags,
  type HandoffBrief,
  type Producto,
} from '@/lib/ai/handoff-brief';
import {
  HANDOFF_ADVISORS,
  buildWaMeLink,
  dealTitle,
  defaultAdvisor,
  firstNameFromContact,
  handoffOutcome,
  matchAdvisorProfile,
  matchPipelineForProducto,
  matchTransferidoStage,
  renderBody,
  renderFicha,
  renderOpeningLine,
  type Advisor,
} from '@/lib/ai/handoff-message';

interface HandoffWhatsappDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversation: Conversation;
  contact: Contact;
  profiles: Profile[];
  currentUserId: string | null | undefined;
  /** Patch parent state after the CRM writes. */
  onHandedOff: (patch: {
    assigned_agent_id: string | null;
    status: ConversationStatus;
  }) => void;
}

interface NamedRow {
  id: string;
  name: string;
}

/**
 * "Continuar en WhatsApp": lets an executive continue a Fernanda thread
 * from their own WhatsApp. Shows the fixed opening line signed by the
 * chosen advisor plus the editable AI body, and on confirm pauses the
 * bot, assigns the thread, saves the ficha as a note, optionally creates
 * a deal at "Transferido", marks the thread pending, and opens wa.me.
 *
 * The body is mounted only while open so every opening starts from a
 * clean state without resetting state inside effects.
 */
export function HandoffWhatsappDialog({
  open,
  onOpenChange,
  conversation,
  contact,
  profiles,
  currentUserId,
  onHandedOff,
}: HandoffWhatsappDialogProps) {
  const t = useTranslations('Inbox.handoffWhatsapp');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-popover sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground flex items-center gap-2">
            <WhatsappIcon className="h-4 w-4 text-[#25D366]" />
            {t('title')}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {t('description')}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <HandoffBody
            conversation={conversation}
            contact={contact}
            profiles={profiles}
            currentUserId={currentUserId}
            onHandedOff={onHandedOff}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function HandoffBody({
  conversation,
  contact,
  profiles,
  currentUserId,
  onHandedOff,
  onClose,
}: Omit<HandoffWhatsappDialogProps, 'open' | 'onOpenChange'> & {
  onClose: () => void;
}) {
  const t = useTranslations('Inbox.handoffWhatsapp');
  const { accountId } = useAuth();

  const currentProfile = profiles.find((p) => p.user_id === currentUserId);
  const clickerName = currentProfile?.full_name?.trim() || 'equipo';

  const [loading, setLoading] = useState(true);
  const [brief, setBrief] = useState<HandoffBrief | null>(null);
  const [producto, setProducto] = useState<Producto>(() =>
    productoFromTags(contact.tags?.map((tag) => tag.name) ?? [])
  );
  const [contactFirstName, setContactFirstName] = useState<string | null>(() =>
    firstNameFromContact(contact.name)
  );
  const [fallbackNotice, setFallbackNotice] = useState(false);
  const [advisor, setAdvisor] = useState<Advisor>(() =>
    defaultAdvisor(currentProfile?.full_name)
  );
  const [body, setBody] = useState('');
  const [pipeline, setPipeline] = useState<NamedRow | null>(null);
  const [stage, setStage] = useState<NamedRow | null>(null);
  const [createDeal, setCreateDeal] = useState(false);
  const [existingDeal, setExistingDeal] = useState(false);
  const [saving, setSaving] = useState(false);

  // Load the brief, then the campaign pipeline + its Transferido stage.
  // Every failure degrades to a generic brief so the button always works.
  useEffect(() => {
    let alive = true;
    const supabase = createClient();
    const localProducto = productoFromTags(
      contact.tags?.map((tag) => tag.name) ?? []
    );

    (async () => {
      let nextBrief: HandoffBrief = fallbackBrief(localProducto);
      let nextProducto: Producto = localProducto;
      let nextFirstName = firstNameFromContact(contact.name);
      let notice = true;
      try {
        const res = await fetch('/api/ai/handoff-brief', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversation_id: conversation.id }),
        });
        if (res.ok) {
          const j = await res.json();
          if (j?.brief) {
            nextBrief = j.brief as HandoffBrief;
            nextProducto =
              (j.producto as Producto | undefined) ?? localProducto;
            nextFirstName =
              typeof j.contact_first_name === 'string' ||
              j.contact_first_name === null
                ? j.contact_first_name
                : nextFirstName;
            notice = !!nextBrief.fallback;
          }
        }
      } catch {
        // Network failure: keep the generic brief.
      }
      if (!alive) return;
      setBrief(nextBrief);
      setProducto(nextProducto);
      setContactFirstName(nextFirstName);
      setBody(renderBody(nextBrief));
      setFallbackNotice(notice);

      // One deal per conversation: outcomes are tracked by moving that
      // deal between stages, so a second handoff must not add a card.
      const { data: existing } = await supabase
        .from('deals')
        .select('id')
        .eq('conversation_id', conversation.id)
        .limit(1);
      const hasDeal = (existing?.length ?? 0) > 0;

      const { data: pipelines } = await supabase
        .from('pipelines')
        .select('id, name');
      const matched = matchPipelineForProducto(
        (pipelines ?? []) as NamedRow[],
        nextProducto
      );
      if (matched) {
        const { data: stages } = await supabase
          .from('pipeline_stages')
          .select('id, name')
          .eq('pipeline_id', matched.id);
        const matchedStage = matchTransferidoStage(
          (stages ?? []) as NamedRow[]
        );
        if (!alive) return;
        setPipeline(matched);
        setStage(matchedStage);
        setCreateDeal(matchedStage !== null && !hasDeal);
      }
      if (!alive) return;
      setExistingDeal(hasDeal);
      setLoading(false);
    })();

    return () => {
      alive = false;
    };
  }, [conversation.id, contact.id, contact.name, contact.tags]);

  const openingLine = renderOpeningLine({ contactFirstName, advisor });
  const message = `${openingLine} ${body.trim()}`.trim();
  const link = buildWaMeLink(
    contact.phone_normalized ?? contact.phone,
    message
  );
  const ficha = brief
    ? renderFicha({ brief, advisor, clickerName, date: new Date() })
    : '';

  // Runs on the anchor click. It never calls preventDefault: the browser
  // opens WhatsApp from the anchor itself, so pop-up blockers cannot
  // interfere, while the CRM writes run alongside and report by toast.
  async function handleConfirm() {
    if (!brief || saving) return;
    setSaving(true);
    const errors: string[] = [];

    try {
      const res = await fetch(`/api/ai/autoreply/${conversation.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: true, assign_to_me: true }),
      });
      if (!res.ok) errors.push('pause');
    } catch {
      errors.push('pause');
    }

    const supabase = createClient();
    if (accountId && currentUserId) {
      const { error: noteErr } = await supabase.from('contact_notes').insert({
        contact_id: contact.id,
        account_id: accountId,
        user_id: currentUserId,
        note_text: ficha,
      });
      if (noteErr) errors.push('note');

      if (createDeal && pipeline && stage && !existingDeal) {
        const { error: dealErr } = await supabase.from('deals').insert({
          title: dealTitle(producto, contact.name || contact.phone),
          value: 0,
          currency: 'MXN',
          contact_id: contact.id,
          conversation_id: conversation.id,
          pipeline_id: pipeline.id,
          stage_id: stage.id,
          // profiles.id (not auth user_id): the advisor when their first
          // name matches exactly one profile, else the clicker (spec).
          assigned_to:
            matchAdvisorProfile(profiles, advisor) ??
            currentProfile?.id ??
            null,
          notes: ficha,
          user_id: currentUserId,
          account_id: accountId,
          status: 'open',
        });
        if (dealErr) errors.push('deal');
      }
    } else {
      errors.push('auth');
    }

    const { error: statusErr } = await supabase
      .from('conversations')
      .update({ status: 'pending' })
      .eq('id', conversation.id);
    if (statusErr) errors.push('status');

    const outcome = handoffOutcome(errors);
    onHandedOff({
      // When the pause/assign call failed the thread was NOT assigned;
      // keep the real state so the AI banner still offers "Take over".
      assigned_agent_id:
        outcome === 'pause_failed'
          ? (conversation.assigned_agent_id ?? null)
          : (currentUserId ?? null),
      status: 'pending',
    });
    if (outcome === 'pause_failed') {
      console.error('[handoff-whatsapp] pause failed:', errors);
      toast.error(t('pauseError'));
    } else if (outcome === 'partial') {
      console.error('[handoff-whatsapp] partial failure:', errors);
      toast.error(t('partialError'));
    } else {
      toast.success(t('done', { advisor }));
    }
    setSaving(false);
    onClose();
  }

  return (
    <>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label className="text-muted-foreground text-xs font-medium">
            {t('advisorLabel')}
          </label>
          <Select
            value={advisor}
            onValueChange={(v) => v && setAdvisor(v as Advisor)}
          >
            <SelectTrigger className="border-border bg-muted text-foreground w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HANDOFF_ADVISORS.map((a) => (
                <SelectItem key={a} value={a}>
                  {a}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <p className="text-muted-foreground text-xs font-medium">
            {t('openingLabel')}
          </p>
          <p className="border-border bg-muted text-foreground rounded-md border px-3 py-2 text-sm">
            {openingLine}
          </p>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="handoff-body"
            className="text-muted-foreground text-xs font-medium"
          >
            {t('bodyLabel')}
          </label>
          {loading ? (
            <div className="border-border bg-muted text-muted-foreground flex items-center gap-2 rounded-md border px-3 py-3 text-xs">
              <Loader2 className="text-primary h-3.5 w-3.5 animate-spin" />
              {t('loading')}
            </div>
          ) : (
            <>
              <Textarea
                id="handoff-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={4}
                className="border-border bg-muted text-foreground text-sm"
              />
              {fallbackNotice && (
                <p className="text-xs text-amber-400">{t('fallbackNotice')}</p>
              )}
            </>
          )}
        </div>

        {!loading && (
          <label className="text-foreground flex cursor-pointer items-start gap-2.5 text-xs">
            <Checkbox
              checked={createDeal}
              disabled={!pipeline || !stage || existingDeal}
              onCheckedChange={(checked) => setCreateDeal(checked === true)}
              className="mt-0.5"
            />
            <span>
              {existingDeal
                ? t('dealExists')
                : pipeline && stage
                  ? t('createDeal', { pipeline: pipeline.name })
                  : t('noPipeline')}
            </span>
          </label>
        )}

        {!loading && brief && (
          <div className="space-y-1.5">
            <p className="text-muted-foreground text-xs font-medium">
              {t('fichaLabel')}
            </p>
            <p className="border-border bg-muted text-muted-foreground rounded-md border px-3 py-2 text-xs whitespace-pre-wrap">
              {ficha}
            </p>
          </div>
        )}
      </div>

      <DialogFooter className="gap-2 sm:gap-0">
        <Button variant="ghost" onClick={onClose} disabled={saving}>
          {t('cancel')}
        </Button>
        {loading || !brief ? (
          <Button disabled className="bg-[#25D366] text-white">
            <WhatsappIcon className="h-4 w-4" />
            {t('open')}
          </Button>
        ) : (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleConfirm}
            aria-disabled={saving}
            className={cn(
              buttonVariants({ variant: 'default' }),
              'bg-[#25D366] text-white hover:bg-[#1DA851]',
              saving && 'pointer-events-none opacity-60'
            )}
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <WhatsappIcon className="h-4 w-4" />
            )}
            {t('open')}
          </a>
        )}
      </DialogFooter>
    </>
  );
}
