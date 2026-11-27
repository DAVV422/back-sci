import { BadRequestException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { SyncErrorCode } from '../dto/sync-batch.dto';
import { SyncService } from './sync.service';

const EMG = '01b9bbf4-41a6-4820-abd4-9df61a2d6356';
const VICTIM = '5b1d9f3e-2a43-4c8e-9a1b-7c6d5e4f3a21';
const F207 = '9c8b7a65-4321-4fed-8cba-987654321012';

describe('SyncService', () => {
  let service: SyncService;
  const mocks = {
    emergency: { findOne: jest.fn() },
    form201: { create: jest.fn(), update: jest.fn() },
    form207: { create: jest.fn() },
    victim: { create: jest.fn(), update: jest.fn() },
    registration: { create: jest.fn() },
    action: { create: jest.fn(), update: jest.fn() },
    notification: { sendNotification: jest.fn() },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mocks.emergency.findOne.mockResolvedValue({ id: EMG, state: 'a', code: 'EMG-001' });
    mocks.form201.create.mockResolvedValue({ id: 'f201' });
    mocks.form201.update.mockResolvedValue({ id: 'f201' });
    mocks.form207.create.mockResolvedValue({ id: 'f207' });
    mocks.victim.create.mockResolvedValue({ id: 'v' });
    mocks.victim.update.mockResolvedValue({ id: 'v' });
    mocks.registration.create.mockResolvedValue({ id: 'r' });
    mocks.action.create.mockResolvedValue({ id: 'a' });
    mocks.action.update.mockResolvedValue({ id: 'a' });
    service = new SyncService(
      mocks.emergency as any,
      mocks.form201 as any,
      mocks.form207 as any,
      mocks.victim as any,
      mocks.registration as any,
      mocks.action as any,
      mocks.notification as any,
    );
  });

  let seq = 0;
  const op = (entity: string, action: string, payload: object, emergencyId: string | undefined = EMG) => ({
    entity,
    action,
    clientGeneratedId: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    emergencyId,
    payload,
  });
  const run = (...operations: object[]) =>
    service.processBatch({ operations } as any, 'user-1', 'basic');

  const actionPayload = { description: 'Llegada al lugar', date: '2026-11-26', hour: '14:30' };
  const registrationPayload = { form207Id: F207, victimId: VICTIM, classification: 'rojo' };

  describe('propagación de usuario y rol (P0)', () => {
    it('pasa userId y userRole a cada servicio que valida permisos tácticos', async () => {
      const results = await run(
        op('form201', 'create', {}),
        op('form201', 'update', { id: 'f201' }),
        op('form207', 'create', {}),
        op('victim', 'update', { id: 'v' }),
        op('registration', 'create', registrationPayload),
        op('action', 'create', actionPayload),
        op('action', 'update', { id: 'a', ...actionPayload }),
      );

      expect(results.every((r) => r.status === 'success')).toBe(true);
      expect(mocks.form201.create).toHaveBeenCalledWith(EMG, expect.anything(), 'user-1', 'basic');
      expect(mocks.form201.update).toHaveBeenCalledWith('f201', expect.anything(), 'user-1', 'basic');
      expect(mocks.form207.create).toHaveBeenCalledWith(EMG, expect.anything(), 'user-1', 'basic');
      expect(mocks.victim.update).toHaveBeenCalledWith('v', expect.anything(), 'user-1', 'basic');
      expect(mocks.registration.create).toHaveBeenCalledWith(F207, expect.anything(), 'user-1', 'basic');
      expect(mocks.action.create).toHaveBeenCalledWith(expect.anything(), 'user-1', 'basic');
      expect(mocks.action.update).toHaveBeenCalledWith('a', expect.anything(), 'user-1', 'basic');
    });
  });

  describe('T2.1: validación del payload con los DTO de la web', () => {
    it('descarta las propiedades que el DTO no declara (isDeleted, id, createdAt)', async () => {
      const [result] = await run(
        op('victim', 'create', { identifier: 'NN-001', isDeleted: true, createdAt: '2020-01-01', role: 'suadmin' }, undefined),
      );

      expect(result.status).toBe('success');
      const dto = mocks.victim.create.mock.calls[0][0];
      expect(dto.identifier).toBe('NN-001');
      expect(dto).not.toHaveProperty('isDeleted');
      expect(dto).not.toHaveProperty('createdAt');
      expect(dto).not.toHaveProperty('role');
    });

    it('no deja pasar campos de la entidad en las ediciones del 201', async () => {
      await run(op('form201', 'update', { id: 'f201', isFinalized: true, isDeleted: true, emergency: 'otra' }));

      const dto = mocks.form201.update.mock.calls[0][1];
      expect(dto).not.toHaveProperty('isFinalized');
      expect(dto).not.toHaveProperty('isDeleted');
      expect(dto).not.toHaveProperty('emergency');
      expect(dto).not.toHaveProperty('id');
    });

    it('rechaza un payload inválido con VALIDATION_ERROR y sigue con el resto del lote', async () => {
      const results = await run(
        op('registration', 'create', { ...registrationPayload, classification: 'azul' }),
        op('action', 'create', actionPayload),
      );

      expect(results[0]).toMatchObject({ status: 'error', error: SyncErrorCode.ValidationError });
      expect(results[0].details?.join(' ')).toContain('classification');
      expect(mocks.registration.create).not.toHaveBeenCalled();
      expect(results[1].status).toBe('success');
    });

    it('rechaza tipos incorrectos (edad como texto no numérico)', async () => {
      const [result] = await run(op('victim', 'create', { ageEstimated: 'treinta' }, undefined));

      expect(result).toMatchObject({ status: 'error', error: SyncErrorCode.ValidationError });
      expect(mocks.victim.create).not.toHaveBeenCalled();
    });

    it('completa el clientGeneratedId de la operación en las altas (idempotencia)', async () => {
      const operation = op('victim', 'create', { identifier: 'NN-002' }, undefined);
      await run(operation);

      expect(mocks.victim.create.mock.calls[0][0].clientGeneratedId).toBe(operation.clientGeneratedId);
    });

    it('asocia la bitácora a la emergencia de la operación', async () => {
      await run(op('action', 'create', actionPayload));

      const dto = mocks.action.create.mock.calls[0][0];
      expect(dto.emergency).toBe(EMG);
      expect(dto.description).toBe('Llegada al lugar');
    });
  });

  describe('T2.2: nunca informa éxito sin haber guardado', () => {
    it('responde UNSUPPORTED_OPERATION a una combinación sin implementar (form207/update)', async () => {
      const [result] = await run(op('form207', 'update', { id: 'f207' }));

      expect(result).toMatchObject({ status: 'error', error: SyncErrorCode.UnsupportedOperation });
    });

    it('responde UNSUPPORTED_OPERATION a registration/update', async () => {
      const [result] = await run(op('registration', 'update', { id: 'r' }));

      expect(result).toMatchObject({ status: 'error', error: SyncErrorCode.UnsupportedOperation });
      expect(mocks.registration.create).not.toHaveBeenCalled();
    });

    it('responde MISSING_ID a una edición sin id', async () => {
      const [result] = await run(op('victim', 'update', { identifier: 'NN-003' }, undefined));

      expect(result).toMatchObject({ status: 'error', error: SyncErrorCode.MissingId });
      expect(mocks.victim.update).not.toHaveBeenCalled();
    });

    it('no informa éxito si el servicio no devuelve el registro', async () => {
      mocks.form207.create.mockResolvedValueOnce(undefined);
      const [result] = await run(op('form207', 'create', {}));

      expect(result.status).toBe('error');
      expect(result.error).toBe(SyncErrorCode.OperationFailed);
      expect(result.serverId).toBeUndefined();
    });

    it('ningún resultado success sale sin serverId', async () => {
      const results = await run(
        op('form201', 'create', {}),
        op('form207', 'update', {}),
        op('victim', 'update', {}),
      );

      for (const r of results.filter((x) => x.status === 'success')) expect(r.serverId).toBeTruthy();
    });

    it('responde EMERGENCY_NOT_FOUND y no ejecuta si la emergencia no existe', async () => {
      mocks.emergency.findOne.mockRejectedValueOnce(new NotFoundException('Emergencia no encontrada.'));
      const [result] = await run(op('form201', 'create', {}));

      expect(result).toMatchObject({ status: 'error', error: SyncErrorCode.EmergencyNotFound });
      expect(mocks.form201.create).not.toHaveBeenCalled();
    });

    it('responde EMERGENCY_CHECK_FAILED si no se pudo leer la emergencia (antes seguía como abierta)', async () => {
      mocks.emergency.findOne.mockRejectedValueOnce(new InternalServerErrorException('db caída'));
      const [result] = await run(op('form201', 'create', {}));

      expect(result).toMatchObject({ status: 'error', error: SyncErrorCode.EmergencyCheckFailed });
      expect(mocks.form201.create).not.toHaveBeenCalled();
    });

    it('informa conflicto y notifica si la emergencia está cerrada', async () => {
      mocks.emergency.findOne.mockResolvedValueOnce({ id: EMG, state: 'f', code: 'EMG-007' });
      const [result] = await run(op('action', 'create', actionPayload));

      expect(result).toMatchObject({ status: 'conflict', error: SyncErrorCode.EmergencyClosed });
      expect(mocks.notification.sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', type: 'sync_conflict' }),
      );
      expect(mocks.action.create).not.toHaveBeenCalled();
    });

    it('devuelve el motivo del servicio cuando rechaza la operación', async () => {
      mocks.registration.create.mockRejectedValueOnce(
        new BadRequestException('Solo el EACV, el LUMED o el CI pueden registrar pacientes.'),
      );
      const [result] = await run(op('registration', 'create', registrationPayload));

      expect(result).toMatchObject({ status: 'error', error: SyncErrorCode.OperationFailed });
      expect(result.details).toEqual(['Solo el EACV, el LUMED o el CI pueden registrar pacientes.']);
    });
  });
});
