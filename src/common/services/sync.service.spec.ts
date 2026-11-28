import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { SyncErrorCode } from '../dto/sync-batch.dto';
import { SyncService } from './sync.service';

const EMG = '01b9bbf4-41a6-4820-abd4-9df61a2d6356';
const VICTIM = '5b1d9f3e-2a43-4c8e-9a1b-7c6d5e4f3a21';
const F207 = '9c8b7a65-4321-4fed-8cba-987654321012';
const CHARGE = '3d0a79a1-0268-45e7-a9a2-4a007f3bcf41';
const USER = '8f3e2a1b-4c5d-6e7f-8a9b-0c1d2e3f4a5b';

describe('SyncService', () => {
  let service: SyncService;
  const repoMocks = {
    emergency: { findOne: jest.fn(), find: jest.fn(), createQueryBuilder: jest.fn() },
    initialAssessment: { findOne: jest.fn() },
    attend: { findOne: jest.fn(), find: jest.fn() },
    charge: { findOne: jest.fn(), find: jest.fn() },
    emergencyType: { find: jest.fn() },
    healthFacility: { find: jest.fn() },
    equipment: { find: jest.fn() },
    vehicle: { find: jest.fn() },
    resource: { find: jest.fn() },
    action: { find: jest.fn() },
    form207: { find: jest.fn() },
    registration: { find: jest.fn() },
  };

  const serviceMocks = {
    emergency: { findOne: jest.fn(), create: jest.fn(), markArrival: jest.fn() },
    initialAssessment: { create: jest.fn(), update: jest.fn() },
    attend: { create: jest.fn(), update: jest.fn(), release: jest.fn(), assertCanManageAttends: jest.fn() },
    form201: { create: jest.fn(), update: jest.fn(), findByEmergency: jest.fn() },
    form207: { create: jest.fn(), findByEmergency: jest.fn() },
    victim: { create: jest.fn(), update: jest.fn() },
    registration: { create: jest.fn() },
    action: { create: jest.fn(), update: jest.fn() },
    notification: { sendNotification: jest.fn() },
    emergencyAccess: { isManagerOrAbove: jest.fn(), assertMember: jest.fn(), assertCanViewPatients: jest.fn(), assertCommanderOrManager: jest.fn() },
    user: {
      searchDirectory: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue({ id: 'user-1', name: 'Carlos', lastName: 'Rojas' }),
    },
    institution: { find: jest.fn().mockResolvedValue({ name: 'EmergIA', defaultDepartment: null, logoFileName: null }) },
  };

  beforeEach(() => {
    jest.clearAllMocks();

    serviceMocks.emergency.findOne.mockResolvedValue({ id: EMG, state: 'a', code: 'EMG-001' });
    serviceMocks.emergency.create.mockResolvedValue({ id: EMG, code: 'EMG-001', name: 'Incendio' });
    serviceMocks.emergency.markArrival.mockResolvedValue({ id: EMG });
    serviceMocks.initialAssessment.create.mockResolvedValue({ id: 'ia-1' });
    serviceMocks.initialAssessment.update.mockResolvedValue({ id: 'ia-1' });
    serviceMocks.attend.create.mockResolvedValue({ id: 'att-1' });
    serviceMocks.attend.update.mockResolvedValue({ id: 'att-1' });
    serviceMocks.attend.release.mockResolvedValue({ id: 'att-1' });
    serviceMocks.form201.create.mockResolvedValue({ id: 'f201' });
    serviceMocks.form201.update.mockResolvedValue({ id: 'f201' });
    serviceMocks.form207.create.mockResolvedValue({ id: 'f207' });
    serviceMocks.victim.create.mockResolvedValue({ id: 'v' });
    serviceMocks.victim.update.mockResolvedValue({ id: 'v' });
    serviceMocks.registration.create.mockResolvedValue({ id: 'r' });
    serviceMocks.action.create.mockResolvedValue({ id: 'a' });
    serviceMocks.action.update.mockResolvedValue({ id: 'a' });

    repoMocks.emergency.findOne.mockResolvedValue({ id: EMG, state: 'a', code: 'EMG-001' });
    repoMocks.charge.findOne.mockResolvedValue({ id: CHARGE, systemName: 'attack_team' });
    repoMocks.attend.findOne.mockResolvedValue(null);
    repoMocks.initialAssessment.findOne.mockResolvedValue(null);

    service = new SyncService(
      repoMocks.emergency as any,
      repoMocks.initialAssessment as any,
      repoMocks.attend as any,
      repoMocks.charge as any,
      repoMocks.emergencyType as any,
      repoMocks.healthFacility as any,
      repoMocks.equipment as any,
      repoMocks.vehicle as any,
      repoMocks.resource as any,
      repoMocks.action as any,
      repoMocks.form207 as any,
      repoMocks.registration as any,
      serviceMocks.emergency as any,
      serviceMocks.initialAssessment as any,
      serviceMocks.attend as any,
      serviceMocks.form201 as any,
      serviceMocks.form207 as any,
      serviceMocks.victim as any,
      serviceMocks.registration as any,
      serviceMocks.action as any,
      serviceMocks.notification as any,
      serviceMocks.emergencyAccess as any,
      serviceMocks.user as any,
      serviceMocks.institution as any,
    );
  });

  const mocks = serviceMocks;

  let seq = 0;
  const op = (entity: string, action: string, payload: object, emergencyId: string | undefined = EMG, baseUpdatedAt?: string) => ({
    entity,
    action,
    clientGeneratedId: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    emergencyId,
    payload,
    baseUpdatedAt,
  });

  const run = (...operations: object[]) =>
    service.processBatch({ operations } as any, 'user-1', 'basic');

  const actionPayload = { description: 'Llegada al lugar', date: '2026-11-26', hour: '14:30' };
  const registrationPayload = { form207Id: F207, victimId: VICTIM, classification: 'rojo' };

  describe('T4.1 y T4.3: Lote crear emergencia con id del cliente', () => {
    it('crea emergencia y pasa el clientGeneratedId como id', async () => {
      const emgOp = op('emergency', 'create', { name: 'Fuego forestal', date: '2026-11-28', hour: '10:00' }, undefined);
      const [result] = await run(emgOp);

      expect(result.status).toBe('success');
      expect(result.serverId).toBe(EMG);
      expect(serviceMocks.emergency.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Fuego forestal' }),
        'user-1',
        expect.objectContaining({ id: emgOp.clientGeneratedId, clientGeneratedId: emgOp.clientGeneratedId }),
      );
    });

    it('falla dependencias posteriores si la creación de la emergencia falla (DEPENDENCY_FAILED)', async () => {
      serviceMocks.emergency.create.mockRejectedValueOnce(new BadRequestException('Error en alta'));
      const emgOp = op('emergency', 'create', { name: 'Fallo' }, undefined);
      const actionOp = op('action', 'create', actionPayload, emgOp.clientGeneratedId);

      const [r1, r2] = await run(emgOp, actionOp);

      expect(r1.status).toBe('error');
      expect(r2.status).toBe('error');
      expect(r2.error).toBe(SyncErrorCode.DependencyFailed);
      expect(serviceMocks.action.create).not.toHaveBeenCalled();
    });
  });

  describe('T4.4: Lote evaluación inicial y concurrencia', () => {
    it('crea evaluación inicial si no existe', async () => {
      repoMocks.emergency.findOne.mockResolvedValueOnce({ id: EMG, initialAssessment: null });
      const [result] = await run(op('initialAssessment', 'create', { hazard_type: 'Derrame' }));

      expect(result.status).toBe('success');
      expect(serviceMocks.initialAssessment.create).toHaveBeenCalled();
    });

    it('convierte create en update si ya existía con aviso CONCURRENT_EDIT', async () => {
      repoMocks.emergency.findOne.mockResolvedValueOnce({
        id: EMG,
        initialAssessment: { id: 'ia-existente' },
      });
      const [result] = await run(op('initialAssessment', 'create', { hazard_type: 'Gas' }));

      expect(result.status).toBe('success');
      expect(result.warning).toBe('CONCURRENT_EDIT');
      expect(serviceMocks.initialAssessment.update).toHaveBeenCalled();
    });

    it('reenviar el mismo alta no la edita ni avisa CONCURRENT_EDIT', async () => {
      const createOp = op('initialAssessment', 'create', { hazard_type: 'Gas' });
      repoMocks.emergency.findOne.mockResolvedValueOnce({
        id: EMG,
        initialAssessment: { id: createOp.clientGeneratedId, clientGeneratedId: createOp.clientGeneratedId },
      });
      const [result] = await run(createOp);

      expect(result).toMatchObject({ status: 'success', serverId: createOp.clientGeneratedId });
      expect(result.warning).toBeUndefined();
      expect(serviceMocks.initialAssessment.update).not.toHaveBeenCalled();
    });

    it('una edición sobre otra posterior avisa, deja la bitácora y notifica a quien editó', async () => {
      repoMocks.initialAssessment.findOne.mockResolvedValueOnce({
        id: 'ia-1',
        updatedAt: new Date('2026-11-28T15:00:00Z'),
        updatedBy: { id: 'central-1', name: 'Marta', lastName: 'Paz' },
      });
      const [result] = await run(
        op('initialAssessment', 'update', { threats: 'Colapso' }, EMG, '2026-11-28T14:00:00Z'),
      );

      expect(result).toMatchObject({ status: 'success', warning: 'CONCURRENT_EDIT', overwrittenFields: ['threats'] });
      const entry = serviceMocks.action.create.mock.calls[0][0];
      expect(entry.description).toContain('Carlos Rojas');
      expect(entry.description).toContain('Marta Paz');
      expect(entry.hour).toMatch(/^\d{2}:\d{2}$/);
      expect(serviceMocks.notification.sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'central-1', emergencyId: EMG }),
      );
    });

    it('sin edición posterior se aplica sin aviso', async () => {
      repoMocks.initialAssessment.findOne.mockResolvedValueOnce({
        id: 'ia-1',
        updatedAt: new Date('2026-11-28T13:00:00Z'),
      });
      const [result] = await run(
        op('initialAssessment', 'update', { threats: 'Colapso' }, EMG, '2026-11-28T14:00:00Z'),
      );

      expect(result.status).toBe('success');
      expect(result.warning).toBeUndefined();
      expect(serviceMocks.action.create).not.toHaveBeenCalled();
    });
  });

  describe('T4.5: Personal y arribo', () => {
    it('asigna personal por el lote', async () => {
      const [result] = await run(
        op('attend', 'create', { userId: USER, chargeId: CHARGE, date: '2026-11-28', hour: '12:00' }),
      );

      expect(result.status).toBe('success');
      expect(serviceMocks.attend.create).toHaveBeenCalled();
    });

    it('rechaza asignar cargo de Comandante de Incidente por el lote (REQUIRES_CONNECTION)', async () => {
      repoMocks.charge.findOne.mockResolvedValueOnce({ id: CHARGE, systemName: 'incident_commander' });
      const [result] = await run(
        op('attend', 'create', { userId: USER, chargeId: CHARGE, date: '2026-11-28', hour: '12:00' }),
      );

      expect(result.status).toBe('error');
      expect(result.error).toBe(SyncErrorCode.RequiresConnection);
      expect(serviceMocks.attend.create).not.toHaveBeenCalled();
    });

    it('rechaza pasar a alguien al cargo de CI con un cambio de cargo (REQUIRES_CONNECTION)', async () => {
      repoMocks.charge.findOne.mockResolvedValueOnce({ id: CHARGE, systemName: 'incident_commander' });
      const [result] = await run(
        op('attend', 'update', { id: 'att-1', chargeId: CHARGE, changedAt: '2026-11-28T14:00:00.000Z' }),
      );

      expect(result.error).toBe(SyncErrorCode.RequiresConnection);
      expect(serviceMocks.attend.update).not.toHaveBeenCalled();
    });

    it('el cambio de cargo por el lote exige la hora real y la pasa al servicio', async () => {
      const [missing] = await run(op('attend', 'update', { id: 'att-1', chargeId: CHARGE }));
      expect(missing.status).toBe('error');
      expect(serviceMocks.attend.update).not.toHaveBeenCalled();

      const [ok] = await run(
        op('attend', 'update', { id: 'att-1', chargeId: CHARGE, changedAt: '2026-11-28T14:00:00.000Z' }),
      );
      expect(ok.status).toBe('success');
      expect(serviceMocks.attend.update.mock.calls[0][1]).toMatchObject({ changedAt: '2026-11-28T14:00:00.000Z' });
    });

    it('la liberación por el lote exige la hora real', async () => {
      const [result] = await run(op('attend', 'release', { id: 'att-1' }));

      expect(result.status).toBe('error');
      expect(serviceMocks.attend.release).not.toHaveBeenCalled();
    });

    it('reenviar una asignación no revierte un cambio de cargo posterior', async () => {
      const createOp = op('attend', 'create', { userId: USER, chargeId: CHARGE, date: '2026-11-28', hour: '12:00' });
      repoMocks.attend.findOne.mockResolvedValueOnce({ id: createOp.clientGeneratedId, clientGeneratedId: createOp.clientGeneratedId });
      const [result] = await run(createOp);

      expect(result).toMatchObject({ status: 'success', serverId: createOp.clientGeneratedId });
      expect(result.warning).toBeUndefined();
      expect(serviceMocks.attend.update).not.toHaveBeenCalled();
      expect(serviceMocks.attend.create).not.toHaveBeenCalled();
    });

    it('reenviar el mismo arribo no avisa CONCURRENT_EDIT', async () => {
      serviceMocks.emergency.findOne.mockResolvedValue({
        id: EMG, state: 'a', code: 'EMG-001', firstArrivalAt: '2026-11-28T10:00:00.000Z',
      });
      const [result] = await run(op('emergency', 'arrival', { arrivedAt: '2026-11-28T10:00:00.000Z' }));

      expect(result.status).toBe('success');
      expect(result.warning).toBeUndefined();
      expect(serviceMocks.emergency.markArrival).not.toHaveBeenCalled();
    });

    it('libera personal por el lote', async () => {
      const [result] = await run(op('attend', 'release', { id: 'att-1', releasedAt: '2026-11-28T14:00:00.000Z' }));

      expect(result.status).toBe('success');
      expect(serviceMocks.attend.release).toHaveBeenCalled();
    });

    it('marca arribo y conserva el más temprano si ya existía uno anterior', async () => {
      serviceMocks.emergency.findOne.mockResolvedValue({
        id: EMG,
        state: 'a',
        code: 'EMG-001',
        firstArrivalAt: '2026-11-28T10:00:00.000Z',
      });
      // Llega un arribo posterior (11:00)
      const [result] = await run(op('emergency', 'arrival', { arrivedAt: '2026-11-28T11:00:00.000Z' }));

      expect(result.status).toBe('success');
      expect(result.warning).toBe('CONCURRENT_EDIT');
      expect(serviceMocks.emergency.markArrival).not.toHaveBeenCalled();
    });
  });

  describe('Operaciones existentes y validación', () => {
    it('pasa userId y userRole a servicios que validan permisos', async () => {
      const results = await run(
        op('form201', 'create', {}),
        op('form201', 'update', { id: 'f201' }),
        op('form207', 'create', {}),
        op('victim', 'update', { id: 'v' }),
        op('registration', 'create', registrationPayload),
        op('action', 'create', actionPayload),
      );

      expect(results.every((r) => r.status === 'success')).toBe(true);
    });

    it('rechaza un payload inválido con VALIDATION_ERROR y continúa', async () => {
      const results = await run(
        op('registration', 'create', { ...registrationPayload, classification: 'azul' }),
        op('action', 'create', actionPayload),
      );

      expect(results[0]).toMatchObject({ status: 'error', error: SyncErrorCode.ValidationError });
      expect(results[1].status).toBe('success');
    });

    it('informa conflicto si la emergencia está cerrada', async () => {
      serviceMocks.emergency.findOne.mockResolvedValueOnce({ id: EMG, state: 'f', code: 'EMG-007' });
      const [result] = await run(op('action', 'create', actionPayload));

      expect(result).toMatchObject({ status: 'conflict', error: SyncErrorCode.EmergencyClosed });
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

  describe('T4.6: Descargas offline', () => {
    it('getCatalogs devuelve serverTime y las listas de catálogos', async () => {
      repoMocks.charge.find.mockResolvedValueOnce([{ id: 'c1', name: 'Comandante', isDeleted: false }]);
      repoMocks.emergencyType.find.mockResolvedValueOnce([{ id: 't1', name: 'Incendio', isDeleted: false }]);
      repoMocks.healthFacility.find.mockResolvedValueOnce([]);
      repoMocks.equipment.find.mockResolvedValueOnce([]);
      repoMocks.vehicle.find.mockResolvedValueOnce([]);

      const catalogs = await service.getCatalogs();

      expect(catalogs.serverTime).toBeTruthy();
      expect(catalogs.charges).toHaveLength(1);
      expect(catalogs.emergencyTypes).toHaveLength(1);
      expect(catalogs.departments).toHaveLength(9);
      expect(catalogs.institution.name).toBe('EmergIA');
    });

    it('getEmergencyBundle verifica pertenencia y devuelve el paquete de datos', async () => {
      repoMocks.emergency.findOne.mockResolvedValueOnce({
        id: EMG,
        code: 'EMG-001',
        name: 'Incendio',
        state: 'p',
        isDeleted: false,
      });
      repoMocks.attend.find.mockResolvedValueOnce([]);
      serviceMocks.form201.findByEmergency.mockResolvedValueOnce([]);
      repoMocks.form207.find.mockResolvedValueOnce([]);
      repoMocks.action.find.mockResolvedValueOnce([]);
      repoMocks.resource.find.mockResolvedValueOnce([]);

      const bundle = await service.getEmergencyBundle(EMG, 'user-1', 'basic');

      expect(serviceMocks.emergencyAccess.assertMember).toHaveBeenCalledWith(EMG, 'user-1', 'basic', expect.anything());
      expect(bundle.emergency.id).toBe(EMG);
      expect(bundle.serverTime).toBeTruthy();
    });

    it('incluye víctimas y triage, y con since solo lo nuevo', async () => {
      const old = new Date('2026-11-28T10:00:00Z');
      const recent = new Date('2026-11-28T12:00:00Z');
      repoMocks.emergency.findOne.mockResolvedValue({ id: EMG, state: 'a', isDeleted: false });
      repoMocks.attend.find.mockResolvedValue([]);
      serviceMocks.form201.findByEmergency.mockResolvedValue([]);
      repoMocks.form207.find.mockResolvedValue([
        { id: F207, updatedAt: old, isDeleted: false, user: { id: 'u', name: 'Ana', email: 'x@y', role: 'basic' } },
      ]);
      repoMocks.registration.find.mockResolvedValue([
        { id: 'r-old', createdAt: old, victim: { id: 'v-old', updatedAt: old, isDeleted: false }, form207: { id: F207 } },
        { id: 'r-new', createdAt: recent, victim: { id: 'v-new', updatedAt: recent, isDeleted: false }, form207: { id: F207 } },
      ]);
      repoMocks.action.find.mockResolvedValue([]);
      repoMocks.resource.find.mockResolvedValue([]);

      const full = await service.getEmergencyBundle(EMG, 'user-1', 'basic');
      expect(full.victims.map((v) => v.id)).toEqual(['v-old', 'v-new']);
      expect(full.registrations[0]).toMatchObject({ id: 'r-old', victimId: 'v-old', form207Id: F207 });
      expect(full.form207s[0].user).toEqual({ id: 'u', name: 'Ana', lastName: undefined, grade: undefined });

      const delta = await service.getEmergencyBundle(EMG, 'user-1', 'basic', '2026-11-28T11:00:00Z');
      expect(delta.victims.map((v) => v.id)).toEqual(['v-new']);
      expect(delta.registrations.map((r) => r.id)).toEqual(['r-new']);
      expect(delta.form207s).toHaveLength(0);
    });

    it('sin permiso para ver pacientes no envía planillas, triage ni víctimas', async () => {
      repoMocks.emergency.findOne.mockResolvedValueOnce({ id: EMG, state: 'a', isDeleted: false });
      repoMocks.attend.find.mockResolvedValueOnce([]);
      serviceMocks.form201.findByEmergency.mockResolvedValueOnce([]);
      serviceMocks.emergencyAccess.assertCanViewPatients.mockRejectedValueOnce(new ForbiddenException());
      repoMocks.action.find.mockResolvedValueOnce([]);
      repoMocks.resource.find.mockResolvedValueOnce([]);

      const bundle = await service.getEmergencyBundle(EMG, 'user-1', 'basic');

      expect(repoMocks.form207.find).not.toHaveBeenCalled();
      expect(bundle.form207s).toEqual([]);
      expect(bundle.victims).toEqual([]);
    });
  });
});
