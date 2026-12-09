import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { InstitutionEntity } from '../entities/institution.entity';
import { DEFAULT_INSTITUTION_NAME, InstitutionService } from './institution.service';
import { ImageProcessingService } from '../../common/services/images/image-processing.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const sharp: typeof import('sharp').default = require('sharp');

describe('InstitutionService', () => {
  let service: InstitutionService;
  let repo: any;
  let storage: any;
  const saved = (over: Partial<InstitutionEntity> = {}) =>
    ({ id: 'inst-1', name: 'Fundación Rescate Urbano', shortName: 'FRU', logoFileName: null, ...over }) as InstitutionEntity;

  beforeEach(async () => {
    repo = {
      findOne: jest.fn().mockResolvedValue(saved()),
      create: jest.fn((data: any) => ({ ...data })),
      save: jest.fn(async (data: any) => ({ id: 'inst-1', ...data })),
    };
    storage = {
      put: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue({ stream: null, size: 10 }),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InstitutionService,
        { provide: getRepositoryToken(InstitutionEntity), useValue: repo },
        { provide: 'STORAGE_SERVICE', useValue: storage },
        ImageProcessingService,
      ],
    }).compile();
    service = module.get(InstitutionService);
    delete process.env.INSTITUTION_NAME;
    delete process.env.INSTITUTION_SHORT_NAME;
  });

  it('la primera vez nace del entorno, así cada despliegue arranca con su nombre', async () => {
    repo.findOne.mockResolvedValue(null);
    process.env.INSTITUTION_NAME = '  Bomberos Voluntarios  ';
    process.env.INSTITUTION_SHORT_NAME = 'BV';
    await service.find();
    expect(repo.create).toHaveBeenCalledWith({ name: 'Bomberos Voluntarios', shortName: 'BV' });
  });

  it('sin nombre en el entorno usa el del producto', async () => {
    repo.findOne.mockResolvedValue(null);
    await service.find();
    expect(repo.create).toHaveBeenCalledWith({ name: DEFAULT_INSTITUTION_NAME, shortName: null });
  });

  it('publica nombre, sigla y la ruta del logo; sin logo va null', async () => {
    expect(await service.findPublic()).toEqual({
      name: 'Fundación Rescate Urbano', shortName: 'FRU', logoUrl: null, defaultDepartment: null,
    });
    repo.findOne.mockResolvedValue(saved({ logoFileName: 'logo_abc.png' }));
    expect((await service.findPublic()).logoUrl).toBe('/api/institution/logo/logo_abc.png');
  });

  it('publica y edita el departamento por defecto (T1.3); vacío lo quita', async () => {
    repo.findOne.mockResolvedValue(saved({ defaultDepartment: 'LA_PAZ' as any }));
    expect((await service.findPublic()).defaultDepartment).toBe('LA_PAZ');

    repo.save.mockImplementation(async (data: any) => data);
    expect((await service.update({ defaultDepartment: '' })).defaultDepartment).toBeNull();
    expect((await service.update({ defaultDepartment: 'POTOSI' as any })).defaultDepartment).toBe('POTOSI');
  });

  it('al cambiar el nombre recorta espacios y una sigla vacía la borra', async () => {
    const result = await service.update({ name: '  Rescate Urbano ', shortName: '  ' });
    expect(result).toEqual(expect.objectContaining({ name: 'Rescate Urbano', shortName: null }));
  });

  it('un logo nuevo reemplaza al anterior y lo borra del almacenamiento', async () => {
    repo.findOne.mockResolvedValue(saved({ logoFileName: 'logo_viejo.png' }));
    const buffer = await sharp({ create: { width: 2000, height: 500, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const file = { originalname: 'marca.png', mimetype: 'image/png', buffer } as any;
    const result = await service.setLogo(file);
    // Se guarda procesado (PNG de 1024 px), no el archivo tal cual llegó.
    const [key, stored] = storage.put.mock.calls[0];
    expect(key).toMatch(/^uploads\/branding\/logo_.*\.png$/);
    expect(await sharp(stored).metadata()).toEqual(expect.objectContaining({ format: 'png', width: 1024, height: 256, hasAlpha: true }));
    expect(result.logoFileName).toMatch(/^logo_.*\.png$/);
    expect(storage.delete).toHaveBeenCalledWith('uploads/branding/logo_viejo.png');
  });

  it('rechaza un archivo que no es una imagen de verdad', async () => {
    const file = { originalname: 'virus.png', mimetype: 'image/png', buffer: Buffer.from('no soy una imagen') } as any;
    await expect(service.setLogo(file)).rejects.toThrow('El archivo no es una imagen válida');
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('solo sirve el logo vigente: otro nombre no abre ningún archivo', async () => {
    repo.findOne.mockResolvedValue(saved({ logoFileName: 'logo_abc.png' }));
    await expect(service.getLogo('logo_otro.png')).rejects.toThrow(NotFoundException);
    expect(storage.get).not.toHaveBeenCalled();
    await service.getLogo('logo_abc.png');
    expect(storage.get).toHaveBeenCalledWith('uploads/branding/logo_abc.png');
  });
});
