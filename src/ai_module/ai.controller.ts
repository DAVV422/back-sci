import { Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RolesAccess } from '../auth/decorators';
import { AuthGuard, RolesGuard } from '../auth/guards';
import { ROLES } from '../common/constants';
import { ApiResponse } from '../common/interfaces/responseMessage.interface';
import { SystemSettingsService } from '../common/system-settings/system-settings.service';
import { AI_CONFIG, AiConfig } from './config/ai-config';
import { AiJobService } from './queue/ai-job.service';

/** Lo que la app necesita para avisar mientras se graba. */
export interface AiStatusResponse {
  readonly enabled: boolean;
  /** Segundos máximos para analizar una nota con IA; `null` = sin límite. */
  readonly maxAudioSeconds: number | null;
}

@ApiTags('AI')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Controller('ai')
export class AiController {
  constructor(
    private readonly jobs: AiJobService,
    private readonly settings: SystemSettingsService,
    @Inject(AI_CONFIG) private readonly config: AiConfig,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Si las notas de voz se analizan con IA y hasta qué duración (cualquier usuario)' })
  async status(): Promise<ApiResponse<AiStatusResponse>> {
    return {
      success: true,
      statusCode: 200,
      data: { enabled: this.config.enabled, maxAudioSeconds: await this.settings.getAudioLimitSeconds() },
    };
  }

  @Post('audio/:id/retry')
  @HttpCode(200)
  @RolesAccess(ROLES.MANAGER)
  @ApiOperation({ summary: 'Volver a procesar una nota de voz que falló (manager o superior)' })
  async retry(@Param('id', ParseUUIDPipe) id: string): Promise<ApiResponse<null>> {
    await this.jobs.retry(id);
    return { success: true, statusCode: 200, message: 'La nota de voz volvió a la cola.', data: null };
  }
}
