import { describe, it, expect } from 'vitest';
import { fallbackBrief } from './handoff-brief';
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
} from './handoff-message';

describe('HANDOFF_ADVISORS', () => {
  it('is exactly Miguel, Eduardo, Natalia in that order', () => {
    expect([...HANDOFF_ADVISORS]).toEqual(['Miguel', 'Eduardo', 'Natalia']);
  });
});

describe('firstNameFromContact', () => {
  it('takes the first word of a vetted two-word name', () => {
    expect(firstNameFromContact('Sonia Iveth Cruz Guerrero')).toBe('Sonia');
  });

  it('rejects nicknames and single words', () => {
    expect(firstNameFromContact('Laura!!!')).toBeNull();
    expect(firstNameFromContact('DMB')).toBeNull();
    expect(firstNameFromContact('5217227091485')).toBeNull();
    expect(firstNameFromContact(null)).toBeNull();
  });
});

describe('defaultAdvisor', () => {
  it('preselects the clicker when they are in the list, else Miguel', () => {
    expect(defaultAdvisor('Natalia Cardenas')).toBe('Natalia');
    expect(defaultAdvisor('Eduardo Kick Gama')).toBe('Eduardo');
    expect(defaultAdvisor('Jorge Lerdo')).toBe('Miguel');
    expect(defaultAdvisor(null)).toBe('Miguel');
  });
});

describe('renderOpeningLine', () => {
  it('greets by first name', () => {
    expect(
      renderOpeningLine({ contactFirstName: 'Sonia', advisor: 'Miguel' })
    ).toBe('Hola Sonia, soy Miguel, asesor de Consorcio Kick.');
  });

  it('omits the name when unknown and uses the feminine role for Natalia', () => {
    expect(
      renderOpeningLine({ contactFirstName: null, advisor: 'Natalia' })
    ).toBe('Hola, soy Natalia, asesora de Consorcio Kick.');
  });

  it('keeps the masculine role for Eduardo', () => {
    expect(
      renderOpeningLine({ contactFirstName: 'Luis', advisor: 'Eduardo' })
    ).toBe('Hola Luis, soy Eduardo, asesor de Consorcio Kick.');
  });
});

describe('handoffOutcome', () => {
  it('is ok with no errors', () => {
    expect(handoffOutcome([])).toBe('ok');
  });

  it('flags a failed pause above everything else', () => {
    expect(handoffOutcome(['note', 'pause'])).toBe('pause_failed');
  });

  it('is partial when only CRM writes failed', () => {
    expect(handoffOutcome(['deal'])).toBe('partial');
  });
});

describe('renderBody', () => {
  it('joins the sentence and the closing question with one space', () => {
    const b = {
      ...fallbackBrief('GMM'),
      frase_cliente: 'A.',
      pregunta_cierre: '¿B?',
    };
    expect(renderBody(b)).toBe('A. ¿B?');
  });
});

describe('buildWaMeLink', () => {
  it('keeps digits only and URL-encodes the text', () => {
    expect(buildWaMeLink('+52 1 722 709 1485', 'Hola Sonia, ¿va?')).toBe(
      'https://wa.me/5217227091485?text=Hola%20Sonia%2C%20%C2%BFva%3F'
    );
  });

  it('passes a stored 521 number through unchanged', () => {
    expect(buildWaMeLink('5217227091485', 'x')).toBe(
      'https://wa.me/5217227091485?text=x'
    );
  });
});

describe('renderFicha', () => {
  const brief = {
    ...fallbackBrief('GMM'),
    fallback: false,
    asegurados: [
      { nombre: 'Sonia', edad: 50 },
      { nombre: 'Juan', edad: null },
    ],
    cp: '50120',
    nivel: 3 as const,
    contexto: 'Pidió cotización.',
  };

  it('lists every captured field in es-MX and the continuation line', () => {
    const f = renderFicha({
      brief,
      advisor: 'Miguel',
      clickerName: 'Natalia Cardenas',
      date: new Date('2026-11-26T20:00:00Z'),
    });
    expect(f).toBe(
      [
        'Ficha de prospecto (GMM)',
        'Asegurados: Sonia (50), Juan',
        'CP: 50120',
        'Nivel de interés: 3',
        'Contexto: Pidió cotización.',
        'Conversación continuada en el WhatsApp de Miguel por Natalia Cardenas el 26 de noviembre de 2026.',
      ].join('\n')
    );
  });

  it('omits empty lines', () => {
    const f = renderFicha({
      brief: fallbackBrief('Autos'),
      advisor: 'Eduardo',
      clickerName: 'Jorge',
      date: new Date('2026-11-26T20:00:00Z'),
    });
    expect(f.split('\n')).toEqual([
      'Ficha de prospecto (Autos)',
      'Conversación continuada en el WhatsApp de Eduardo por Jorge el 26 de noviembre de 2026.',
    ]);
  });

  it('renders the date in Mexico City time', () => {
    // 2026-11-27 03:00 UTC is still 2026-11-26 21:00 in Mexico City.
    const f = renderFicha({
      brief: fallbackBrief('otro'),
      advisor: 'Miguel',
      clickerName: 'Jorge',
      date: new Date('2026-11-27T03:00:00Z'),
    });
    expect(f).toContain('el 26 de noviembre de 2026.');
  });
});

describe('dealTitle', () => {
  it('prefixes the product', () => {
    expect(dealTitle('GMM', 'Sonia Iveth Cruz Guerrero')).toBe(
      'GMM: Sonia Iveth Cruz Guerrero'
    );
  });
});

describe('matchPipelineForProducto', () => {
  const pipelines = [
    { id: 'a', name: 'GMM Batch 1' },
    { id: 'b', name: 'Autos Lote 1' },
    { id: 'c', name: 'PPR Lote 1' },
  ];

  it('matches by product keyword, case-insensitive', () => {
    expect(matchPipelineForProducto(pipelines, 'GMM')?.id).toBe('a');
    expect(matchPipelineForProducto(pipelines, 'Autos')?.id).toBe('b');
    expect(matchPipelineForProducto(pipelines, 'PPR')?.id).toBe('c');
  });

  it('returns null for otro or no match', () => {
    expect(matchPipelineForProducto(pipelines, 'otro')).toBeNull();
    expect(
      matchPipelineForProducto([{ id: 'x', name: 'Sales Pipeline' }], 'GMM')
    ).toBeNull();
  });
});

describe('matchTransferidoStage', () => {
  it('finds the stage named Transferido regardless of case', () => {
    expect(
      matchTransferidoStage([
        { id: '1', name: 'Contactado' },
        { id: '3', name: 'TRANSFERIDO' },
      ])?.id
    ).toBe('3');
    expect(matchTransferidoStage([{ id: '1', name: 'Contactado' }])).toBeNull();
  });
});

describe('matchAdvisorProfile', () => {
  it('returns the PROFILE id (deals.assigned_to references profiles.id, not auth users)', () => {
    expect(
      matchAdvisorProfile(
        [{ id: 'p1', user_id: 'u1', full_name: 'Miguel Morales' }],
        'Miguel'
      )
    ).toBe('p1');
    expect(
      matchAdvisorProfile(
        [{ id: 'p2', user_id: 'u2', full_name: 'Natália Cárdenas' }],
        'Natalia'
      )
    ).toBe('p2');
  });

  it('returns null when ambiguous or absent', () => {
    expect(
      matchAdvisorProfile(
        [
          { id: 'p1', user_id: 'u1', full_name: 'Eduardo Kick Cervantes' },
          { id: 'p2', user_id: 'u2', full_name: 'Eduardo Kick Gama' },
        ],
        'Eduardo'
      )
    ).toBeNull();
    expect(matchAdvisorProfile([], 'Miguel')).toBeNull();
  });
});
