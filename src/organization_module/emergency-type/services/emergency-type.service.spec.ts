import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { EmergencyTypeService } from './emergency-type.service';
import { EmergencyTypeEntity } from '../entities/emergency-type.entity';
import { EmergencyEntity } from '../../emergency/entities/emergency.entity';
import { EquipmentEntity } from '../../equipment/entities/equipment.entity';
import { EmergencyTypeController } from '../controllers/emergency-type.controller';
import { ROLES_KEY } from '../../../common/constants';
import { ROLES } from '../../../common/constants/roles';
import { normalizeName } from '../../../common/utils/normalize-name.util';

describe('EmergencyTypeService (T1.2)', () => {
  let service: EmergencyTypeService;
  let catalog: EmergencyTypeEntity[];
  let repo: any;
  let manager: any;
  let equipment: any[];

  const type = (id: string, name: string): EmergencyTypeEntity =>
    ({ id, name, normalizedName: normalizeName(name), isDeleted: false }) as EmergencyTypeEntity;

  beforeEach(async () => {
    catalog = [type('t-inc', 'Incendio forestal'), type('t-sc', 'Sin clasificar'), type('t-res', 'Rescate')];
    equipment = [
      { id: 'eq-1', isDeleted: false, emergencyTypes: ['incendio forestal ', 'Rescate'] },
      { id: 'eq-2', isDeleted: false, emergencyTypes: ['Inundación'] },
    ];
    const findOne = jest.fn(async ({ where }: any) =>
      catalog.find(
        (t) => !t.isDeleted && (where.id ? t.id === where.id : t.normalizedName === where.normalizedName),
      ) ?? null,
    );
    const query = jest.fn(async (sql: string, params: any[]) => {
      if (sql.includes('INSERT INTO emergency_type')) {
        if (!catalog.some((t) => !t.isDeleted && t.normalizedName === params[1])) {
          catalog.push({ id: `t-${catalog.length}`, name: params[0], normalizedName: params[1], isDeleted: false } as EmergencyTypeEntity);
        }
      }
      return [];
    });
    repo = { findOne, query, save: jest.fn(async (x: any) => x) };
    manager = {
      getRepository: jest.fn(() => repo),
      update: jest.fn(async (entity: any, where: any) => ({ affected: entity === EmergencyEntity ? 4 : 1 })),
      save: jest.fn(async (x: any) => x),
      find: jest.fn(async () => equipment),
    };
    const dataSource = {
      transaction: jest.fn(async (work: any) => work(manager)),
      getRepository: jest.fn(() => ({ find: jest.fn(async () => equipment) })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmergencyTypeService,
        { provide: getRepositoryToken(EmergencyTypeEntity), useValue: repo },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    service = module.get(EmergencyTypeService);
  });

  it('normaliza sin tildes, mayúsculas ni espacios repetidos', () => {
    expect(normalizeName('  Incendio   FORESTAL ')).toBe('incendio forestal');
    expect(normalizeName('Inundación')).toBe('inundacion');
  });

  describe('findOrCreate', () => {
    it('reutiliza el existente aunque cambie la escritura (criterio 1)', async () => {
      const found = await service.findOrCreate('incendio  forestal');
      expect(found.id).toBe('t-inc');
      expect(repo.query).not.toHaveBeenCalled();
    });

    it('es idempotente: crear dos veces el mismo tipo nuevo deja uno', async () => {
      const a = await service.findOrCreate('Granizada');
      const b = await service.findOrCreate(' granizada ');
      expect(a.id).toBe(b.id);
      expect(catalog.filter((t) => t.normalizedName === 'granizada')).toHaveLength(1);
      expect(repo.query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT'), ['Granizada', 'granizada']);
    });

    it('sin tipo usa «Sin clasificar»', async () => {
      expect((await service.findOrCreate('   ')).id).toBe('t-sc');
      expect((await service.findOrCreate(undefined)).id).toBe('t-sc');
    });

    it('rechaza nombres de más de 50 caracteres', async () => {
      await expect(service.findOrCreate('x'.repeat(51))).rejects.toThrow(BadRequestException);
    });

    it('dentro de una transacción usa su manager', async () => {
      await service.findOrCreate('Rescate', manager);
      expect(manager.getRepository).toHaveBeenCalledWith(EmergencyTypeEntity);
    });
  });

  describe('merge', () => {
    it('mueve emergencias y equipos al tipo que queda y da de baja el origen, en una transacción (criterio 3)', async () => {
      const result = await service.merge('t-inc', 't-res');

      expect(manager.update).toHaveBeenCalledWith(EmergencyEntity, { typeId: 't-inc' }, { typeId: 't-res', type: 'Rescate' });
      // «incendio forestal » se reconoce aunque no sea idéntico, y no queda «Rescate» repetido.
      expect(manager.update).toHaveBeenCalledWith(EquipmentEntity, 'eq-1', { emergencyTypes: ['Rescate'] });
      expect(manager.update).not.toHaveBeenCalledWith(EquipmentEntity, 'eq-2', expect.anything());
      expect(manager.save).toHaveBeenCalledWith(expect.objectContaining({ id: 't-inc', isDeleted: true }));
      expect(result.moved).toBe(4);
      // Ya no aparece en el autocompletado: el origen quedó dado de baja.
      expect(catalog.find((t) => t.id === 't-inc').isDeleted).toBe(true);
    });

    it('no fusiona un tipo en sí mismo', async () => {
      await expect(service.merge('t-inc', 't-inc')).rejects.toThrow(BadRequestException);
    });

    it('«Sin clasificar» no se fusiona en otro tipo', async () => {
      await expect(service.merge('t-sc', 't-res')).rejects.toThrow(BadRequestException);
      expect(manager.update).not.toHaveBeenCalled();
    });
  });

  describe('rename', () => {
    it('corrige la escritura y actualiza las emergencias y los equipos', async () => {
      await service.rename('t-inc', 'Incendio Forestal');
      expect(manager.update).toHaveBeenCalledWith(EmergencyEntity, { typeId: 't-inc' }, { type: 'Incendio Forestal' });
      expect(manager.update).toHaveBeenCalledWith(EquipmentEntity, 'eq-1', { emergencyTypes: ['Incendio Forestal', 'Rescate'] });
    });

    it('si ya existe otro con ese nombre, pide fusionar (409)', async () => {
      await expect(service.rename('t-inc', 'rescate')).rejects.toThrow(ConflictException);
    });
  });

  it('fusionar, renombrar y ver el uso es solo para admin+ (criterio 5)', () => {
    for (const handler of ['merge', 'rename', 'usage'] as const) {
      expect(Reflect.getMetadata(ROLES_KEY, EmergencyTypeController.prototype[handler])).toEqual([ROLES.ADMIN]);
    }
    expect(Reflect.getMetadata(ROLES_KEY, EmergencyTypeController.prototype.search)).toBeUndefined();
  });
});
