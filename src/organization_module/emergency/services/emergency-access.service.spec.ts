import { ForbiddenException } from '@nestjs/common';
import { In } from 'typeorm';

import { EmergencyAccessService } from './emergency-access.service';

describe('EmergencyAccessService', () => {
  let service: EmergencyAccessService;
  let attendRepository: { findOne: jest.Mock };

  beforeEach(() => {
    attendRepository = { findOne: jest.fn() };
    service = new EmergencyAccessService(attendRepository as any);
  });

  describe('assertMember', () => {
    it.each(['manager', 'admin', 'suadmin', 'MANAGER'])(
      'rol %s pasa sin consultar asignaciones',
      async (role) => {
        await expect(
          service.assertMember('em-1', 'user-1', role),
        ).resolves.toBeUndefined();
        expect(attendRepository.findOne).not.toHaveBeenCalled();
      },
    );

    it('usuario basic con asignación activa pasa', async () => {
      attendRepository.findOne.mockResolvedValue({ id: 'attend-1' });
      await expect(
        service.assertMember('em-1', 'user-1', 'basic'),
      ).resolves.toBeUndefined();
      expect(attendRepository.findOne).toHaveBeenCalledWith({
        where: {
          emergency: { id: 'em-1' },
          user: { id: 'user-1' },
          isActive: true,
          isDeleted: false,
        },
      });
    });

    it('usuario basic sin asignación → ForbiddenException', async () => {
      attendRepository.findOne.mockResolvedValue(null);
      await expect(
        service.assertMember('em-1', 'user-1', 'basic'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('assertHasCharge', () => {
    it('filtra la asignación por los cargos indicados', async () => {
      attendRepository.findOne.mockResolvedValue({ id: 'attend-1' });
      await service.assertHasCharge(
        'em-1',
        'user-1',
        'advanced',
        ['incident_commander', 'medical_unit_leader'],
        'msg',
      );
      expect(attendRepository.findOne).toHaveBeenCalledWith({
        where: expect.objectContaining({
          chargeSystemName: In(['incident_commander', 'medical_unit_leader']),
        }),
      });
    });

    it('sin el cargo requerido → ForbiddenException con el mensaje dado', async () => {
      attendRepository.findOne.mockResolvedValue(null);
      await expect(
        service.assertHasCharge('em-1', 'user-1', 'basic', ['incident_commander'], 'Sin permiso'),
      ).rejects.toThrow('Sin permiso');
    });
  });

  describe('assertCommanderOrManager', () => {
    it('exige el cargo de CI activo', async () => {
      attendRepository.findOne.mockResolvedValue({ id: 'attend-ci' });
      await service.assertCommanderOrManager('em-1', 'user-1', 'basic');
      expect(attendRepository.findOne).toHaveBeenCalledWith({
        where: expect.objectContaining({
          isActive: true,
          chargeSystemName: In(['incident_commander']),
        }),
      });
    });

    it('sin cargo de CI → ForbiddenException', async () => {
      attendRepository.findOne.mockResolvedValue(null);
      await expect(
        service.assertCommanderOrManager('em-1', 'user-1', 'advanced'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('assertWasCommanderOrManager (informe, T8.8)', () => {
    it('un CI de un mando anterior (asignación liberada) puede', async () => {
      attendRepository.findOne.mockResolvedValue({ id: 'attend-ci', isActive: false });
      await expect(service.assertWasCommanderOrManager('em-1', 'user-1', 'basic')).resolves.toBeUndefined();
      expect(attendRepository.findOne).toHaveBeenCalledWith({
        where: { emergency: { id: 'em-1' }, user: { id: 'user-1' }, isDeleted: false, chargeSystemName: In(['incident_commander']) },
      });
    });

    it('manager+ pasa sin consultar; un asignado que nunca fue CI no', async () => {
      await expect(service.assertWasCommanderOrManager('em-1', 'user-1', 'manager')).resolves.toBeUndefined();
      expect(attendRepository.findOne).not.toHaveBeenCalled();
      attendRepository.findOne.mockResolvedValue(null);
      await expect(service.assertWasCommanderOrManager('em-1', 'user-2', 'basic')).rejects.toThrow(ForbiddenException);
    });
  });

  describe('assertCanViewPatients (decisión 18)', () => {
    it.each(['advanced', 'manager', 'admin', 'suadmin'])(
      'rol %s ve pacientes sin consultar asignaciones',
      async (role) => {
        await expect(service.assertCanViewPatients('em-1', 'user-1', role)).resolves.toBeUndefined();
        expect(attendRepository.findOne).not.toHaveBeenCalled();
      },
    );

    it('basic que participó (aunque su asignación ya no esté activa) puede ver', async () => {
      attendRepository.findOne.mockResolvedValue({ id: 'attend-1', isActive: false });
      await expect(service.assertCanViewPatients('em-1', 'user-1', 'basic')).resolves.toBeUndefined();
      const where = attendRepository.findOne.mock.calls[0][0].where;
      expect(where).toEqual({ emergency: { id: 'em-1' }, user: { id: 'user-1' }, isDeleted: false });
    });

    it('basic que no participó → ForbiddenException', async () => {
      attendRepository.findOne.mockResolvedValue(null);
      await expect(service.assertCanViewPatients('em-1', 'user-1', 'basic')).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('Comandante vigente (imágenes oficiales, T8.4)', () => {
    it('con la emergencia abierta, solo el CI con la asignación activa', async () => {
      attendRepository.findOne.mockResolvedValue({ user: { id: 'ci-2' } });
      expect(await service.currentCommanderId('em-1', true)).toBe('ci-2');
      expect(attendRepository.findOne).toHaveBeenCalledWith(expect.objectContaining({
        where: { emergency: { id: 'em-1' }, isDeleted: false, chargeSystemName: 'incident_commander', isActive: true },
      }));
    });

    it('cerrada, el último CI aunque su asignación esté liberada', async () => {
      attendRepository.findOne.mockResolvedValue({ user: { id: 'ci-ultimo' } });
      expect(await service.currentCommanderId('em-1', false)).toBe('ci-ultimo');
      const query = attendRepository.findOne.mock.calls[0][0];
      expect(query.where.isActive).toBeUndefined();
      expect(query.order).toEqual({ isActive: 'DESC', createdAt: 'DESC' });
    });

    it('un manager no es el CI: no hay atajo de manager+', async () => {
      attendRepository.findOne.mockResolvedValue({ user: { id: 'ci-1' } });
      await expect(service.assertCurrentCommander('em-1', 'manager-1', true)).rejects.toThrow(ForbiddenException);
    });

    it('ver imágenes: manager+ o quien participó (asignación activa o pasada)', async () => {
      await expect(service.assertParticipantOrManager('em-1', 'm', 'manager')).resolves.toBeUndefined();
      attendRepository.findOne.mockResolvedValue(null);
      await expect(service.assertParticipantOrManager('em-1', 'u', 'advanced')).rejects.toThrow(ForbiddenException);
      attendRepository.findOne.mockResolvedValue({ id: 'a-viejo' });
      await expect(service.assertParticipantOrManager('em-1', 'u', 'basic')).resolves.toBeUndefined();
      expect(attendRepository.findOne.mock.calls.at(-1)[0].where.isActive).toBeUndefined();
    });
  });
});
