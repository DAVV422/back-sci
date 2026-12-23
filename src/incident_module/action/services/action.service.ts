import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Optional,
  Inject,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import * as path from 'path';
import { buffer } from 'node:stream/consumers';

import { CreateActionDto } from './../dto/create-action.dto';
import { CreateAudioDto } from './../dto/create-audio.dto';
import { ActionEntity } from './../entities/action.entity';
import { AudioEntity } from './../entities/audio.entity';
import { handlerError } from '../../../common/utils/handlerError.utils';
import { EmergencyService } from '../../../organization_module/emergency/services/emergency.service';
import { UserService } from '../../../user/services/user.service';
import { EmergencyAccessService } from '../../../organization_module/emergency/services/emergency-access.service';

import { IStorageService, StoredObject } from '../../../common/interfaces/storage.interface';
import { AUDIO_FOLDER, audioKeyFromPath } from '../../../common/services/storage/storage-keys';
import { AUDIO_TYPES } from '../../../common/services/storage/stored-files';
import { measureAudioSeconds } from '../../../common/services/storage/audio-duration';

export interface AudioFile {
  object: StoredObject;
  mimeType: string;
  fileName: string;
}
import { AiJobService } from '../../../ai_module/queue/ai-job.service';
import { RealtimeService } from '../../../notification/services/realtime.service';

@Injectable()
export class ActionService {
  private readonly logger = new Logger('ActionService');

  constructor(
    @InjectRepository(ActionEntity)
    private readonly actionRepository: Repository<ActionEntity>,
    @InjectRepository(AudioEntity)
    private readonly audioRepository: Repository<AudioEntity>,
    private readonly emergencyService: EmergencyService,
    private readonly userService: UserService,
    private readonly emergencyAccessService: EmergencyAccessService,
    @Inject('STORAGE_SERVICE')
    private readonly storageService: IStorageService,
    private readonly aiJobs: AiJobService,
    @Optional() private readonly realtimeService?: RealtimeService,
  ) {}

  /**
   * Un `pathAudio` que llega del cliente (sincronización móvil o `POST /action/:id/audio`) solo
   * puede apuntar a un audio que ese usuario subió para esa emergencia y que exista en el
   * almacenamiento. Antes cualquiera podía referenciar el audio de otra persona.
   */
  private async resolveOwnAudioKey(pathAudio: string, userId: string, emergencyId: string): Promise<string> {
    const key = audioKeyFromPath(pathAudio);
    if (!key.startsWith(`${AUDIO_FOLDER}/${userId}/${emergencyId}/`) || !(await this.storageService.exists(key))) {
      throw new BadRequestException('El audio indicado no existe o no pertenece a este usuario y emergencia.');
    }
    return key;
  }

  /**
   * La duración se mide en el archivo: decide si la nota se analiza con IA. Si no se puede medir,
   * queda la que declaró el cliente.
   */
  private async measureDuration(audio: AudioEntity): Promise<void> {
    const key = audio.pathAudio;
    const mimeType = AUDIO_TYPES[path.extname(key).toLowerCase()] ?? 'application/octet-stream';
    const { stream } = await this.storageService.get(key);
    const measured = await measureAudioSeconds(await buffer(stream), mimeType);
    if (measured) audio.duration = measured;
  }

  /** Guarda el audio y, con la IA encendida, encola su transcripción en la misma transacción. */
  private async saveAudio(manager: EntityManager, audio: AudioEntity): Promise<AudioEntity> {
    const saved = await manager.save(audio);
    await this.aiJobs.enqueueAudio(manager, saved.id, Number(saved.duration) || null);
    return saved;
  }

  public async findOne(id: string): Promise<ActionEntity> {
    this.logger.log(`[findOne] Buscando acción. id=${id}`);
    try {
      const action: ActionEntity = await this.actionRepository.findOne({
        where: { id, isDeleted: false },
        relations: ['emergency', 'user', 'audio'],
      });
      if (!action) {
        this.logger.warn(`[findOne] Acción no encontrada. id=${id}`);
        throw new NotFoundException('Acción no encontrada.');
      }
      this.logger.log(`[findOne] Acción encontrada. id=${action.id}`);
      return action;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async create(
    createActionDto: CreateActionDto,
    userId: string,
    userRole?: string,
  ): Promise<ActionEntity> {
    this.logger.log(
      `[create] Registrando acción en bitácora. emergencyId=${createActionDto.emergency}, userId=${userId}, hasAudio=${!!createActionDto.audio}, clientGeneratedId=${createActionDto.clientGeneratedId ?? 'N/A'}`,
    );
    try {
      // 1. Verificación de idempotencia offline
      if (createActionDto.clientGeneratedId) {
        const existing = await this.actionRepository.findOne({
          where: { clientGeneratedId: createActionDto.clientGeneratedId },
          relations: ['emergency', 'user', 'audio'],
        });
        if (existing) {
          this.logger.warn(
            `[create] Idempotencia: Acción con clientGeneratedId ${createActionDto.clientGeneratedId} ya procesada. Retornando id=${existing.id}`,
          );
          return existing;
        }
      }

      const { emergency, audio, ...createAction } = createActionDto;
      const emergencyEntity = await this.emergencyService.findOne(emergency);
      this.emergencyService.assertEditable(emergencyEntity);
      if (userRole) {
        await this.emergencyAccessService.assertMember(
          emergencyEntity.id,
          userId,
          userRole,
        );
      }
      const user = await this.userService.findOne(userId);

      let newAudio: AudioEntity | undefined = undefined;

      if (audio) {
        const pathAudio = await this.resolveOwnAudioKey(audio.pathAudio, userId, emergencyEntity.id);
        this.logger.log(`[create] Guardando registro de audio asociado. key=${pathAudio}`);
        newAudio = this.audioRepository.create({
          pathAudio,
          duration: audio.duration ?? 0,
          processed: audio.processed ?? false,
          fileName: audio.fileName,
          mimeType: audio.mimeType,
          sizeBytes: audio.sizeBytes,
          transcription: audio.transcription,
          clientGeneratedId: audio.clientGeneratedId,
          emergency: emergencyEntity,
          user: user,
        });
      }

      const action = this.actionRepository.create({
        ...(createActionDto.clientGeneratedId ? { id: createActionDto.clientGeneratedId } : {}),
        ...createAction,
        source: newAudio ? 'voice' : 'manual',
        emergency: { id: emergencyEntity.id },
        user: user,
      });

      if (newAudio) await this.measureDuration(newAudio);
      // Audio, trabajo de IA y acción, todo o nada.
      const savedAction = await this.actionRepository.manager.transaction(async (manager) => {
        if (newAudio) action.audio = await this.saveAudio(manager, newAudio);
        return manager.save(action);
      });
      this.logger.log(`[create] Acción de bitácora registrada con éxito. id=${savedAction.id}, emergencyId=${emergencyEntity.id}`);
      return await this.findOne(savedAction.id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async attachAudioToAction(
    actionId: string,
    createAudioDto: CreateAudioDto,
    userId: string,
    userRole?: string,
  ): Promise<ActionEntity> {
    this.logger.log(`[attachAudioToAction] Adjuntando audio a acción. actionId=${actionId}, userId=${userId}`);
    try {
      const action = await this.findOne(actionId);
      if (action.emergency) {
        this.emergencyService.assertEditable(action.emergency);
        if (userRole) {
          await this.emergencyAccessService.assertMember(
            action.emergency.id,
            userId,
            userRole,
          );
        }
      }
      const user = await this.userService.findOne(userId);
      const pathAudio = await this.resolveOwnAudioKey(createAudioDto.pathAudio, userId, action.emergency?.id);

      const audio = this.audioRepository.create({
        ...createAudioDto,
        pathAudio,
        emergency: action.emergency,
        user: user,
        action: action,
      });

      action.source = 'voice';
      await this.measureDuration(audio);
      await this.actionRepository.manager.transaction(async (manager) => {
        action.audio = await this.saveAudio(manager, audio);
        await manager.save(action);
      });

      this.logger.log(`[attachAudioToAction] Audio adjuntado exitosamente. actionId=${actionId}, audioId=${action.audio.id}`);
      return await this.findOne(action.id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async update(
    id: string,
    updateActionDto: CreateActionDto,
    userId?: string,
    userRole?: string,
  ): Promise<ActionEntity> {
    this.logger.log(`[update] Actualizando acción. id=${id}`);
    try {
      const { emergency, audio, ...updateAction } = updateActionDto;
      const action = await this.findOne(id);
      if (action.emergency) {
        this.emergencyService.assertEditable(action.emergency);
        if (userId && userRole) {
          await this.emergencyAccessService.assertMember(
            action.emergency.id,
            userId,
            userRole,
          );
        }
      }
      await this.actionRepository.update(action.id, updateAction);
      this.logger.log(`[update] Acción actualizada con éxito. id=${id}`);
      this.realtimeService?.notifyEmergency(action.emergency?.id, 'action', 'update', action.id);
      return await this.findOne(id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async delete(
    id: string,
    userId?: string,
    userRole?: string,
  ): Promise<void> {
    this.logger.log(`[delete] Eliminando acción. id=${id}`);
    try {
      const action = await this.findOne(id);
      if (action.emergency) {
        this.emergencyService.assertEditable(action.emergency);
        if (userId && userRole) {
          await this.emergencyAccessService.assertMember(
            action.emergency.id,
            userId,
            userRole,
          );
        }
      }
      const deletedAction = await this.actionRepository.update(action.id, {
        isDeleted: true,
      });
      if (deletedAction.affected === 0) {
        this.logger.warn(`[delete] Acción no eliminada. id=${id}`);
        throw new BadRequestException('Acción no eliminada.');
      }
      this.logger.log(`[delete] Acción eliminada exitosamente. id=${id}`);
      this.realtimeService?.notifyEmergency(action.emergency?.id, 'action', 'delete', action.id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async findByEmergency(emergencyId: string): Promise<ActionEntity[]> {
    this.logger.log(`[findByEmergency] Listando acciones para emergencia ${emergencyId}`);
    try {
      const items = await this.actionRepository.find({
        where: { emergency: { id: emergencyId }, isDeleted: false },
        relations: ['emergency', 'user', 'audio'],
        order: { date: 'ASC', hour: 'ASC' },
      });
      this.logger.log(`[findByEmergency] Encontradas ${items.length} acciones para emergencia ${emergencyId}`);
      return items;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /** Archivo de un audio de bitácora, desde el almacenamiento (la clave se valida al leerla). */
  public async getAudioFile(audioId: string): Promise<AudioFile> {
    this.logger.log(`[getAudioFile] Buscando audio. id=${audioId}`);
    try {
      const audio = await this.audioRepository.findOne({
        where: { id: audioId, isDeleted: false },
      });
      if (!audio) throw new NotFoundException('Audio no encontrado.');

      let key: string;
      try {
        key = audioKeyFromPath(audio.pathAudio);
      } catch {
        this.logger.warn(`[getAudioFile] Ruta de audio inválida en la base. id=${audioId}`);
        throw new NotFoundException('Audio no encontrado.');
      }
      if (!(await this.storageService.exists(key))) {
        this.logger.warn(`[getAudioFile] Archivo inexistente en el almacenamiento. id=${audioId}`);
        throw new NotFoundException('El archivo de audio no está disponible.');
      }
      // El tipo sale de la extensión guardada, no del MIME que declaró el cliente al subirlo.
      return {
        object: await this.storageService.get(key),
        mimeType: AUDIO_TYPES[path.extname(key).toLowerCase()] ?? 'application/octet-stream',
        fileName: audio.fileName || path.basename(key),
      };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }
}
