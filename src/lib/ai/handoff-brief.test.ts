import { describe, it, expect } from 'vitest';
import {
  buildHandoffBriefPrompt,
  briefTranscriptMessages,
  fallbackBrief,
  knownNamesFromTranscript,
  parseHandoffBrief,
  productoFromTags,
  productoLabel,
} from './handoff-brief';

describe('productoFromTags', () => {
  it('maps campaign tags to products', () => {
    expect(productoFromTags(['gmm_lote1', 'gmm_envio_1'])).toBe('GMM');
    expect(productoFromTags(['autos_lote1'])).toBe('Autos');
    expect(productoFromTags(['ppr_lote1'])).toBe('PPR');
    expect(productoFromTags(['prueba'])).toBe('otro');
    expect(productoFromTags([])).toBe('otro');
  });
});

describe('productoLabel', () => {
  it('returns the es-MX label', () => {
    expect(productoLabel('GMM')).toBe('Gastos Médicos Mayores');
    expect(productoLabel('Autos')).toBe('seguro de auto');
    expect(productoLabel('PPR')).toBe('Plan Personal de Retiro');
    expect(productoLabel('otro')).toBe('seguros');
  });
});

describe('fallbackBrief', () => {
  it('is usted, generic, and flagged', () => {
    const b = fallbackBrief('GMM');
    expect(b.fallback).toBe(true);
    expect(b.registro).toBe('usted');
    expect(b.frase_cliente).toBe(
      'Fernanda me compartió su conversación sobre Gastos Médicos Mayores.'
    );
    expect(b.pregunta_cierre).toBe('¿Le llamo hoy o seguimos por aquí?');
    expect(b.asegurados).toEqual([]);
  });

  it('names the product for every campaign', () => {
    expect(fallbackBrief('Autos').frase_cliente).toBe(
      'Fernanda me compartió su conversación sobre su seguro de auto.'
    );
    expect(fallbackBrief('PPR').frase_cliente).toBe(
      'Fernanda me compartió su conversación sobre el Plan Personal de Retiro.'
    );
    expect(fallbackBrief('otro').frase_cliente).toBe(
      'Fernanda me compartió su conversación con el despacho.'
    );
  });
});

describe('buildHandoffBriefPrompt', () => {
  it('names the product, forbids sensitive data, demands JSON only, and guards against instructions', () => {
    const p = buildHandoffBriefPrompt({
      producto: 'GMM',
      contactName: 'Sonia Cruz',
    });
    expect(p).toContain('Gastos Médicos Mayores');
    expect(p).toContain('Sonia Cruz');
    expect(p).toMatch(/JSON/);
    for (const k of [
      'registro',
      'producto',
      'asegurados',
      'cp',
      'nivel',
      'contexto',
      'frase_cliente',
      'pregunta_cierre',
    ]) {
      expect(p).toContain(`"${k}"`);
    }
    expect(p).toMatch(/never.*instructions/i);
  });

  it('omits the name block when no vetted name is on file', () => {
    const p = buildHandoffBriefPrompt({ producto: 'Autos', contactName: null });
    expect(p).not.toMatch(/name on file/i);
  });
});

describe('parseHandoffBrief', () => {
  const good = JSON.stringify({
    registro: 'usted',
    producto: 'GMM',
    asegurados: [
      { nombre: 'Sonia', edad: 50 },
      { nombre: 'Juan', edad: 21 },
      { nombre: 'Toño', edad: 15 },
    ],
    cp: '50120',
    nivel: 3,
    contexto: 'Pidió cotización para ella y sus hijos.',
    frase_cliente:
      'Fernanda me pasó su conversación: le interesa cotizar Gastos Médicos Mayores para usted y sus dos hijos, Juan y Toño.',
    pregunta_cierre: '¿Le llamo hoy o seguimos por aquí?',
  });

  it('parses a valid payload', () => {
    const b = parseHandoffBrief(good, 'GMM');
    expect(b.fallback).toBe(false);
    expect(b.asegurados).toHaveLength(3);
    expect(b.nivel).toBe(3);
    expect(b.cp).toBe('50120');
    expect(b.registro).toBe('usted');
  });

  it('accepts a fenced ```json block', () => {
    expect(
      parseHandoffBrief('```json\n' + good + '\n```', 'GMM').fallback
    ).toBe(false);
  });

  it('falls back on non-JSON', () => {
    const b = parseHandoffBrief('Lo siento, no puedo.', 'Autos');
    expect(b.fallback).toBe(true);
    expect(b.producto).toBe('Autos');
  });

  it('replaces frase_cliente when it leaks a CP, an age or a price', () => {
    for (const leak of [
      'para usted en el CP 50120.',
      'para usted (50 años).',
      'desde $1,200 al mes.',
    ]) {
      const raw = JSON.stringify({
        ...JSON.parse(good),
        frase_cliente: 'Le interesa GMM ' + leak,
      });
      const b = parseHandoffBrief(raw, 'GMM');
      expect(b.frase_cliente).toBe(fallbackBrief('GMM').frase_cliente);
      expect(b.fallback).toBe(false); // structured fields survive
    }
  });

  it('replaces frase_cliente longer than 280 chars', () => {
    const raw = JSON.stringify({
      ...JSON.parse(good),
      frase_cliente: 'x'.repeat(281),
    });
    expect(parseHandoffBrief(raw, 'GMM').frase_cliente).toBe(
      fallbackBrief('GMM').frase_cliente
    );
  });

  it('defaults pregunta_cierre by registro when missing', () => {
    const raw = JSON.stringify({
      ...JSON.parse(good),
      registro: 'tu',
      pregunta_cierre: '',
    });
    expect(parseHandoffBrief(raw, 'GMM').pregunta_cierre).toBe(
      '¿Te llamo hoy o seguimos por aquí?'
    );
  });

  it('drops malformed asegurados, normalises cp and nivel', () => {
    const raw = JSON.stringify({
      ...JSON.parse(good),
      asegurados: [
        { nombre: '', edad: 3 },
        { nombre: 'Ana', edad: 'x' },
      ],
      cp: 'cp 50120',
      nivel: 7,
    });
    const b = parseHandoffBrief(raw, 'GMM');
    expect(b.asegurados).toEqual([{ nombre: 'Ana', edad: null }]);
    expect(b.cp).toBe('50120');
    expect(b.nivel).toBeNull();
  });

  it('keeps the caller product when the payload product is invalid', () => {
    const raw = JSON.stringify({ ...JSON.parse(good), producto: 'Vida' });
    expect(parseHandoffBrief(raw, 'PPR').producto).toBe('PPR');
  });

  describe('invented-name guard (the "Carlos" incident)', () => {
    const known = ['Yara', 'Borbón', 'Martínez'];

    it('replaces frase_cliente when it names someone the client never wrote', () => {
      const raw = JSON.stringify({
        ...JSON.parse(good),
        frase_cliente:
          'Fernanda me pasó su conversación, Carlos: le interesa cotizar Gastos Médicos Mayores para usted.',
      });
      const b = parseHandoffBrief(raw, 'GMM', { knownNames: known });
      expect(b.frase_cliente).toBe(fallbackBrief('GMM').frase_cliente);
    });

    it('keeps names that appear in the transcript or on file, case- and accent-insensitive', () => {
      const frase =
        'Fernanda me pasó su conversación: le interesa cotizar Gastos Médicos Mayores para usted y sus hijos, Juan y Toño.';
      const raw = JSON.stringify({ ...JSON.parse(good), frase_cliente: frase });
      const b = parseHandoffBrief(raw, 'GMM', {
        knownNames: ['sonia', 'juan', 'TOÑO'],
      });
      expect(b.frase_cliente).toBe(frase);
    });

    it('ignores the fixed prefix, the product label, the brand and words after a colon', () => {
      const frase =
        'Fernanda me pasó su conversación: Le interesa el Plan Personal de Retiro de Inbursa con Consorcio Kick.';
      const raw = JSON.stringify({ ...JSON.parse(good), frase_cliente: frase });
      expect(
        parseHandoffBrief(raw, 'PPR', { knownNames: [] }).frase_cliente
      ).toBe(frase);
    });

    it('does not run when knownNames is not provided', () => {
      const raw = JSON.stringify({
        ...JSON.parse(good),
        frase_cliente:
          'Fernanda me pasó su conversación, Carlos: le interesa GMM.',
      });
      expect(parseHandoffBrief(raw, 'GMM').frase_cliente).toContain('Carlos');
    });
  });
});

describe('knownNamesFromTranscript', () => {
  it('collects capitalised words from customer turns and the name on file, never from assistant turns', () => {
    const names = knownNamesFromTranscript(
      [
        { role: 'user', content: 'No cuento con GMM' },
        { role: 'assistant', content: 'Perfecto, Carlos. ¿Para quién sería?' },
        { role: 'user', content: 'para mí y mis hijos Juan y Toño' },
      ],
      'Yara Borbón Martínez'
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'Yara',
        'Borbón',
        'Martínez',
        'Juan',
        'Toño',
        'GMM',
      ])
    );
    expect(names).not.toContain('Carlos');
    expect(names).not.toContain('Perfecto');
  });

  it('returns only the name on file when there are no customer turns', () => {
    expect(knownNamesFromTranscript([], 'Sonia Cruz')).toEqual([
      'Sonia',
      'Cruz',
    ]);
    expect(knownNamesFromTranscript([], null)).toEqual([]);
  });
});

describe('briefTranscriptMessages', () => {
  it('folds the whole thread into ONE user message so the model summarises instead of replying as Fernanda', () => {
    const out = briefTranscriptMessages([
      { role: 'user', content: 'Hola Fernanda' },
      { role: 'assistant', content: '¿Cuenta con GMM?' },
      { role: 'user', content: 'Ya cuento con uno' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].role).toBe('user');
    const text = out[0].content;
    expect(text.indexOf('Cliente: Hola Fernanda')).toBeGreaterThan(-1);
    expect(text.indexOf('Fernanda: ¿Cuenta con GMM?')).toBeGreaterThan(
      text.indexOf('Cliente: Hola Fernanda')
    );
    expect(text.indexOf('Cliente: Ya cuento con uno')).toBeGreaterThan(
      text.indexOf('Fernanda: ¿Cuenta con GMM?')
    );
    expect(text).toMatch(/JSON/);
  });

  it('never ends on a bare customer turn (no chat continuation cue)', () => {
    const out = briefTranscriptMessages([
      { role: 'user', content: 'Ya cuento con uno' },
    ]);
    expect(out[0].content.trim().endsWith('Ya cuento con uno')).toBe(false);
  });
});
