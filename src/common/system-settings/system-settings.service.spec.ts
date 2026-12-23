import { BadRequestException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { DEFAULT_SYSTEM_SETTINGS, SystemSettingsService } from './system-settings.service';
import { UpdateSystemSettingsDto } from './update-system-settings.dto';

describe('SystemSettingsService', () => {
  let rows: Array<{ key: string; value: unknown; updatedAt: Date }>;
  let repo: any;
  let service: SystemSettingsService;

  beforeEach(() => {
    rows = [];
    repo = {
      find: jest.fn(async () => rows),
      create: jest.fn((data: any) => data),
      save: jest.fn(async (list: any[]) => {
        for (const item of list) {
          rows = rows.filter(r => r.key !== item.key).concat({ ...item, updatedAt: new Date('2026-12-09T15:00:00Z') });
        }
        return list;
      }),
    };
    service = new SystemSettingsService(repo);
  });

  it('sin filas usa los valores por defecto: 50 subidas, 10 oficiales, 15 días, 2560 px', async () => {
    expect(await service.get()).toEqual({
      images: { uploadLimitPerEmergency: 50, officialLimitPerEmergency: 10, purgeAfterDays: 15, maxLongSidePx: 2560 },
      ai: { maxAudioSeconds: 90 },
    });
    expect(DEFAULT_SYSTEM_SETTINGS.images.uploadLimitPerEmergency).toBe(50);
  });

  it('guarda en caché y la vacía al editar', async () => {
    await service.get();
    await service.get();
    expect(repo.find).toHaveBeenCalledTimes(1);

    const result = await service.update({ images: { officialLimitPerEmergency: 4 } }, 'suadmin-1');
    expect(result.images.officialLimitPerEmergency).toBe(4);
    expect(result.updatedAt).toEqual(new Date('2026-12-09T15:00:00Z'));
    expect(repo.save).toHaveBeenCalledWith([
      expect.objectContaining({ key: 'images.officialLimitPerEmergency', value: 4, updatedBy: { id: 'suadmin-1' } }),
    ]);
    expect(repo.find).toHaveBeenCalledTimes(2);
  });

  it('solo guarda lo que cambió', async () => {
    await service.update({ images: { uploadLimitPerEmergency: 50, purgeAfterDays: 30 } }, 'u');
    expect(repo.save.mock.calls[0][0].map((r: any) => r.key)).toEqual(['images.purgeAfterDays']);
  });

  it.each([
    [{ uploadLimitPerEmergency: 0 }, 'entre 1 y 500'],
    [{ uploadLimitPerEmergency: 501 }, 'entre 1 y 500'],
    [{ officialLimitPerEmergency: 101 }, 'entre 1 y 100'],
    [{ purgeAfterDays: 400 }, 'entre 1 y 365'],
    [{ maxLongSidePx: 800 }, 'entre 1024 y 6000'],
    [{ purgeAfterDays: 2.5 }, 'número entero'],
  ])('rechaza %p fuera de rango', async (images, message) => {
    await expect(service.update({ images }, 'u')).rejects.toThrow(message);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('las oficiales no pueden superar las subidas (con los valores ya guardados)', async () => {
    await service.update({ images: { uploadLimitPerEmergency: 20 } }, 'u');
    await expect(service.update({ images: { officialLimitPerEmergency: 21 } }, 'u')).rejects.toThrow(BadRequestException);
    await expect(service.update({ images: { uploadLimitPerEmergency: 5 } }, 'u')).rejects.toThrow('no pueden superar');
  });

  it('límite de notas de voz: 90 s por defecto, 0 lo quita, y no admite valores sueltos', async () => {
    expect(await service.getAudioLimitSeconds()).toBe(90);
    await service.update({ ai: { maxAudioSeconds: 0 } }, 'u');
    expect(await service.getAudioLimitSeconds()).toBeNull();
    expect(repo.save).toHaveBeenLastCalledWith([expect.objectContaining({ key: 'ai.maxAudioSeconds', value: 0 })]);
    await service.update({ ai: { maxAudioSeconds: 120 } }, 'u');
    expect(await service.getAudioLimitSeconds()).toBe(120);
    for (const bad of [5, 3601, 1.5, -1]) {
      await expect(service.update({ ai: { maxAudioSeconds: bad } }, 'u')).rejects.toThrow('0 (sin límite)');
    }
    rows = [{ key: 'ai.maxAudioSeconds', value: 4, updatedAt: new Date() }];
    service.invalidate();
    expect(await service.getAudioLimitSeconds()).toBe(90);
  });

  it('un valor guardado a mano fuera de rango no rompe nada: vale el defecto', async () => {
    rows = [{ key: 'images.uploadLimitPerEmergency', value: 99999, updatedAt: new Date() }, { key: 'images.purgeAfterDays', value: 7, updatedAt: new Date() }];
    const { images } = await service.get();
    expect(images.uploadLimitPerEmergency).toBe(50);
    expect(images.purgeAfterDays).toBe(7);
  });

  it('límites de una emergencia: los propios si el suadmin los fijó; si no, los del sistema', async () => {
    const purgeAt = new Date('2026-12-24T12:00:00Z');
    expect(await service.limitsFor({ imageUploadLimit: null, imageOfficialLimit: null, imagesPurgeAt: null })).toEqual({
      uploadLimit: 50, officialLimit: 10, customUploadLimit: false, customOfficialLimit: false, purgeAfterDays: 15, purgeAt: null,
    });
    expect(await service.limitsFor({ imageUploadLimit: 120, imageOfficialLimit: null, imagesPurgeAt: purgeAt })).toEqual(
      expect.objectContaining({ uploadLimit: 120, officialLimit: 10, customUploadLimit: true, customOfficialLimit: false, purgeAt }),
    );
  });

  it('si la emergencia baja su máximo de subidas, el de oficiales heredado baja con él', async () => {
    expect(await service.limitsFor({ imageUploadLimit: 3, imageOfficialLimit: null })).toEqual(
      expect.objectContaining({ uploadLimit: 3, officialLimit: 3, customOfficialLimit: false }),
    );
  });
});

describe('UpdateSystemSettingsDto', () => {
  const errors = async (body: unknown) =>
    (await validate(plainToInstance(UpdateSystemSettingsDto, body))).flatMap(e => e.children?.flatMap(c => Object.values(c.constraints ?? {})) ?? []);

  it('valida rangos con mensajes en castellano', async () => {
    expect(await errors({ images: { uploadLimitPerEmergency: 50, maxLongSidePx: 2560 } })).toEqual([]);
    expect(await errors({ images: { uploadLimitPerEmergency: 0 } })).toContain(
      'El máximo de imágenes por emergencia debe ser un número entero entre 1 y 500.',
    );
  });
});
