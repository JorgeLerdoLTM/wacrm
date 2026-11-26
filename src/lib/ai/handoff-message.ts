// ============================================================
// Rendering + CRM matching for the "Continuar en WhatsApp" handoff.
//
// Pure helpers consumed by the inbox dialog: the fixed opening line with
// the chosen advisor, the editable body from the brief, the wa.me deep
// link, the ficha saved as a contact note, and the lookups that pick the
// pipeline, stage and assignee for the deal. No I/O here.
// ============================================================

import { contactNameForAi } from './contact-name';
import {
  productoLabel,
  type HandoffBrief,
  type Producto,
} from './handoff-brief';

/** Who can sign the opener. Fixed for this client-specific fork. */
export const HANDOFF_ADVISORS = ['Miguel', 'Eduardo', 'Natalia'] as const;
export type Advisor = (typeof HANDOFF_ADVISORS)[number];

const DEFAULT_ADVISOR: Advisor = 'Miguel';

/** Lowercase, accent-stripped first whitespace-separated word. */
function normalizedFirstWord(name: string | null | undefined): string | null {
  if (!name) return null;
  const first = name.trim().split(/\s+/)[0];
  if (!first) return null;
  return first.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * The contact's first name for the greeting, only when the name on file
 * passes the same vetting the AI uses (two or more alphabetic words), so
 * WhatsApp nicknames never reach the client.
 */
export function firstNameFromContact(
  name: string | null | undefined
): string | null {
  const vetted = contactNameForAi(name);
  if (!vetted) return null;
  return vetted.split(' ')[0] ?? null;
}

/** Preselect the clicker when they are one of the advisors, else Miguel. */
export function defaultAdvisor(
  profileFullName: string | null | undefined
): Advisor {
  const first = normalizedFirstWord(profileFullName);
  if (!first) return DEFAULT_ADVISOR;
  return (
    HANDOFF_ADVISORS.find((a) => normalizedFirstWord(a) === first) ??
    DEFAULT_ADVISOR
  );
}

export function renderOpeningLine(args: {
  contactFirstName: string | null;
  advisor: Advisor;
}): string {
  const { contactFirstName, advisor } = args;
  const greeting = contactFirstName ? `Hola ${contactFirstName}` : 'Hola';
  return `${greeting}, soy ${advisor}, ${ADVISOR_ROLE[advisor]} de Consorcio Kick.`;
}

/** Grammatical gender of the role word per advisor (es-MX). */
const ADVISOR_ROLE: Record<Advisor, 'asesor' | 'asesora'> = {
  Miguel: 'asesor',
  Eduardo: 'asesor',
  Natalia: 'asesora',
};

export type HandoffOutcome = 'ok' | 'pause_failed' | 'partial';

/**
 * Classify the CRM write errors collected on confirm. A failed pause is
 * the one failure that lets Fernanda keep replying on the thread the
 * executive just took, so it outranks every other partial failure.
 */
export function handoffOutcome(errors: string[]): HandoffOutcome {
  if (errors.includes('pause')) return 'pause_failed';
  return errors.length > 0 ? 'partial' : 'ok';
}

export function renderBody(brief: HandoffBrief): string {
  return `${brief.frase_cliente.trim()} ${brief.pregunta_cierre.trim()}`.trim();
}

/** Click-to-chat link: digits-only number, URL-encoded pre-filled text. */
export function buildWaMeLink(phone: string, text: string): string {
  const digits = phone.replace(/\D/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

const FICHA_DATE = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'America/Mexico_City',
});

/** Internal note saved on the contact. Stays inside the CRM, so ages and CP are fine here. */
export function renderFicha(args: {
  brief: HandoffBrief;
  advisor: Advisor;
  clickerName: string;
  date: Date;
}): string {
  const { brief, advisor, clickerName, date } = args;
  const lines: string[] = [`Ficha de prospecto (${brief.producto})`];
  if (brief.asegurados.length > 0) {
    const list = brief.asegurados
      .map((a) => (a.edad === null ? a.nombre : `${a.nombre} (${a.edad})`))
      .join(', ');
    lines.push(`Asegurados: ${list}`);
  }
  if (brief.cp) lines.push(`CP: ${brief.cp}`);
  if (brief.nivel !== null) lines.push(`Nivel de interés: ${brief.nivel}`);
  if (brief.contexto) lines.push(`Contexto: ${brief.contexto}`);
  lines.push(
    `Conversación continuada en el WhatsApp de ${advisor} por ${clickerName} el ${FICHA_DATE.format(date)}.`
  );
  return lines.join('\n');
}

export function dealTitle(producto: Producto, contactName: string): string {
  return `${producto}: ${contactName}`;
}

const PIPELINE_KEYWORD: Record<Exclude<Producto, 'otro'>, string> = {
  GMM: 'gmm',
  Autos: 'auto',
  PPR: 'ppr',
};

export function matchPipelineForProducto<
  T extends { id: string; name: string },
>(pipelines: T[], producto: Producto): T | null {
  if (producto === 'otro') return null;
  const keyword = PIPELINE_KEYWORD[producto];
  return pipelines.find((p) => p.name.toLowerCase().includes(keyword)) ?? null;
}

export function matchTransferidoStage<T extends { id: string; name: string }>(
  stages: T[]
): T | null {
  return (
    stages.find((s) => s.name.trim().toLowerCase() === 'transferido') ?? null
  );
}

/**
 * The advisor's PROFILE id when exactly one profile's first name matches,
 * else null. `deals.assigned_to` references `profiles.id` (migration 002),
 * which is a separate uuid from the auth `user_id`; never return `user_id`.
 */
export function matchAdvisorProfile<
  T extends { id: string; full_name: string },
>(profiles: T[], advisor: Advisor): string | null {
  const wanted = normalizedFirstWord(advisor);
  const matches = profiles.filter(
    (p) => normalizedFirstWord(p.full_name) === wanted
  );
  return matches.length === 1 ? matches[0].id : null;
}

// Re-exported so the dialog imports one module for copy + matching.
export { productoLabel };
