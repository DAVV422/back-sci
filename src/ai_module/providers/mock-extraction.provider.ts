import { TransportMeans } from '../../victim_registry_module/registration/entities/registration.entity';
import { AiMockConfig, MOCK_PROVIDER } from '../config/ai-config';
import { ExtractionInput, ExtractionProvider, ExtractionResult } from '../interfaces/extraction-provider.interface';
import { ExtractedForm201, ExtractedPatient, ExtractionOutput, ExtractionSex, TriageColor } from '../schema/extraction.v1';
import { simulateCall } from './simulate-call';

type Evidence = ExtractionOutput['evidence'];

const MAX_PATIENTS = 20;
const NUMBER_WORDS = ['dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez'];

// `\b` no reconoce las letras con tilde: los límites de palabra se escriben a mano.
const START = '(?<![\\wáéíóúñ])';
const END = '(?![\\wáéíóúñ])';
const NUMBER = `${START}(\\d{1,2}|un[oa]?|${NUMBER_WORDS.join('|')})${END}`;
const PERSON = `${START}(?:herid[oa]s?|v[íi]ctimas?|pacientes?|lesionad[oa]s?)${END}`;

const MENTIONS_PERSON = new RegExp(PERSON, 'i');
/** «dos heridos» */
const TOTAL = new RegExp(`${NUMBER}\\s+${PERSON}`, 'i');
/** «la víctima dos» */
const KNOWN_VICTIM = new RegExp(`${START}(?:v[íi]ctima|paciente)\\s+(?:número\\s+)?${NUMBER}`, 'i');
/** «rojo», «uno en rojo», «dos heridos en código rojo» */
const COLOUR = new RegExp(
  `(?:${NUMBER}\\s+(?:${PERSON}\\s+)?(?:en\\s+)?(?:código\\s+)?)?${START}(rojo|amarillo|verde|negro)s?${END}`,
  'gi',
);
const DESTINATION = /(?:traslad|evacuad|derivad)\S*\s+(?:al?|hacia)\s+(?:la\s+|el\s+)?([^.,;]+?)(?=\s+(?:en|por)\s|[.,;]|$)/i;
const FEMALE = new RegExp(`${START}(?:mujer|femenin[oa]|niña)${END}`, 'i');
const MALE = new RegExp(`${START}(?:hombre|varón|masculino|niño)${END}`, 'i');
const TRANSPORT: readonly [RegExp, TransportMeans][] = [
  [/ambulancia/i, 'ambulancia'],
  [/helic[óo]ptero|avioneta/i, 'aereo'],
  [/lancha|bote|embarcaci[óo]n/i, 'embarcacion'],
];

function toNumber(text: string): number {
  if (/^\d/.test(text)) return Number(text);
  return NUMBER_WORDS.indexOf(text.toLowerCase()) + 2; // «un», «uno» y «una» no están: dan 1.
}

/**
 * Reglas simples sobre el texto, suficientes para recorrer propuestas, confirmación y pantallas sin
 * proveedor. No entiende negaciones ni matices: **no sirve para medir calidad** (eso es T5.8).
 */
export class MockExtractionProvider implements ExtractionProvider {
  readonly name = MOCK_PROVIDER;

  constructor(private readonly config: AiMockConfig) {}

  async extract(input: ExtractionInput, signal?: AbortSignal): Promise<ExtractionResult> {
    await simulateCall(this.config, signal);
    const sentences = input.transcript
      .split(/(?<=[.!?])\s+|\n+/)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    const evidence: Evidence = [];
    const form201 = this.form201(sentences, evidence);
    const patients = this.patients(sentences, input, evidence);
    const output: ExtractionOutput = {
      actionSummary: sentences.slice(0, 2).join(' '),
      form201,
      form207: patients.length ? { patients } : null,
      evidence,
    };
    return { output };
  }

  /** Frases con etiqueta: «Situación: …», «Objetivo: …», «Acción: …», «Seguridad: …». */
  private form201(sentences: readonly string[], evidence: Evidence): ExtractedForm201 | null {
    const labelled = (field: keyof ExtractedForm201, label: RegExp): string[] | null => {
      const found = sentences.flatMap((quote) => {
        const text = quote.match(label)?.[1];
        if (text) evidence.push({ field: `form201.${field}`, quote });
        return text ? [text] : [];
      });
      return found.length ? found : null;
    };
    const form: ExtractedForm201 = {
      situation: labelled('situation', /^situación:\s*(.+)/i)?.join(' ') ?? null,
      objectives: labelled('objectives', /^objetivos?:\s*(.+)/i),
      safetyMessage: labelled('safetyMessage', /^(?:mensaje de )?seguridad:\s*(.+)/i)?.join(' ') ?? null,
      actions: labelled('actions', /^acci(?:ón|ones):\s*(.+)/i),
    };
    return Object.values(form).some((value) => value !== null) ? form : null;
  }

  private patients(sentences: readonly string[], input: ExtractionInput, evidence: Evidence): ExtractedPatient[] {
    const patients: ExtractedPatient[] = [];
    const add = (patient: ExtractedPatient, quote: string): void => {
      if (patients.length >= MAX_PATIENTS) return;
      const path = `form207.patients[${patients.push(patient) - 1}]`;
      const known = Object.entries(patient).filter(([, value]) => value !== null);
      // Un herido sin más datos también necesita la frase que lo respalda.
      if (!known.length) evidence.push({ field: path, quote });
      for (const [field] of known) evidence.push({ field: `${path}.${field}`, quote });
    };

    for (const quote of sentences) {
      const reference = quote.match(KNOWN_VICTIM);
      const victim = reference && input.context.victims.find(({ number }) => number === toNumber(reference[1]));
      if (victim) {
        add({ ...this.details(quote, input), matchVictimId: victim.id }, quote);
        continue;
      }
      if (!MENTIONS_PERSON.test(quote)) continue;

      // Cada color abre un tramo con sus datos: «uno en rojo trasladado a…, dos en verde».
      const colours = [...quote.matchAll(COLOUR)];
      let proposed = 0;
      colours.forEach((match, i) => {
        const part = quote.slice(i === 0 ? 0 : match.index, colours[i + 1]?.index);
        const count = match[1] ? toNumber(match[1]) : 1;
        const classification = match[2].toLowerCase() as TriageColor;
        for (let n = 0; n < count; n++) add({ ...this.details(part, input), classification }, quote);
        proposed += count;
      });
      // «dos heridos, uno en rojo»: del otro no se sabe nada más.
      const total = quote.match(TOTAL);
      const expected = total ? toNumber(total[1]) : 1;
      for (; proposed < expected; proposed++) add(this.details(colours.length ? '' : quote, input), quote);
    }
    return patients;
  }

  private details(text: string, { context }: ExtractionInput): ExtractedPatient {
    const sex: ExtractionSex | null = FEMALE.test(text) ? 'F' : MALE.test(text) ? 'M' : null;
    const destination = text.match(DESTINATION)?.[1] ?? null;
    const facility = context.healthFacilities.find((name) => name.toLowerCase() === destination?.toLowerCase());
    return {
      matchVictimId: null,
      sex,
      ageEstimated: Number(text.match(/(\d{1,3})\s+años/i)?.[1]) || null,
      classification: (text.match(new RegExp(COLOUR.source, 'i'))?.[2].toLowerCase() as TriageColor) ?? null,
      transferDestination: facility ?? destination,
      transportMeans: destination ? TRANSPORT.find(([pattern]) => pattern.test(text))?.[1] ?? null : null,
      notes: null,
    };
  }
}
