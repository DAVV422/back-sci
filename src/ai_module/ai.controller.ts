import { Controller, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RolesAccess } from '../auth/decorators';
import { AuthGuard, RolesGuard } from '../auth/guards';
import { ROLES } from '../common/constants';
import { ApiResponse } from '../common/interfaces/responseMessage.interface';
import { AiJobService } from './queue/ai-job.service';

@ApiTags('AI')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Controller('ai')
export class AiController {
  constructor(private readonly jobs: AiJobService) {}

  @Post('audio/:id/retry')
  @HttpCode(200)
  @RolesAccess(ROLES.MANAGER)
  @ApiOperation({ summary: 'Volver a procesar una nota de voz que falló (manager o superior)' })
  async retry(@Param('id', ParseUUIDPipe) id: string): Promise<ApiResponse<null>> {
    await this.jobs.retry(id);
    return { success: true, statusCode: 200, message: 'La nota de voz volvió a la cola.', data: null };
  }
}
