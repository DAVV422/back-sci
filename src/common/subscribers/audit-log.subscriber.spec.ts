import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { AuditLogSubscriber, changedFields, redactSensitive } from './audit-log.subscriber';
import { AuditLogService } from '../services/audit-log.service';
import { AuditLogEntity } from '../entities/audit-log.entity';
import { auditContextStorage } from '../utils/audit-context.util';

describe('AuditLogSubscriber', () => {
  let subscriber: AuditLogSubscriber;
  let mockAuditService: any;
  let mockDataSource: any;

  beforeEach(async () => {
    mockAuditService = { log: jest.fn().mockResolvedValue(undefined) };
    mockDataSource = { subscribers: [] };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuditLogSubscriber,
        { provide: DataSource, useValue: mockDataSource },
        { provide: AuditLogService, useValue: mockAuditService },
      ],
    }).compile();

    subscriber = module.get<AuditLogSubscriber>(AuditLogSubscriber);
  });

  it('should be defined', () => {
    expect(subscriber).toBeDefined();
  });

  it('se registra en el DataSource al iniciar la app', async () => {
    await subscriber.onApplicationBootstrap();
    expect(mockDataSource.subscribers).toContain(subscriber);
  });

  it('afterInsert registra CREATE con new_values', async () => {
    const event = {
      metadata: { target: { name: 'UserEntity' } },
      entity: { id: 'emg-1', state: 'active' },
    };

    subscriber.afterInsert(event as any);

    expect(mockAuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'CREATE',
        entityName: 'UserEntity',
        entityId: 'emg-1',
        newValues: { id: 'emg-1', state: 'active' },
      }),
    );
  });

  it('beforeUpdate registra UPDATE con old_values y new_values', async () => {
    const event = {
      metadata: { target: { name: 'UserEntity' } },
      entity: { id: 'emg-1', state: 'finished' },
      databaseEntity: { id: 'emg-1', state: 'active' },
    };

    await subscriber.beforeUpdate(event as any);

    expect(mockAuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'UPDATE',
        entityName: 'UserEntity',
        entityId: 'emg-1',
        // Solo los campos que cambiaron (T6.1).
        oldValues: { state: 'active' },
        newValues: { state: 'finished' },
      }),
    );
  });

  it('beforeUpdate detecta soft delete como DELETE (AC3)', async () => {
    const event = {
      metadata: { target: { name: 'UserEntity' } },
      entity: { isDeleted: true },
      databaseEntity: { id: 'emg-1', state: 'active', isDeleted: false },
    };

    await subscriber.beforeUpdate(event as any);

    expect(mockAuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'DELETE',
        entityName: 'UserEntity',
        entityId: 'emg-1',
        oldValues: { id: 'emg-1', state: 'active', isDeleted: false },
        newValues: null,
      }),
    );
  });

  it('usa el contexto del request para userId, userRole e ip', async () => {
    await auditContextStorage.run(
      {
        userId: 'user-1',
        userRole: 'manager',
        ipAddress: '10.0.0.1',
        entityId: 'emg-1',
      },
      async () => {
        const event = {
          metadata: { target: { name: 'UserEntity' } },
          entity: { isDeleted: true },
        };

        await subscriber.beforeUpdate(event as any);
      },
    );

    expect(mockAuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        userRole: 'manager',
        ipAddress: '10.0.0.1',
        entityId: 'emg-1',
      }),
    );
  });

  describe('T6.1: alcance de la auditoría', () => {
    it.each(['VictimEntity', 'RegistrationEntity', 'ActionEntity', 'AuthTokenEntity', 'RefreshTokenEntity', 'NotificationEntity', 'EmergencyEntity'])(
      'no audita %s (datos de salud, tokens o dominio con rastro propio)',
      async (name) => {
        const event = { metadata: { target: { name } }, entity: { id: 'x', tokenHash: 'h' }, databaseEntity: { id: 'x' } };

        subscriber.afterInsert(event as any);
        await subscriber.beforeUpdate(event as any);
        subscriber.beforeRemove(event as any);

        expect(mockAuditService.log).not.toHaveBeenCalled();
      },
    );

    it('sí audita el cambio de rol de un usuario, solo con el campo que cambió', async () => {
      const event = {
        metadata: { target: { name: 'UserEntity' } },
        entity: { id: 'u-1', name: 'Ana', role: 'manager', updatedAt: '2026-11-27' },
        databaseEntity: { id: 'u-1', name: 'Ana', role: 'basic', updatedAt: '2026-11-01' },
      };

      await subscriber.beforeUpdate(event as any);

      expect(mockAuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'UPDATE', oldValues: { role: 'basic' }, newValues: { role: 'manager' } }),
      );
    });

    it('no registra un guardado sin cambios', async () => {
      const event = {
        metadata: { target: { name: 'UserEntity' } },
        entity: { id: 'u-1', role: 'basic' },
        databaseEntity: { id: 'u-1', role: 'basic' },
      };

      await subscriber.beforeUpdate(event as any);

      expect(mockAuditService.log).not.toHaveBeenCalled();
    });

    it('nunca guarda contraseñas, tokens ni secretos, tampoco anidados', async () => {
      const event = {
        metadata: { target: { name: 'UserEntity' } },
        entity: {
          id: 'u-1', password: 'hash', newPassword: 'x', mustChangePassword: true,
          refreshTokens: [{ tokenHash: 'h' }], institution: { id: 'i', apiSecret: 's', name: 'SCI' },
        },
      };

      subscriber.afterInsert(event as any);

      const saved = JSON.stringify(mockAuditService.log.mock.calls[0][0].newValues);
      expect(saved).not.toMatch(/password|token|secret/i);
      expect(saved).toContain('"name":"SCI"');
    });
  });

  describe('changedFields / redactSensitive', () => {
    it('ignora updatedAt y los campos que no vienen en la edición', () => {
      expect(changedFields({ a: 1, b: 2, updatedAt: 'x' }, { a: 1, b: 3, updatedAt: 'y' })).toEqual({
        oldValues: { b: 2 },
        newValues: { b: 3 },
      });
      expect(changedFields({ a: 1 }, { a: undefined })).toEqual({ oldValues: {}, newValues: {} });
    });

    it('registra como null el valor previo inexistente', () => {
      expect(changedFields(null, { email: 'a@b.c' })).toEqual({ oldValues: { email: null }, newValues: { email: 'a@b.c' } });
    });

    it('conserva fechas y arreglos', () => {
      const date = new Date('2026-11-27T00:00:00Z');
      expect(redactSensitive({ at: date, list: [{ token: 't', ok: 1 }] })).toEqual({ at: date, list: [{ ok: 1 }] });
    });
  });

  it('omite el propio AuditLogEntity (evita recursión)', async () => {
    const event = {
      metadata: { target: AuditLogEntity },
      entity: { id: 'audit-1' },
    };

    subscriber.afterInsert(event as any);

    expect(mockAuditService.log).not.toHaveBeenCalled();
  });
});
