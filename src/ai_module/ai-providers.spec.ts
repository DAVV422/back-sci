import Ajv from 'ajv';
import { resolve } from 'node:path';
import { EmergencyStatus } from '../organization_module/emergency/enums/emergency-status.enum';
import { AiProviderError } from './ai-provider.error';
import { readAiConfig } from './config/ai-config';
import { ExtractionContext } from './interfaces/extraction-provider.interface';
import { SpeechToTextProvider } from './interfaces/speech-to-text-provider.interface';
import { MOCK_TRANSCRIPT } from './providers/mock-speech-to-text.provider';
import { createExtractionProvider, createSttProvider, STT_PROVIDERS } from './providers/provider-registry';
import { EXTRACTION_V1, ExtractionOutput } from './schema/extraction.v1';

const env = { AI_MOCK_SCRIPTS_DIR: resolve(__dirname, '../../test/fixtures/ai') };
const audio = { audio: Buffer.from('x'), mimeType: 'audio/mp4', language: 'es-BO' };

describe('readAiConfig', () => {
  it('por defecto está apagada y simulada', () => {
    const config = readAiConfig({});
    expect(config.enabled).toBe(false);
    expect(config.stt).toMatchObject({ provider: 'mock', timeoutMs: 120_000, concurrency: 2 });
  });

  it('cada etapa tiene lo suyo: una en un servidor propio sin clave y la otra en la nube', () => {
    const config = readAiConfig({
      AI_STT_BASE_URL: 'http://192.168.1.50:8000/v1',
      AI_STT_API_KEY: '',
      AI_STT_TIMEOUT_SECONDS: '900',
      AI_STT_CONCURRENCY: '1',
      AI_EXTRACTION_API_KEY: 'clave',
      AI_EXTRACTION_MODEL: 'modelo-x',
    });
    expect(config.stt).toMatchObject({ baseUrl: 'http://192.168.1.50:8000/v1', apiKey: undefined, timeoutMs: 900_000, concurrency: 1 });
    expect(config.extraction).toMatchObject({ apiKey: 'clave', model: 'modelo-x', baseUrl: undefined, concurrency: 2 });
  });

  it('un valor inválido no deja arrancar y el error no muestra los valores', () => {
    const read = () => readAiConfig({ AI_STT_BASE_URL: 'ftp://usuario:secreto@host', AI_STT_CONCURRENCY: '0' });
    expect(read).toThrow(/AI_STT_BASE_URL[\s\S]*AI_STT_CONCURRENCY/);
    expect(read).not.toThrow(/secreto/);
  });
});

describe('elección del proveedor', () => {
  it('el nombre de la variable decide el adaptador, que recibe su configuración', async () => {
    const other: SpeechToTextProvider = { name: 'otro', transcribe: async () => ({ text: 'hola' }) };
    const factory = jest.fn(() => other);
    const provider = createSttProvider(readAiConfig({ AI_STT_PROVIDER: 'otro', AI_STT_MODEL: 'm' }), { ...STT_PROVIDERS, otro: factory });
    expect(provider.name).toBe('otro');
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ model: 'm' }), expect.anything());
    await expect(provider.transcribe(audio)).resolves.toEqual({ text: 'hola' });
  });

  it.each(['inexistente', 'constructor'])('un proveedor desconocido (%s) no deja arrancar', (name) => {
    expect(() => createSttProvider(readAiConfig({ AI_STT_PROVIDER: name }))).toThrow(/AI_STT_PROVIDER.*Disponibles: mock/);
    expect(() => createExtractionProvider(readAiConfig({ AI_EXTRACTION_PROVIDER: name }))).toThrow(/AI_EXTRACTION_PROVIDER/);
  });

  it('corta por tiempo a un adaptador que ignora la señal, y se puede reintentar', async () => {
    let received: AbortSignal;
    const stuck: SpeechToTextProvider = {
      name: 'colgado',
      transcribe: (_input, signal) => {
        received = signal;
        return new Promise(() => undefined);
      },
    };
    const provider = createSttProvider(readAiConfig({ AI_STT_PROVIDER: 'colgado', AI_STT_TIMEOUT_SECONDS: '1' }), { colgado: () => stuck });
    await expect(provider.transcribe(audio)).rejects.toMatchObject({ retryable: true, message: 'colgado: sin respuesta en 1 s.' });
    expect(received.aborted).toBe(true);
  });

  it('quien llama puede cancelar (apagado de la API)', async () => {
    const provider = createSttProvider(readAiConfig({ AI_MOCK_DELAY_MS: '60000' }));
    const controller = new AbortController();
    const call = provider.transcribe(audio, controller.signal);
    controller.abort();
    await expect(call).rejects.toThrow('mock: llamada cancelada.');
    await expect(provider.transcribe(audio, controller.signal)).rejects.toThrow('mock: llamada cancelada.');
  });
});

describe('voz a texto simulada', () => {
  const provider = createSttProvider(readAiConfig(env));
  const textOf = async (fileName?: string) => (await provider.transcribe({ ...audio, fileName })).text;

  it('devuelve el guion que se llama como el audio', async () => {
    expect(await textOf('dos-heridos.m4a')).toBe('Dos heridos, uno en rojo trasladado al Hospital Viedma en ambulancia.');
  });

  it('un guion vacío es silencio, no el texto fijo', async () => {
    expect(await textOf('silencio.m4a')).toBe('');
  });

  it.each([undefined, 'sin-guion.m4a', '../ai/dos-heridos.m4a', '..\\ai\\dos-heridos.m4a', '/etc/passwd'])('%s: texto fijo', async (fileName) => {
    expect(await textOf(fileName)).toBe(MOCK_TRANSCRIPT);
  });

  it('falla a pedido con un error reintentable', async () => {
    const failing = createSttProvider(readAiConfig({ ...env, AI_MOCK_FAIL_RATE: '1' }));
    const error = await failing.transcribe(audio).catch((e) => e);
    expect(error).toBeInstanceOf(AiProviderError);
    expect(error.retryable).toBe(true);
  });
});

describe('extracción simulada', () => {
  const provider = createExtractionProvider(readAiConfig(env));
  const matchesSchema = new Ajv({ allowUnionTypes: true }).compile(EXTRACTION_V1.jsonSchema);
  const context: ExtractionContext = {
    emergency: { code: 'EMG-031', type: 'Incendio forestal', state: EmergencyStatus.Active },
    recordedAt: '2026-12-15T14:00:00.000Z',
    victims: [{ id: 'v1', number: 1 }, { id: 'v2', number: 2, classification: 'amarillo' }],
    healthFacilities: ['Hospital Viedma'],
  };
  const extract = async (transcript: string): Promise<ExtractionOutput> => {
    const { output } = await provider.extract({ transcript, context, schema: EXTRACTION_V1 });
    expect(matchesSchema(output) ? null : matchesSchema.errors).toBeNull();
    const result = output as ExtractionOutput;
    for (const { quote } of result.evidence) expect(transcript).toContain(quote);
    return result;
  };

  it('el esquema rechaza un color que no existe y un campo de más', async () => {
    const output = await extract('Un herido en rojo.');
    expect(matchesSchema({ ...output, estado: 'f' })).toBe(false);
    expect(matchesSchema({ ...output, form207: { patients: [{ ...output.form207.patients[0], classification: 'azul' }] } })).toBe(false);
  });

  it('dos heridos, uno en rojo trasladado: dos pacientes con su evidencia', async () => {
    const { form207, form201, evidence } = await extract('Dos heridos, uno en rojo trasladado al hospital viedma en ambulancia.');
    expect(form201).toBeNull();
    expect(form207.patients).toHaveLength(2);
    expect(form207.patients[0]).toMatchObject({
      matchVictimId: null, classification: 'rojo', transferDestination: 'Hospital Viedma', transportMeans: 'ambulancia',
    });
    expect(form207.patients[1]).toMatchObject({ classification: null, transferDestination: null });
    expect(evidence.map((e) => e.field)).toEqual([
      'form207.patients[0].classification', 'form207.patients[0].transferDestination', 'form207.patients[0].transportMeans', 'form207.patients[1]',
    ]);
  });

  it('cuenta por color', async () => {
    const { form207 } = await extract('Tenemos tres pacientes, dos en amarillo y uno en verde.');
    expect(form207.patients.map((p) => p.classification)).toEqual(['amarillo', 'amarillo', 'verde']);
  });

  it('asocia una víctima ya registrada por su número', async () => {
    const { form207 } = await extract('La víctima dos pasó a rojo.');
    expect(form207.patients).toEqual([expect.objectContaining({ matchVictimId: 'v2', classification: 'rojo' })]);
  });

  it('toma sexo y edad', async () => {
    const { form207 } = await extract('Paciente mujer de 40 años en verde.');
    expect(form207.patients).toEqual([expect.objectContaining({ sex: 'F', ageEstimated: 40, classification: 'verde' })]);
  });

  it('frases con etiqueta van al 201', async () => {
    const { form201, form207 } = await extract('Situación: el fuego avanza. Objetivo: proteger viviendas. Objetivo: evacuar. Seguridad: usar casco.');
    expect(form207).toBeNull();
    expect(form201).toEqual({ situation: 'el fuego avanza.', objectives: ['proteger viviendas.', 'evacuar.'], safetyMessage: 'usar casco.', actions: null });
  });

  it('sin datos de formulario queda solo el resumen', async () => {
    const output = await extract('Llegó la segunda cuadrilla.');
    expect(output).toEqual({ actionSummary: 'Llegó la segunda cuadrilla.', form201: null, form207: null, evidence: [] });
  });
});
