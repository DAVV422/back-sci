/**
 * La cola contra PostgreSQL real: el bloqueo entre copias, los cortes y las transacciones no se pueden
 * comprobar con simulados. Se corre con `npm run test:db`: crea la base `sci_queue_test` en el servidor
 * del `.env`, aplica las migraciones y la borra al terminar.
 */
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { DataSourceConfig } from '../../config/data.source';
import { AiJobs1795800000000 } from '../../migrations/1795800000000-AiJobs';
import { AiProviderError } from '../ai-provider.error';
import { readAiConfig } from '../config/ai-config';
import { StageHandler, StageResult } from '../stages/stage-handler.interface';
import { AiJobService, RETRY_DELAYS_MS, STALE_MARGIN_MS } from './ai-job.service';
import { AiStage } from './ai-status';
import { AiWorkerService } from './ai-worker.service';

const TEST_DATABASE = 'sci_queue_test';
const config = readAiConfig({ AI_ENABLED: 'true' });
const TIMEOUT_MS = config.stt.timeoutMs;
let audioLimit: number | null = 90;
const settings = { getAudioLimitSeconds: async () => audioLimit };

async function adminQuery(sql: string): Promise<void> {
  const admin = await new DataSource({
    ...DataSourceConfig,
    database: 'postgres',
    migrationsRun: false,
    synchronize: false,
    entities: [],
  } as typeof DataSourceConfig).initialize();
  await admin.query(sql);
  await admin.destroy();
}

async function until(condition: () => unknown | Promise<unknown>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('La condición no se cumplió a tiempo.');
}

describe('Cola de IA (PostgreSQL)', () => {
  let db: DataSource;
  let jobs: AiJobService;
  let userId: string;
  let emergencyId: string;

  beforeAll(async () => {
    await adminQuery(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE ${TEST_DATABASE}`);
    db = await new DataSource({
      ...DataSourceConfig,
      database: TEST_DATABASE,
      migrationsRun: true,
      synchronize: false,
    } as typeof DataSourceConfig).initialize();
    [{ id: userId }] = await db.query(
      `INSERT INTO "user" (name, last_name, password, email) VALUES ('Ana', 'Rojas', 'x', 'ana@sci.test') RETURNING id`,
    );
    [{ id: emergencyId }] = await db.query(
      `INSERT INTO emergency (code, name, date, hour, type) VALUES ('T-1', 'Prueba', '2026-12-16', '10:00', 'incendio') RETURNING id`,
    );
    jobs = new AiJobService(db, config, settings as any);
  }, 120_000);

  afterAll(async () => {
    await db?.destroy();
    await adminQuery(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
  });

  beforeEach(() => db.query('DELETE FROM audio'));

  const insertAudio = async (): Promise<string> => {
    const [{ id }] = await db.query(
      `INSERT INTO audio (path_audio, user_id, emergency_id) VALUES ('audios/a.m4a', $1, $2) RETURNING id`,
      [userId, emergencyId],
    );
    return id;
  };
  const queueAudio = async (): Promise<string> => {
    const id = await insertAudio();
    await db.transaction((manager) => jobs.enqueueAudio(manager, id, 30));
    return id;
  };
  const job = async (audioId: string, stage: AiStage = 'transcribe') =>
    (await db.query(`SELECT * FROM ai_job WHERE audio_id = $1 AND stage = $2`, [audioId, stage]))[0];
  const audio = async (id: string) => (await db.query(`SELECT * FROM audio WHERE id = $1`, [id]))[0];
  /** Como si la API que lo tomó se hubiera caído hace rato. */
  const abandon = (audioId: string) =>
    db.query(`UPDATE ai_job SET locked_at = now() - $2 * interval '1 millisecond' WHERE audio_id = $1`, [
      audioId,
      TIMEOUT_MS + STALE_MARGIN_MS + 1000,
    ]);
  const claimOne = async () => (await jobs.claim('transcribe', 1, 'p'))[0];
  const transcribed: StageResult = {
    audioStatus: 'extracting',
    next: 'extract',
    usage: { billedSeconds: 12.5 },
  };

  describe('AiJobService', () => {
    it('encola y deja el audio en espera; repetirlo no duplica', async () => {
      const id = await queueAudio();
      await jobs.enqueueAudio(db.manager, id, 30);
      expect(await db.query(`SELECT stage, status, attempts, max_attempts FROM ai_job`)).toEqual([
        { stage: 'transcribe', status: 'pending', attempts: 0, max_attempts: RETRY_DELAYS_MS.length + 1 },
      ]);
      expect((await audio(id)).ai_status).toBe('queued');
    });

    it('con la IA apagada no crea trabajos', async () => {
      const id = await insertAudio();
      await new AiJobService(db, readAiConfig({}), settings as any).enqueueAudio(db.manager, id, 30);
      expect(await job(id)).toBeUndefined();
      expect((await audio(id)).ai_status).toBeNull();
    });

    it('más larga que el límite, o sin duración conocida, se guarda sin analizar; sin límite, todo se analiza', async () => {
      const cases: [number | null, number | null, string, string | null][] = [
        [90, 90, 'queued', null],
        [90, 90.5, 'skipped', 'too_long'],
        [90, null, 'skipped', 'unknown_duration'],
        [null, 3000, 'queued', null],
        [null, null, 'queued', null],
      ];
      for (const [limit, duration, status, reason] of cases) {
        audioLimit = limit;
        const id = await insertAudio();
        await db.transaction((manager) => jobs.enqueueAudio(manager, id, duration));
        expect([limit, duration, (await audio(id)).ai_status, (await audio(id)).ai_skip_reason]).toEqual([limit, duration, status, reason]);
        expect(!!(await job(id))).toBe(status === 'queued');
      }
      audioLimit = 90;
    });

    it('si la transacción del audio se deshace, no queda trabajo', async () => {
      const id = await insertAudio();
      await expect(
        db.transaction(async (manager) => {
          await jobs.enqueueAudio(manager, id, 30);
          throw new Error('falla al guardar la acción');
        }),
      ).rejects.toThrow('falla al guardar');
      expect(await job(id)).toBeUndefined();
    });

    it('varias copias que toman a la vez nunca repiten un trabajo ni pasan su límite', async () => {
      for (let i = 0; i < 30; i++) await queueAudio();
      const claims = await Promise.all(Array.from({ length: 8 }, () => jobs.claim('transcribe', 3, 'p')));
      expect(claims.every((claimed) => claimed.length <= 3)).toBe(true);
      const ids = claims.flat().map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeGreaterThan(0);
    });

    it('al completar guarda el resultado, el consumo y la etapa siguiente', async () => {
      const id = await queueAudio();
      const claimed = await claimOne();
      expect((await audio(id)).ai_status).toBe('transcribing');
      const save = jest.fn().mockResolvedValue(undefined);
      expect(await jobs.complete(claimed, { ...transcribed, save })).toBe(true);
      expect(save).toHaveBeenCalledTimes(1);
      expect(await job(id)).toMatchObject({ status: 'done', billed_seconds: '12.50', provider: 'p', lock_token: null });
      expect(await job(id, 'extract')).toMatchObject({ status: 'pending' });
      expect((await audio(id)).ai_status).toBe('extracting');
    });

    it('si guardar el resultado falla, el trabajo no queda como hecho', async () => {
      const id = await queueAudio();
      const claimed = await claimOne();
      const save = jest.fn().mockRejectedValue(new Error('sin espacio'));
      await expect(jobs.complete(claimed, { ...transcribed, save })).rejects.toThrow('sin espacio');
      expect((await job(id)).status).toBe('running');
      expect(await job(id, 'extract')).toBeUndefined();
    });

    it('con el proveedor caído, espera cada vez más y no se rinde antes de unas 7 horas', async () => {
      const id = await queueAudio();
      const delays: number[] = [];
      for (;;) {
        const claimed = await claimOne();
        const outcome = await jobs.fail(claimed, { message: 'caído', retryable: true });
        if (outcome === 'failed') break;
        const [{ wait }] = await db.query(
          `SELECT extract(epoch FROM run_after - now()) * 1000 AS wait FROM ai_job WHERE audio_id = $1`,
          [id],
        );
        delays.push(Math.round(wait / 60_000));
        expect((await audio(id)).ai_status).toBe('queued');
        expect(await claimOne()).toBeUndefined(); // todavía no le toca
        await db.query(`UPDATE ai_job SET run_after = now()`);
      }
      expect(delays).toEqual([1, 5, 15, 60, 120, 240]);
      expect(await job(id)).toMatchObject({ status: 'failed', attempts: 7, last_error: 'caído' });
      expect((await audio(id)).ai_status).toBe('failed');
    });

    it('un fallo que no vale la pena reintentar es definitivo', async () => {
      const id = await queueAudio();
      expect(await jobs.fail(await claimOne(), { message: 'clave inválida', retryable: false })).toBe('failed');
      expect((await job(id)).attempts).toBe(1);
    });

    it('retoma un trabajo interrumpido, pero no uno que sigue dentro de su tiempo', async () => {
      const id = await queueAudio();
      await claimOne();
      expect(await jobs.recoverStale('transcribe', TIMEOUT_MS)).toEqual([]);
      await abandon(id);
      expect(await jobs.recoverStale('transcribe', TIMEOUT_MS)).toEqual([{ audioId: id, failed: false }]);
      expect((await claimOne()).attempts).toBe(2);
    });

    it('un trabajo interrumpido en su último intento falla y no se repite', async () => {
      const id = await queueAudio();
      await db.query(`UPDATE ai_job SET attempts = max_attempts - 1`);
      await claimOne();
      await abandon(id);
      expect(await jobs.recoverStale('transcribe', TIMEOUT_MS)).toEqual([{ audioId: id, failed: true }]);
      expect(await claimOne()).toBeUndefined();
      expect((await audio(id)).ai_status).toBe('failed');
    });

    it('el resultado tardío de quien perdió el trabajo se descarta entero', async () => {
      const id = await queueAudio();
      const late = await claimOne();
      await abandon(id);
      await jobs.recoverStale('transcribe', TIMEOUT_MS);
      const current = await claimOne();

      const save = jest.fn();
      expect(await jobs.complete(late, { ...transcribed, save })).toBe(false);
      expect(await jobs.fail(late, { message: 'tarde', retryable: false })).toBe('lost');
      await jobs.release(late);
      expect(save).not.toHaveBeenCalled();
      expect(await job(id)).toMatchObject({ status: 'running', attempts: 2, lock_token: current.lockToken });
      expect(await job(id, 'extract')).toBeUndefined();

      expect(await jobs.complete(current, transcribed)).toBe(true);
      expect(await jobs.complete(late, { ...transcribed, save })).toBe(false);
    });

    it('el reproceso manual devuelve todos los intentos, solo a lo que falló', async () => {
      const id = await queueAudio();
      await expect(jobs.retry(id)).rejects.toThrow('no tiene un procesamiento fallido');
      await expect(jobs.retry(randomUUID())).rejects.toThrow('Audio no encontrado');
      await jobs.fail(await claimOne(), { message: 'x', retryable: false });
      await jobs.retry(id);
      expect(await job(id)).toMatchObject({ status: 'pending', attempts: 0, finished_at: null });
      expect((await audio(id)).ai_status).toBe('queued');
      expect((await claimOne()).attempts).toBe(1);
    });
  });

  describe('AiWorkerService', () => {
    const workers: AiWorkerService[] = [];
    let notifyUsers: jest.Mock;

    const createWorker = (run: StageHandler['run'], concurrency = 2, stage: AiStage = 'transcribe') => {
      const handler: StageHandler = { stage, provider: 'p', config: { ...config.stt, concurrency }, run };
      const worker = new AiWorkerService(
        config,
        [handler],
        jobs,
        { notifyUsers } as any,
        { notifyEmergency: jest.fn() } as any,
      );
      for (const level of ['warn', 'error'] as const) jest.spyOn((worker as any).logger, level).mockReturnValue(undefined);
      workers.push(worker);
      return worker;
    };
    const unfinished = async () =>
      Number((await db.query(`SELECT count(*) FROM ai_job WHERE stage = 'transcribe' AND status <> 'done'`))[0].count);

    beforeEach(() => {
      notifyUsers = jest.fn();
    });
    afterEach(async () => {
      await Promise.all(workers.splice(0).map((worker) => worker.onModuleDestroy()));
    });

    it('dos copias vacían la cola procesando cada audio una vez y respetando el límite de cada una', async () => {
      const expected: string[] = [];
      for (let i = 0; i < 12; i++) expected.push(await queueAudio());
      const processed: string[] = [];
      const peaks = [0, 0];
      const copies = peaks.map((_, copy) => {
        let active = 0;
        return createWorker(async (audioId) => {
          peaks[copy] = Math.max(peaks[copy], ++active);
          processed.push(audioId);
          await new Promise((resolve) => setTimeout(resolve, 20));
          active--;
          return transcribed;
        });
      });
      copies.forEach((worker) => worker.poll());
      await until(async () => !(await unfinished()));
      expect(processed.sort()).toEqual(expected.sort());
      expect(peaks).toEqual([2, 2]);
    });

    it('falla dos veces y termina bien a la tercera', async () => {
      const id = await queueAudio();
      let calls = 0;
      const worker = createWorker(async () => {
        if (++calls < 3) throw new AiProviderError('429', { retryable: true });
        return transcribed;
      });
      for (let attempt = 1; attempt <= 3; attempt++) {
        worker.poll();
        await until(async () => ['done', 'pending'].includes((await job(id)).status) && (await job(id)).attempts === attempt);
        await db.query(`UPDATE ai_job SET run_after = now()`);
      }
      expect(await job(id)).toMatchObject({ status: 'done', attempts: 3 });
      expect(notifyUsers).not.toHaveBeenCalled();
    });

    it('un error inesperado es definitivo, avisa al autor y no filtra su mensaje', async () => {
      const id = await queueAudio();
      createWorker(async () => {
        throw new TypeError('clave sk-123');
      }).poll();
      await until(() => notifyUsers.mock.calls.length);
      expect(await job(id)).toMatchObject({ status: 'failed', last_error: 'Error interno (TypeError).' });
      expect(notifyUsers).toHaveBeenCalledWith([userId], expect.objectContaining({ type: 'ai_failed', emergencyId }));
    });

    it('una etapa sin quien la atienda espera en la cola', async () => {
      const id = await queueAudio();
      createWorker(async () => transcribed).poll();
      await until(() => job(id, 'extract'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await job(id, 'extract')).status).toBe('pending');
    });

    it('al apagar espera lo que está en curso y no toma más', async () => {
      const first = await queueAudio();
      const second = await queueAudio();
      const worker = createWorker(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return transcribed;
      }, 1);
      worker.poll();
      await until(async () => (await job(first)).status === 'running');
      await worker.onModuleDestroy();
      expect((await job(first)).status).toBe('done');
      expect((await job(second)).status).toBe('pending');
    });

    it('al apagar, lo que no termina a tiempo vuelve a la cola sin gastar un intento', async () => {
      const id = await queueAudio();
      const worker = createWorker(
        (_, signal) =>
          new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelado')))),
      );
      worker.poll();
      await until(async () => (await job(id)).status === 'running');
      await worker.onModuleDestroy();
      expect(await job(id)).toMatchObject({ status: 'pending', attempts: 0, lock_token: null });
      expect((await audio(id)).ai_status).toBe('queued');
    }, 15_000);
  });

  it('la migración se puede deshacer y volver a aplicar', async () => {
    const migration = new AiJobs1795800000000();
    const runner = db.createQueryRunner();
    await migration.down(runner);
    expect((await db.query(`SELECT to_regclass('ai_job') AS t`))[0].t).toBeNull();
    await migration.up(runner);
    await runner.release();
    expect((await db.query(`SELECT to_regclass('ai_job') AS t`))[0].t).toBe('ai_job');
  });
});
