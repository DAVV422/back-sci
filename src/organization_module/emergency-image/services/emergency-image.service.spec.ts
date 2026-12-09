import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { EmergencyImageService } from './emergency-image.service';
import { EmergencyImageEntity } from '../entities/emergency-image.entity';
import { ActionEntity } from '../../../incident_module/action/entities/action.entity';

const EMERGENCY = 'e0000000-0000-4000-8000-000000000001';
const CI = { id: 'u-ci', role: 'basic' };
const MEMBER = { id: 'u-member', role: 'basic' };
const MANAGER = { id: 'u-manager', role: 'manager' };

const image = (over: Partial<EmergencyImageEntity> = {}) =>
  ({
    id: 'img-1', emergencyId: EMERGENCY, fileName: 'img_1.webp', thumbFileName: 'img_1_thumb.webp',
    width: 2560, height: 1920, sizeBytes: 500_000, originalSizeBytes: 4_000_000, originalFormat: 'jpeg',
    uploadedAt: new Date('2026-12-09T14:00:00Z'), uploadedBy: { id: MEMBER.id, name: 'Mario', lastName: 'E2E' },
    isOfficial: false, deletedAt: null, ...over,
  }) as EmergencyImageEntity;

describe('EmergencyImageService', () => {
  let emergency: any;
  let images: EmergencyImageEntity[];
  let towardLimit: number;
  let imageRepo: any;
  let emergencyRepo: any;
  let manager: any;
  let dataSource: any;
  let access: any;
  let processor: any;
  let settings: any;
  let storage: any;
  let realtime: any;
  let service: EmergencyImageService;

  beforeEach(() => {
    emergency = { id: EMERGENCY, state: 'a', timezone: 'America/La_Paz', imagesPurgeAt: null, user: { id: CI.id } };
    images = [];
    towardLimit = 0;
    const queryBuilder = { where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getCount: jest.fn(async () => towardLimit) };
    imageRepo = {
      find: jest.fn(async ({ where }: any) => images.filter(i => !i.deletedAt && (where.isOfficial === undefined || i.isOfficial === where.isOfficial))),
      findOne: jest.fn(async ({ where }: any) => images.find(i => (where.id ? i.id === where.id : i.clientGeneratedId === where.clientGeneratedId)) ?? null),
      count: jest.fn(async () => images.filter(i => i.isOfficial).length),
      update: jest.fn(async () => ({ affected: 1 })),
      createQueryBuilder: jest.fn(() => queryBuilder),
    };
    emergencyRepo = { findOne: jest.fn(async () => emergency), update: jest.fn() };
    manager = {
      query: jest.fn(),
      findOne: jest.fn(async () => null),
      getRepository: jest.fn(() => imageRepo),
      create: jest.fn((_entity: unknown, data: any) => data),
      save: jest.fn(async (data: any) => {
        if (data.fileName) {
          const saved = image({ ...data, id: 'img-new', emergencyId: EMERGENCY, uploadedBy: { id: data.uploadedBy.id, name: 'Mario', lastName: 'E2E' } });
          images.push(saved);
          return saved;
        }
        return data;
      }),
      update: jest.fn(),
    };
    dataSource = { transaction: jest.fn(async (cb: any) => cb(manager)), query: jest.fn(async () => []) };
    access = {
      assertMember: jest.fn(async () => undefined),
      assertParticipantOrManager: jest.fn(async () => undefined),
      assertCurrentCommander: jest.fn(async (_e: string, userId: string) => {
        if (userId !== CI.id) throw new ForbiddenException('Solo el Comandante del Incidente puede elegir las imágenes oficiales.');
      }),
      currentCommanderId: jest.fn(async () => CI.id),
    };
    processor = {
      process: jest.fn(async () => ({
        image: { buffer: Buffer.from('main'), width: 2560, height: 1920, sizeBytes: 4, extension: '.webp' },
        thumbnail: { buffer: Buffer.from('thumb'), width: 480, height: 360, sizeBytes: 5, extension: '.webp' },
        originalFormat: 'heic', originalSizeBytes: 3_000_000, takenAt: new Date('2026-12-09T13:00:00Z'), latitude: -17.78, longitude: -63.18,
      })),
    };
    settings = {
      limitsFor: jest.fn(async (e: any) => ({
        uploadLimit: e.imageUploadLimit ?? 50, officialLimit: e.imageOfficialLimit ?? 10,
        customUploadLimit: false, customOfficialLimit: false, purgeAfterDays: 15, purgeAt: e.imagesPurgeAt ?? null,
      })),
      getImageSettings: jest.fn(async () => ({ uploadLimitPerEmergency: 50, officialLimitPerEmergency: 10, purgeAfterDays: 15, maxLongSidePx: 2560 })),
    };
    storage = { put: jest.fn(), get: jest.fn(async () => ({ stream: null, size: 1 })), delete: jest.fn(async () => undefined) };
    realtime = { notifyEmergency: jest.fn() };
    service = new EmergencyImageService(imageRepo, emergencyRepo, dataSource, access, processor, settings, storage, realtime);
  });

  describe('subir', () => {
    const file = { path: '/tmp/upload_x.tmp', originalname: 'IMG_2041.HEIC' } as Express.Multer.File;

    it('un asignado sube una foto: guarda imagen y miniatura procesadas, con fecha y GPS del EXIF', async () => {
      const view = await service.upload(EMERGENCY, file, { caption: 'Frente norte' }, MEMBER);
      expect(processor.process).toHaveBeenCalledWith(
        { path: '/tmp/upload_x.tmp', originalName: 'IMG_2041.HEIC' }, 'photo', { maxLongSidePx: 2560, timezone: 'America/La_Paz' },
      );
      const keys = storage.put.mock.calls.map((c: any[]) => c[0]);
      expect(keys[0]).toMatch(new RegExp(`^uploads/emergencies/${EMERGENCY}/img_[0-9a-f-]{36}\\.webp$`));
      expect(keys[1]).toMatch(/_thumb\.webp$/);
      expect(view).toEqual(expect.objectContaining({ caption: 'Frente norte', originalFormat: 'heic', latitude: -17.78, canEdit: true, canDelete: true }));
      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [`emergency_image:${EMERGENCY}`]);
      expect(realtime.notifyEmergency).toHaveBeenCalledWith(EMERGENCY, 'emergency_image', 'insert', 'img-new');
    });

    it('alguien no asignado recibe 403 y no se procesa nada', async () => {
      access.assertMember.mockRejectedValue(new ForbiddenException());
      await expect(service.upload(EMERGENCY, file, {}, { id: 'u-out', role: 'basic' })).rejects.toThrow(ForbiddenException);
      expect(processor.process).not.toHaveBeenCalled();
    });

    it.each(['f', 'c'])('con la emergencia cerrada (%s) responde 400', async state => {
      emergency.state = state;
      await expect(service.upload(EMERGENCY, file, {}, MEMBER)).rejects.toThrow('pendiente o activa');
    });

    it('la subida 51 con el límite en 50 responde 400 con el número', async () => {
      towardLimit = 50;
      await expect(service.upload(EMERGENCY, file, {}, MEMBER)).rejects.toThrow('Se alcanzó el máximo de 50 imágenes para esta emergencia.');
      expect(processor.process).not.toHaveBeenCalled();
    });

    it('si otra subida llena el cupo mientras se procesaba, se borran los archivos recién guardados', async () => {
      imageRepo.createQueryBuilder().getCount.mockResolvedValueOnce(49).mockResolvedValueOnce(50);
      await expect(service.upload(EMERGENCY, file, {}, MEMBER)).rejects.toThrow(BadRequestException);
      expect(storage.delete).toHaveBeenCalledTimes(2);
    });

    it('un reintento con el mismo clientGeneratedId devuelve la imagen ya creada sin procesar de nuevo', async () => {
      images.push(image({ id: 'img-prev', clientGeneratedId: 'c1d2e3f4-0000-4000-8000-000000000000' }));
      const view = await service.upload(EMERGENCY, file, { clientGeneratedId: 'c1d2e3f4-0000-4000-8000-000000000000' }, MEMBER);
      expect(view.id).toBe('img-prev');
      expect(processor.process).not.toHaveBeenCalled();
    });

    it('un clientGeneratedId de otra emergencia responde 409', async () => {
      images.push(image({ id: 'img-other', emergencyId: 'otra', clientGeneratedId: 'c1d2e3f4-0000-4000-8000-000000000000' }));
      await expect(service.upload(EMERGENCY, file, { clientGeneratedId: 'c1d2e3f4-0000-4000-8000-000000000000' }, MEMBER)).rejects.toThrow(ConflictException);
    });
  });

  describe('marcar oficiales (solo el CI)', () => {
    beforeEach(() => {
      images.push(image({ id: 'a', isOfficial: true }), image({ id: 'b' }), image({ id: 'c' }));
    });

    it('el CI reemplaza la selección y queda en la bitácora «Imágenes oficiales: 2 (antes 1)»', async () => {
      await service.setOfficial(EMERGENCY, ['b', 'c'], CI);
      expect(manager.update).toHaveBeenCalledWith(EmergencyImageEntity, { id: expect.objectContaining({ _value: ['a'] }) }, expect.objectContaining({ isOfficial: false }));
      expect(manager.update).toHaveBeenCalledWith(EmergencyImageEntity, { id: expect.objectContaining({ _value: ['b', 'c'] }) }, expect.objectContaining({ isOfficial: true, officialMarkedBy: { id: CI.id } }));
      expect(manager.create).toHaveBeenCalledWith(ActionEntity, expect.objectContaining({ description: 'Imágenes oficiales: 2 (antes 1)', source: 'system' }));
    });

    it('un manager no puede (403): no hay atajo de manager+', async () => {
      await expect(service.setOfficial(EMERGENCY, ['b'], MANAGER)).rejects.toThrow(ForbiddenException);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('con la emergencia cerrada busca al último CI (aunque esté liberado)', async () => {
      emergency.state = 'f';
      emergency.imagesPurgeAt = new Date(Date.now() + 86_400_000);
      await service.setOfficial(EMERGENCY, ['a'], CI);
      expect(access.assertCurrentCommander).toHaveBeenCalledWith(EMERGENCY, CI.id, false);
    });

    it('vencido el plazo, la selección quedó cerrada (409)', async () => {
      emergency.state = 'f';
      emergency.imagesPurgeAt = new Date(Date.now() - 1000);
      await expect(service.setOfficial(EMERGENCY, ['a'], CI)).rejects.toThrow(ConflictException);
    });

    it('más ids que el límite de oficiales responde 400', async () => {
      emergency.imageOfficialLimit = 1;
      await expect(service.setOfficial(EMERGENCY, ['a', 'b'], CI)).rejects.toThrow('hasta 1 imágenes oficiales');
    });

    it('un id ajeno a la emergencia responde 400', async () => {
      await expect(service.setOfficial(EMERGENCY, ['zzz'], CI)).rejects.toThrow('no existe en esta emergencia');
    });

    it('sin cambios no escribe nada', async () => {
      await service.setOfficial(EMERGENCY, ['a', 'a'], CI);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('borrar y editar', () => {
    beforeEach(() => images.push(image({ id: 'img-1' })));

    it('quien la subió la borra: borrado lógico y se borran los archivos', async () => {
      await service.remove('img-1', MEMBER);
      expect(imageRepo.update).toHaveBeenCalledWith('img-1', expect.objectContaining({ deletedReason: 'user', isDeleted: true }));
      expect(storage.delete).toHaveBeenCalledWith(`uploads/emergencies/${EMERGENCY}/img_1.webp`);
      expect(storage.delete).toHaveBeenCalledWith(`uploads/emergencies/${EMERGENCY}/img_1_thumb.webp`);
    });

    it('otro asignado no puede borrarla ni cambiar su descripción', async () => {
      await expect(service.remove('img-1', { id: 'u-otro', role: 'basic' })).rejects.toThrow(ForbiddenException);
      await expect(service.updateCaption('img-1', 'x', { id: 'u-otro', role: 'basic' })).rejects.toThrow(ForbiddenException);
    });

    it('con la emergencia cerrada no se borra a mano', async () => {
      emergency.state = 'f';
      await expect(service.remove('img-1', CI)).rejects.toThrow('Con la emergencia cerrada');
    });
  });

  describe('límites de una emergencia (suadmin)', () => {
    const SUADMIN = { id: 'u-su', role: 'suadmin' };
    const custom = (e: any) => ({
      uploadLimit: e.imageUploadLimit ?? 50, officialLimit: e.imageOfficialLimit ?? Math.min(10, e.imageUploadLimit ?? 50),
      customUploadLimit: e.imageUploadLimit != null, customOfficialLimit: e.imageOfficialLimit != null, purgeAfterDays: 15, purgeAt: null,
    });

    it('bajar solo el máximo de subidas se acepta aunque quede por debajo del de oficiales heredado', async () => {
      settings.limitsFor.mockImplementation(async (e: any) => custom(e));
      await service.setLimits(EMERGENCY, { uploadLimit: 3 }, SUADMIN);
      expect(emergencyRepo.update).toHaveBeenCalledWith(EMERGENCY, { imageUploadLimit: 3 });
    });

    it('un máximo de oficiales propio mayor que el de subidas responde 400', async () => {
      settings.limitsFor.mockImplementation(async (e: any) => custom(e));
      await expect(service.setLimits(EMERGENCY, { uploadLimit: 3, officialLimit: 5 }, SUADMIN)).rejects.toThrow(BadRequestException);
      expect(emergencyRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('borrado por plazo', () => {
    it('borra solo las no oficiales vencidas, sigue si falta un archivo y lo deja en la bitácora', async () => {
      images.push(image({ id: 'keep', isOfficial: true }), image({ id: 'x1', fileName: 'x1.webp', thumbFileName: 'x1_t.webp' }), image({ id: 'x2', fileName: 'x2.webp', thumbFileName: 'x2_t.webp' }));
      dataSource.query.mockResolvedValue([{ id: EMERGENCY }]);
      storage.delete.mockRejectedValueOnce(new Error('ENOENT'));
      const now = new Date('2026-12-24T07:00:00Z');

      expect(await service.purgeExpired(now)).toEqual({ emergencies: 1, images: 2 });
      expect(dataSource.query.mock.calls[0][1]).toEqual([now]);
      expect(manager.update).toHaveBeenCalledWith(
        EmergencyImageEntity,
        { id: expect.objectContaining({ _value: ['x1', 'x2'] }) },
        { deletedAt: now, deletedReason: 'expired', isDeleted: true },
      );
      expect(storage.delete).toHaveBeenCalledTimes(4);
      expect(manager.create).toHaveBeenCalledWith(ActionEntity, expect.objectContaining({ description: 'Se borraron 2 imágenes no oficiales (plazo de 15 días)' }));
    });

    it('sin emergencias vencidas no hace nada', async () => {
      expect(await service.purgeExpired()).toEqual({ emergencies: 0, images: 0 });
      expect(storage.delete).not.toHaveBeenCalled();
    });
  });

  describe('lista', () => {
    it('trae contadores, límites y permisos de quien consulta', async () => {
      images.push(image({ id: 'a', isOfficial: true }), image({ id: 'b' }));
      towardLimit = 3;
      const list = await service.list(EMERGENCY, CI);
      expect(list).toEqual(expect.objectContaining({ uploadedCount: 3, officialCount: 1 }));
      expect(list.permissions).toEqual({ canUpload: true, canMarkOfficial: true, canChangeLimits: false, selectionClosed: false });
      const asManager = await service.list(EMERGENCY, MANAGER);
      expect(asManager.permissions.canMarkOfficial).toBe(false);
    });

    it('quien no participó no la ve', async () => {
      access.assertParticipantOrManager.mockRejectedValue(new ForbiddenException());
      await expect(service.list(EMERGENCY, { id: 'u-out', role: 'basic' })).rejects.toThrow(ForbiddenException);
      await expect(service.getFile('a', 'file', { id: 'u-out', role: 'basic' })).rejects.toThrow();
    });
  });
});
