import { Inject, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AI_CONFIG, AiConfig, AiStageConfig, readAiConfig } from './config/ai-config';
import { EXTRACTION_PROVIDER } from './interfaces/extraction-provider.interface';
import { STT_PROVIDER } from './interfaces/speech-to-text-provider.interface';
import { createExtractionProvider, createSttProvider } from './providers/provider-registry';
import { AiJobEntity } from './queue/ai-job.entity';
import { AiJobService } from './queue/ai-job.service';

/**
 * Proveedores de IA intercambiables (decisión 8), en la nube o en un servidor propio. El resto del
 * sistema inyecta `STT_PROVIDER` y `EXTRACTION_PROVIDER` sin saber cuál hay detrás.
 * También encola las notas de voz nuevas (`AiJobService`); las procesa `AiWorkerModule`.
 */
@Module({
  imports: [TypeOrmModule.forFeature([AiJobEntity])],
  providers: [
    // `ConfigModule` ya dejó el `.env` en `process.env` al importarse.
    { provide: AI_CONFIG, useFactory: () => readAiConfig() },
    { provide: STT_PROVIDER, inject: [AI_CONFIG], useFactory: (config: AiConfig) => createSttProvider(config) },
    { provide: EXTRACTION_PROVIDER, inject: [AI_CONFIG], useFactory: (config: AiConfig) => createExtractionProvider(config) },
    AiJobService,
  ],
  exports: [AI_CONFIG, STT_PROVIDER, EXTRACTION_PROVIDER, AiJobService],
})
export class AiModule implements OnApplicationBootstrap {
  private readonly logger = new Logger(AiModule.name);

  constructor(@Inject(AI_CONFIG) private readonly config: AiConfig) {}

  onApplicationBootstrap(): void {
    if (!this.config.enabled) return;
    // Ni la clave ni la dirección, que puede llevar credenciales.
    const describe = ({ provider, model }: AiStageConfig) => (model ? `${provider} (${model})` : provider);
    this.logger.log(`IA encendida. Voz a texto: ${describe(this.config.stt)}. Extracción: ${describe(this.config.extraction)}.`);
  }
}
