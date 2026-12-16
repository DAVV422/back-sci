import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CommonModule } from '../common/common.module';
import { AudioEntity } from '../incident_module/action/entities/audio.entity';
import { UserModule } from '../user/user.module';
import { AiController } from './ai.controller';
import { AiModule } from './ai.module';
import { AiWorkerService } from './queue/ai-worker.service';
import { STAGE_HANDLERS, StageHandler } from './stages/stage-handler.interface';
import { TranscribeStage } from './stages/transcribe.stage';
import { VocabularyService } from './stages/vocabulary.service';
import { ChargeEntity } from '../sci_module/charges/entities/charges.entity';
import { HealthFacilityEntity } from '../victim_registry_module/health-facility/entities/health-facility.entity';

/**
 * Procesa la cola. Va aparte de `AiModule`, que la bitácora importa para encolar: así no hay un ciclo
 * entre los dos. Solo se toman trabajos de las etapas listadas; `extract` espera en la cola a T5.5.
 */
@Module({
  imports: [TypeOrmModule.forFeature([AudioEntity, ChargeEntity, HealthFacilityEntity]), AiModule, CommonModule, UserModule],
  controllers: [AiController],
  providers: [
    AiWorkerService,
    TranscribeStage,
    VocabularyService,
    { provide: STAGE_HANDLERS, inject: [TranscribeStage], useFactory: (...handlers: StageHandler[]) => handlers },
  ],
})
export class AiWorkerModule {}
