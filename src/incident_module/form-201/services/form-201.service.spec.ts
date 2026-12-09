import { ImageProcessingService } from '../../../common/services/images/image-processing.service';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { Form201Service } from './form-201.service';
import { Form201Entity } from '../entities/form-201.entity';
import { AttendEntity } from '../../../organization_module/attends/entities/attends.entity';
import { ActionEntity } from '../../action/entities/action.entity';
import { EmergencyService } from '../../../organization_module/emergency/services/emergency.service';
import { UserService } from '../../../user/services/user.service';
import { EmergencyStatus } from '../../../organization_module/emergency/enums/emergency-status.enum';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const sharp: typeof import('sharp').default = require('sharp');
import { Readable } from 'stream';
import { EmergencyAccessService } from '../../../organization_module/emergency/services/emergency-access.service';

describe('Form201Service', () => {
  const mockStorage = {
    put: jest.fn(),
    get: jest.fn(),
    exists: jest.fn(),
    delete: jest.fn(),
  };
  beforeEach(() => jest.clearAllMocks());
  let service: Form201Service;
  let form201Repo: jest.Mocked<Repository<Form201Entity>>;
  let attendRepo: jest.Mocked<Repository<AttendEntity>>;
  let actionRepo: jest.Mocked<Repository<ActionEntity>>;
  let emergencyService: jest.Mocked<EmergencyService>;
  let userService: jest.Mocked<UserService>;

  const mockEmergency = {
    id: 'emergency-1',
    code: 'EMG-001',
    name: 'Incendio Forestal',
    state: EmergencyStatus.Active,
  };

  const mockUser = {
    id: 'user-1',
    name: 'Juan',
    lastName: 'Pérez',
  };

  beforeEach(async () => {
    const mockRepo = () => ({
      find: jest.fn(),
      findOne: jest.fn(),
      count: jest.fn(),
      create: jest.fn().mockImplementation((dto) => dto),
      save: jest.fn(),
      update: jest.fn(),
      manager: { findOne: jest.fn() },
    });

    const mockEmergencyService = {
      findOne: jest.fn().mockResolvedValue(mockEmergency),
      assertEditable: jest.fn(),
    };

    const mockUserService = {
      findOne: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        Form201Service,
        { provide: getRepositoryToken(Form201Entity), useFactory: mockRepo },
        { provide: getRepositoryToken(AttendEntity), useFactory: mockRepo },
        { provide: getRepositoryToken(ActionEntity), useFactory: mockRepo },
        { provide: EmergencyService, useValue: mockEmergencyService },
        { provide: UserService, useValue: mockUserService },
        { provide: 'STORAGE_SERVICE', useValue: mockStorage },
        ImageProcessingService,
        { provide: EmergencyAccessService, useValue: { assertParticipantOrManager: jest.fn() } },
      ],
    }).compile();

    service = module.get<Form201Service>(Form201Service);
    form201Repo = module.get(getRepositoryToken(Form201Entity));
    attendRepo = module.get(getRepositoryToken(AttendEntity));
    actionRepo = module.get(getRepositoryToken(ActionEntity));
    emergencyService = module.get(EmergencyService);
    userService = module.get(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    const createDto = {
      date: new Date('2026-08-08'),
      nature: 'Incendio',
      thread: 'Fuego descontrolado',
      affectedArea: 'Sector Norte',
      communicationsChannel: 'VHF Ch 1',
      entryRoute: 'Ruta 5',
      egressRoute: 'Ruta 5',
      objectives: 'Controlar el fuego',
      strategies: 'Ataque directo',
      tactics: 'Líneas de agua',
      safetyMessage: 'Mantener distancia',
    };

    it('should successfully create Form201', async () => {
      form201Repo.findOne.mockResolvedValue(null);
      form201Repo.count.mockResolvedValue(0);
      attendRepo.find.mockResolvedValue([]);
      form201Repo.save.mockResolvedValue({ id: 'form-1', code: 'F201-001', ...createDto } as any);

      const result = await service.create('emergency-1', createDto as any, 'user-1');

      expect(result).toHaveProperty('id', 'form-1');
      expect(result.code).toBe('F201-001');
      expect(emergencyService.findOne).toHaveBeenCalledWith('emergency-1');
      expect(emergencyService.assertEditable).toHaveBeenCalledWith(mockEmergency);
      expect(form201Repo.save).toHaveBeenCalled();
      // Sin hora de preparación explícita se usa la de creación (casilla 2).
      expect(form201Repo.create).toHaveBeenCalledWith(expect.objectContaining({ preparedAt: expect.any(Date) }));
    });

    it('should throw BadRequestException if an active Form201 already exists', async () => {
      form201Repo.findOne.mockResolvedValue({ id: 'existing-form' } as any);

      await expect(
        service.create('emergency-1', createDto as any, 'user-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw ConflictException if save fails with database code 23505', async () => {
      form201Repo.findOne.mockResolvedValue(null);
      form201Repo.count.mockResolvedValue(0);
      attendRepo.find.mockResolvedValue([]);
      
      const dbError: any = new Error('Duplicate key violation');
      dbError.code = '23505';
      form201Repo.save.mockRejectedValue(dbError);

      await expect(
        service.create('emergency-1', createDto as any, 'user-1'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('update', () => {
    const updateDto = {
      nature: 'Incendio Modificado',
      clientGeneratedId: 'some-uuid',
      code: 'F201-999',
      isFinalized: true,
    };

    const existingForm = {
      id: 'form-1',
      code: 'F201-001',
      nature: 'Incendio',
      isFinalized: false,
      emergency: mockEmergency,
    };

    it('should update Form201 but ignore immutable fields', async () => {
      form201Repo.findOne.mockResolvedValueOnce(existingForm as any);
      form201Repo.update.mockResolvedValue({ affected: 1 } as any);
      form201Repo.findOne.mockResolvedValueOnce({ ...existingForm, nature: 'Incendio Modificado' } as any);

      const result = await service.update('form-1', updateDto as any);

      expect(result.nature).toBe('Incendio Modificado');
      expect(form201Repo.update).toHaveBeenCalledWith('form-1', {
        nature: 'Incendio Modificado',
      });
    });

    it('should throw BadRequestException if form is already finalized', async () => {
      form201Repo.findOne.mockResolvedValueOnce({
        ...existingForm,
        isFinalized: true,
      } as any);

      await expect(service.update('form-1', updateDto as any)).rejects.toThrow(BadRequestException);
    });
  });

  describe('croquis y mapa de situación (casilla 12)', () => {
    const openForm = { id: 'form-1', code: 'F201-001', isFinalized: false, emergency: mockEmergency, croquisImage: 'croquis_old.png' };
    let png: Buffer;
    beforeAll(async () => {
      png = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#fff' } }).png().toBuffer();
    });

    it('sube el croquis, guarda el nombre y borra la imagen anterior', async () => {
      form201Repo.findOne.mockResolvedValue(openForm as any);
      await service.setCroquis('form-1', { buffer: png, originalname: 'c.png', mimetype: 'image/png' } as any, 'u-1', 'manager');

      // Se guarda procesado: WebP de 2560 px como máximo.
      const [key, stored] = mockStorage.put.mock.calls[0];
      expect(key).toMatch(/^uploads\/croquis\/croquis_[0-9a-f-]{36}\.webp$/);
      expect(await sharp(stored).metadata()).toEqual(expect.objectContaining({ format: 'webp', width: 2560 }));
      expect(form201Repo.update).toHaveBeenCalledWith('form-1', { croquisImage: key.split('/').pop() });
      expect(mockStorage.delete).toHaveBeenCalledWith('uploads/croquis/croquis_old.png');
    });

    it('desde la galería copia la foto procesada como croquis (no la referencia)', async () => {
      form201Repo.findOne.mockResolvedValue(openForm as any);
      (form201Repo.manager.findOne as jest.Mock).mockResolvedValue({ id: 'img-1', emergencyId: 'emergency-1', fileName: 'img_1.webp' });
      mockStorage.get.mockResolvedValue({ stream: Readable.from([Buffer.from('webp-data')]), size: 9 });
      await service.setCroquisFromImage('form-1', 'img-1', 'u-1', 'manager');
      expect(mockStorage.get).toHaveBeenCalledWith('uploads/emergencies/emergency-1/img_1.webp');
      const [key, stored] = mockStorage.put.mock.calls[0];
      expect(key).toMatch(/^uploads\/croquis\/croquis_[0-9a-f-]{36}\.webp$/);
      expect(stored.toString()).toBe('webp-data');
      expect(form201Repo.update).toHaveBeenCalledWith('form-1', { croquisImage: key.split('/').pop() });
      expect(mockStorage.delete).toHaveBeenCalledWith('uploads/croquis/croquis_old.png');
    });

    it('una foto de otra emergencia se rechaza', async () => {
      form201Repo.findOne.mockResolvedValue(openForm as any);
      (form201Repo.manager.findOne as jest.Mock).mockResolvedValue({ id: 'img-1', emergencyId: 'otra', fileName: 'img_1.webp' });
      await expect(service.setCroquisFromImage('form-1', 'img-1', 'u-1', 'manager')).rejects.toThrow('La foto es de otra emergencia.');
      expect(mockStorage.put).not.toHaveBeenCalled();
    });

    it('rechaza un archivo que no es imagen aunque declare image/png', async () => {
      form201Repo.findOne.mockResolvedValue(openForm as any);
      const html = Buffer.from('<html><script>alert(1)</script></html>');
      await expect(
        service.setCroquis('form-1', { buffer: html, originalname: 'c.png', mimetype: 'image/png' } as any, 'u-1', 'manager'),
      ).rejects.toThrow(BadRequestException);
      expect(mockStorage.put).not.toHaveBeenCalled();
    });

    it('no permite cambiar el croquis de un 201 finalizado', async () => {
      form201Repo.findOne.mockResolvedValue({ ...openForm, isFinalized: true } as any);
      await expect(
        service.setCroquis('form-1', { buffer: png, originalname: 'c.png', mimetype: 'image/png' } as any, 'u-1', 'manager'),
      ).rejects.toThrow(BadRequestException);
      await expect(service.removeCroquis('form-1', 'u-1', 'manager')).rejects.toThrow(BadRequestException);
    });

    it('el croquis y el cierre no se pueden pisar desde el PATCH general', async () => {
      form201Repo.findOne.mockResolvedValue(openForm as any);
      await service.update('form-1', { croquisImage: '../../etc/passwd', finalizedAt: '2020-01-01', nature: 'x' } as any);
      expect(form201Repo.update).toHaveBeenCalledWith('form-1', { nature: 'x' });
    });

    it('el PATCH acepta la hora de preparación como instante UTC', async () => {
      form201Repo.findOne.mockResolvedValue(openForm as any);
      await service.update('form-1', { preparedAt: '2026-10-03T14:30:00.000Z' } as any);
      expect(form201Repo.update).toHaveBeenCalledWith('form-1', { preparedAt: new Date('2026-10-03T14:30:00.000Z') });
    });

    it('el PATCH normaliza el mapa de situación y rechaza símbolos desconocidos', async () => {
      form201Repo.findOne.mockResolvedValue(openForm as any);
      await service.update('form-1', {
        situationMap: {
          perimeter: [{ lat: -16.5, lng: -68.1 }, { lat: -16.51, lng: -68.1 }, { lat: -16.51, lng: -68.11 }],
          elements: [{ id: 'e1', symbol: 'staging_area', lat: -16.5, lng: -68.1, label: ' Espera Norte ', extra: 'x' }],
        },
      } as any);
      expect(form201Repo.update).toHaveBeenCalledWith('form-1', {
        situationMap: {
          perimeter: [{ lat: -16.5, lng: -68.1 }, { lat: -16.51, lng: -68.1 }, { lat: -16.51, lng: -68.11 }],
          elements: [{ id: 'e1', symbol: 'staging_area', lat: -16.5, lng: -68.1, label: 'Espera Norte' }],
        },
      });

      await expect(
        service.update('form-1', { situationMap: { elements: [{ id: 'e1', symbol: 'tank', lat: 0, lng: 0 }] } } as any),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.update('form-1', { situationMap: { perimeter: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }] } } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('sin croquis, pedir la imagen da 404', async () => {
      form201Repo.findOne.mockResolvedValue({ ...openForm, croquisImage: null } as any);
      await expect(service.getCroquis('form-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('finalize', () => {
    const existingForm = {
      id: 'form-1',
      code: 'F201-001',
      isFinalized: false,
      emergency: mockEmergency,
    };

    it('should finalize Form201 and record an action in the log', async () => {
      form201Repo.findOne.mockResolvedValue(existingForm as any);
      form201Repo.save.mockResolvedValue({ ...existingForm, isFinalized: true } as any);
      actionRepo.create.mockImplementation((dto) => dto as any);
      actionRepo.save.mockResolvedValue({ id: 'action-1' } as any);

      const result = await service.finalize('form-1', 'user-1');

      expect(result.isFinalized).toBe(true);
      expect(actionRepo.save).toHaveBeenCalled();
      // El cierre marca el fin del periodo del mando (acota el resumen de acciones).
      expect(form201Repo.save).toHaveBeenCalledWith(expect.objectContaining({ finalizedAt: expect.any(Date) }));
    });
  });
});
