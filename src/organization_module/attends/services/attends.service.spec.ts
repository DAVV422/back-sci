import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { AttendService } from './attends.service';
import { AttendEntity } from '../entities/attends.entity';
import { OrganizationChangeEntity } from '../entities/organization-change.entity';
import { NotificationService } from '../../../notification/services/notification.service';
import { EmergencyService } from '../../../organization_module/emergency/services/emergency.service';
import { UserService } from '../../../user/services/user.service';
import { ChargeService } from '../../../sci_module/charges/services/charge.service';
import { EmergencyStatus } from '../../../organization_module/emergency/enums/emergency-status.enum';

describe('AttendService', () => {
  const mockNotifications = { notifyUsers: jest.fn() };
  const mockHistoryRepo = { find: jest.fn().mockResolvedValue([{ id: 'h1', changeType: 'assigned' }]) };
  let service: AttendService;
  let mockEmergencyService: any;
  let mockAttendRepo: any;
  let mockChargeService: any;
  let mockTx: any;

  beforeEach(async () => {
    // Liberar y anular escriben el attend y la bitácora en una transacción.
    mockTx = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      create: jest.fn((_entity: any, data: any) => data),
      save: jest.fn(async (data: any) => data),
    };
    mockEmergencyService = {
      findOne: jest.fn(),
      assertEditable: jest.fn(),
    };
    mockChargeService = {
      findOne: jest.fn().mockResolvedValue({ id: 'charge-1' }),
    };
    mockAttendRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'att-1',
        user: { id: 'user-1' },
        charge: { id: 'charge-1' },
      }),
      create: jest.fn((data: any) => ({ ...data })),
      save: jest.fn(async (data: any) => ({ id: 'att-1', ...data })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      find: jest.fn(),
      manager: { transaction: jest.fn(async (work: any) => work(mockTx)) },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AttendService,
        { provide: getRepositoryToken(AttendEntity), useValue: mockAttendRepo },
        { provide: getRepositoryToken(OrganizationChangeEntity), useValue: mockHistoryRepo },
        {
          provide: UserService,
          useValue: { findOne: jest.fn().mockResolvedValue({ id: 'user-1' }) },
        },
        { provide: EmergencyService, useValue: mockEmergencyService },
        { provide: ChargeService, useValue: mockChargeService },
        { provide: NotificationService, useValue: mockNotifications },
      ],
    }).compile();

    service = module.get<AttendService>(AttendService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create - bloqueo de edición (F1-011)', () => {
    const dto = {
      user: 'user-1',
      emergency: 'emg-1',
      charge: 'charge-1',
      check_in_time: '08:00',
    } as any;

    it('lanza BadRequestException al crear asistencia para emergencia finalizada', async () => {
      mockEmergencyService.findOne.mockResolvedValue({
        id: 'emg-1',
        state: EmergencyStatus.Finished,
      });
      mockEmergencyService.assertEditable.mockImplementation(() => {
        throw new BadRequestException(
          'La emergencia está finalizada. No se permiten ediciones.',
        );
      });

      await expect(service.create(dto)).rejects.toThrow(
        'La emergencia está finalizada. No se permiten ediciones.',
      );
      expect(mockAttendRepo.save).not.toHaveBeenCalled();
    });

    it('permite crear asistencia para emergencia activa', async () => {
      mockEmergencyService.findOne.mockResolvedValue({
        id: 'emg-1',
        state: EmergencyStatus.Active,
      });
      mockEmergencyService.assertEditable.mockReturnValue(undefined);

      const result = await service.create(dto);

      expect(mockAttendRepo.save).toHaveBeenCalled();
      expect(result.id).toBe('att-1');
    });

    it('avisa a la persona asignada (no a quien la asignó)', async () => {
      mockEmergencyService.findOne.mockResolvedValue({ id: 'emg-1', code: 'EMG-001', name: 'Incendio', state: EmergencyStatus.Active });
      mockEmergencyService.assertEditable.mockReturnValue(undefined);
      mockChargeService.findOne.mockResolvedValue({ id: 'charge-1', name: 'Líder de la Unidad Médica' });

      await service.create(dto, 'ci-1', 'basic');

      expect(mockNotifications.notifyUsers).toHaveBeenCalledWith(
        ['user-1'],
        expect.objectContaining({ type: 'assignment', emergencyId: 'emg-1', message: expect.stringContaining('Líder de la Unidad Médica') }),
        'ci-1',
      );
    });
  });

  describe('create - unicidad de CI activo (F1-014)', () => {
    const ciDto = {
      user: 'user-1',
      emergency: 'emg-1',
      charge: 'ci-charge',
      check_in_time: '08:00',
    } as any;

    beforeEach(() => {
      mockEmergencyService.findOne.mockResolvedValue({
        id: 'emg-1',
        state: EmergencyStatus.Active,
      });
      mockEmergencyService.assertEditable.mockReturnValue(undefined);
      mockChargeService.findOne.mockResolvedValue({
        id: 'ci-charge',
        systemName: 'incident_commander',
      });
    });

    it('rechaza un segundo CI activo para la misma emergencia (AC2)', async () => {
      mockAttendRepo.findOne.mockImplementation((opts: any) => {
        if (opts?.relations)
          return Promise.resolve({ id: 'att-1', isActive: true });
        return Promise.resolve({ id: 'att-ci-1', isActive: true });
      });

      await expect(service.create(ciDto)).rejects.toThrow(ConflictException);
      expect(mockAttendRepo.save).not.toHaveBeenCalled();
    });

    it('permite asignar CI cuando no hay uno activo y persiste chargeSystemName', async () => {
      mockAttendRepo.findOne.mockImplementation((opts: any) => {
        if (opts?.relations)
          return Promise.resolve({
            id: 'att-1',
            isActive: true,
            chargeSystemName: 'incident_commander',
          });
        return Promise.resolve(null);
      });

      const result = await service.create(ciDto);

      expect(mockAttendRepo.save).toHaveBeenCalled();
      expect(mockAttendRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          chargeSystemName: 'incident_commander',
          isActive: true,
        }),
      );
      expect(result.id).toBe('att-1');
    });

    it('permite asignar nuevo CI si el anterior fue desactivado (AC4)', async () => {
      mockAttendRepo.findOne.mockImplementation((opts: any) => {
        if (opts?.relations)
          return Promise.resolve({
            id: 'att-2',
            is_active: true,
            charge_system_name: 'incident_commander',
          });
        return Promise.resolve(null);
      });

      const result = await service.create(ciDto);

      expect(mockAttendRepo.save).toHaveBeenCalled();
      expect(result.id).toBe('att-2');
    });

    it('convierte el error 23505 en ConflictException (carrera)', async () => {
      mockAttendRepo.findOne.mockImplementation((opts: any) => {
        if (opts?.relations)
          return Promise.resolve({ id: 'att-1', is_active: true });
        return Promise.resolve(null);
      });
      mockAttendRepo.save.mockRejectedValue({ code: '23505' });

      await expect(service.create(ciDto)).rejects.toThrow(ConflictException);
    });

    it('no restringe attends con cargo distinto a CI (AC1)', async () => {
      mockChargeService.findOne.mockResolvedValue({
        id: 'charge-ops',
        system_name: 'chief_of_operations',
      });
      mockAttendRepo.findOne.mockImplementation((opts: any) => {
        if (opts?.relations) return Promise.resolve({ id: 'att-1' });
        return Promise.resolve(null);
      });

      const result = await service.create({
        ...ciDto,
        charge: 'charge-ops',
      });

      expect(mockAttendRepo.save).toHaveBeenCalled();
      expect(result.id).toBe('att-1');
    });
  });

  describe('update - cambio de cargo (F1-018)', () => {
    const baseAttend = {
      id: 'att-1',
      emergency: { id: 'emg-1', state: EmergencyStatus.Active },
      charge: { id: 'charge-1' },
    };

    beforeEach(() => {
      mockEmergencyService.assertEditable.mockReturnValue(undefined);
    });

    it('actualiza el cargo asignado y su charge_system_name (AC4)', async () => {
      mockAttendRepo.findOne.mockResolvedValue({
        ...baseAttend,
        emergency: { id: 'emg-1', state: EmergencyStatus.Active },
      });
      mockChargeService.findOne.mockResolvedValue({
        id: 'charge-2',
        systemName: 'safety_officer',
      });
      mockAttendRepo.update.mockResolvedValue({ affected: 1 });

      await service.update('att-1', { chargeId: 'charge-2' } as any);

      expect(mockAttendRepo.update).toHaveBeenCalledWith('att-1', {
        charge: { id: 'charge-2' },
        chargeSystemName: 'safety_officer',
        // En línea no hay hora del cliente: el trigger usa now() (T4.5).
        chargeChangedAt: null,
      });
    });

    it('guarda la hora real del cambio y rechaza una anterior a la asignación (T4.5)', async () => {
      mockAttendRepo.findOne.mockResolvedValue({
        ...baseAttend,
        occurredAt: new Date('2026-11-28T12:00:00Z'),
      });
      mockChargeService.findOne.mockResolvedValue({ id: 'charge-2', systemName: 'safety_officer' });
      mockAttendRepo.update.mockResolvedValue({ affected: 1 });

      await service.update('att-1', { chargeId: 'charge-2', changedAt: '2026-11-28T13:30:00Z' });
      expect(mockAttendRepo.update).toHaveBeenCalledWith(
        'att-1',
        expect.objectContaining({ chargeChangedAt: new Date('2026-11-28T13:30:00Z') }),
      );

      mockAttendRepo.update.mockClear();
      await expect(
        service.update('att-1', { chargeId: 'charge-2', changedAt: '2026-11-28T11:00:00Z' }),
      ).rejects.toThrow('anterior a la asignación');
      expect(mockAttendRepo.update).not.toHaveBeenCalled();
    });

    it('rechaza asignar CI si ya existe otro activo en la emergencia (F1-014)', async () => {
      mockAttendRepo.findOne.mockResolvedValueOnce({ ...baseAttend });
      mockChargeService.findOne.mockResolvedValue({
        id: 'ci-charge',
        systemName: 'incident_commander',
      });
      mockAttendRepo.findOne.mockResolvedValue({
        id: 'att-ci-2',
        isActive: true,
      });

      await expect(
        service.update('att-1', { chargeId: 'ci-charge' } as any),
      ).rejects.toThrow(ConflictException);
      expect(mockAttendRepo.update).not.toHaveBeenCalled();
    });

    it('permite asignar CI cuando el activo existente es el mismo attend', async () => {
      mockAttendRepo.findOne.mockResolvedValueOnce({ ...baseAttend });
      mockChargeService.findOne.mockResolvedValue({
        id: 'ci-charge',
        systemName: 'incident_commander',
      });
      mockAttendRepo.findOne.mockResolvedValue({
        id: 'att-1',
        is_active: true,
      });
      mockAttendRepo.update.mockResolvedValue({ affected: 1 });

      const result = await service.update('att-1', {
        chargeId: 'ci-charge',
      } as any);

      expect(mockAttendRepo.update).toHaveBeenCalled();
      expect(result.id).toBe('att-1');
    });

    it('bloquea el cambio de cargo en emergencia finalizada (F1-011)', async () => {
      mockAttendRepo.findOne.mockResolvedValue({
        ...baseAttend,
        emergency: { id: 'emg-1', state: EmergencyStatus.Finished },
      });
      mockEmergencyService.assertEditable.mockImplementation(() => {
        throw new BadRequestException(
          'La emergencia está finalizada. No se permiten ediciones.',
        );
      });

      await expect(
        service.update('att-1', { chargeId: 'charge-2' } as any),
      ).rejects.toThrow(
        'La emergencia está finalizada. No se permiten ediciones.',
      );
      expect(mockAttendRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('delete - bloqueo de edición (F1-011)', () => {
    it('lanza BadRequestException al eliminar asistencia de emergencia finalizada', async () => {
      mockAttendRepo.findOne.mockResolvedValue({
        id: 'att-1',
        emergency: { id: 'emg-1', state: EmergencyStatus.Finished },
      });
      mockEmergencyService.assertEditable.mockImplementation(() => {
        throw new BadRequestException(
          'La emergencia está finalizada. No se permiten ediciones.',
        );
      });

      await expect(service.delete('att-1')).rejects.toThrow(
        'La emergencia está finalizada. No se permiten ediciones.',
      );
      expect(mockTx.update).not.toHaveBeenCalled();
    });

    it('permite eliminar asistencia de emergencia activa', async () => {
      mockAttendRepo.findOne.mockResolvedValue({
        id: 'att-1',
        emergency: { id: 'emg-1', state: EmergencyStatus.Active },
      });
      mockEmergencyService.assertEditable.mockReturnValue(undefined);

      const result = await service.delete('att-1');

      expect(mockTx.update).toHaveBeenCalledWith(AttendEntity, 'att-1', { isDeleted: true });
      expect(result.success).toBe(true);
    });

    it('anular deja en la bitácora que fue una asignación anulada (T1.7)', async () => {
      mockAttendRepo.findOne.mockResolvedValue({
        id: 'att-1',
        user: { id: 'u-2', name: 'Ana', lastName: 'Rojas' },
        charge: { name: 'Equipo de Ataque' },
        emergency: { id: 'emg-1', state: EmergencyStatus.Active },
      });

      await service.delete('att-1', 'ci-1', 'manager');

      expect(mockTx.save).toHaveBeenCalledWith(
        expect.objectContaining({
          description: 'Asignación anulada: Ana Rojas (Equipo de Ataque)',
          user: { id: 'ci-1' },
          emergency: { id: 'emg-1' },
        }),
      );
    });
  });

  describe('release - liberar distinto de anular (T1.7)', () => {
    const member = (overrides: object = {}) => ({
      id: 'att-1',
      isActive: true,
      chargeSystemName: 'attack_team',
      occurredAt: new Date('2026-11-27T10:00:00Z'),
      user: { id: 'u-2', name: 'Ana', lastName: 'Rojas' },
      charge: { name: 'Equipo de Ataque' },
      emergency: { id: 'emg-1', state: EmergencyStatus.Active },
      ...overrides,
    });

    beforeEach(() => {
      jest.useFakeTimers({ now: new Date('2026-11-27T18:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
      mockEmergencyService.assertEditable.mockReturnValue(undefined);
    });
    afterEach(() => jest.useRealTimers());

    it('desactiva la asignación (sin borrarla) con la hora enviada y escribe la bitácora', async () => {
      mockAttendRepo.findOne.mockResolvedValue(member());

      await service.release('att-1', { releasedAt: '2026-11-27T17:30:00Z' }, 'ci-1', 'manager');

      expect(mockTx.update).toHaveBeenCalledWith(AttendEntity, 'att-1', {
        isActive: false,
        releasedAt: new Date('2026-11-27T17:30:00Z'),
      });
      expect(mockTx.update).not.toHaveBeenCalledWith(AttendEntity, 'att-1', expect.objectContaining({ isDeleted: true }));
      expect(mockTx.save).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'Liberado: Ana Rojas (Equipo de Ataque)', user: { id: 'ci-1' } }),
      );
    });

    it('sin hora, usa la del servidor', async () => {
      mockAttendRepo.findOne.mockResolvedValue(member());

      await service.release('att-1', {}, 'ci-1', 'manager');

      expect(mockTx.update).toHaveBeenCalledWith(AttendEntity, 'att-1', {
        isActive: false,
        releasedAt: new Date('2026-11-27T18:00:00Z'),
      });
    });

    it('no libera al CI activo: se reemplaza con el traspaso de mando', async () => {
      mockAttendRepo.findOne.mockResolvedValue(member({ chargeSystemName: 'incident_commander' }));

      await expect(service.release('att-1', {}, 'ci-1', 'manager')).rejects.toThrow('traspaso de mando');
      expect(mockTx.update).not.toHaveBeenCalled();
    });

    it('rechaza liberar a alguien ya liberado', async () => {
      mockAttendRepo.findOne.mockResolvedValue(member({ isActive: false }));

      await expect(service.release('att-1', {}, 'ci-1', 'manager')).rejects.toThrow('ya fue liberada');
    });

    it('rechaza una hora anterior a la asignación', async () => {
      mockAttendRepo.findOne.mockResolvedValue(member());

      await expect(
        service.release('att-1', { releasedAt: '2026-11-27T09:00:00Z' }, 'ci-1', 'manager'),
      ).rejects.toThrow('anterior a la asignación');
      expect(mockTx.update).not.toHaveBeenCalled();
    });

    it('rechaza una hora en el futuro (más allá de la tolerancia de reloj)', async () => {
      mockAttendRepo.findOne.mockResolvedValue(member());

      await expect(
        service.release('att-1', { releasedAt: '2026-11-27T18:30:00Z' }, 'ci-1', 'manager'),
      ).rejects.toThrow('futuro');
    });

    it('no permite liberar con la emergencia cerrada', async () => {
      mockAttendRepo.findOne.mockResolvedValue(member({ emergency: { id: 'emg-1', state: EmergencyStatus.Finished } }));
      mockEmergencyService.assertEditable.mockImplementation(() => {
        throw new BadRequestException('La emergencia está finalizada. No se permiten ediciones.');
      });

      await expect(service.release('att-1', {}, 'ci-1', 'manager')).rejects.toThrow('finalizada');
      expect(mockTx.update).not.toHaveBeenCalled();
    });
  });

  it('historial de la organización (casilla 14): en orden cronológico', async () => {
    await expect(service.findOrganizationHistory('emg-1')).resolves.toEqual([{ id: 'h1', changeType: 'assigned' }]);
    expect(mockHistoryRepo.find).toHaveBeenCalledWith({
      where: { emergency: { id: 'emg-1' } },
      order: { occurredAt: 'ASC', createdAt: 'ASC' },
    });
  });
});
