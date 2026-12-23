import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { GetUser, RolesAccess } from '../../auth/decorators';
import { AuthGuard, RolesGuard } from '../../auth/guards';
import { ROLES } from '../constants';
import { ApiResponse } from '../interfaces/responseMessage.interface';
import { SystemSettings, SystemSettingsService } from './system-settings.service';
import { UpdateSystemSettingsDto } from './update-system-settings.dto';

/** Parámetros del sistema: **solo el suadmin** (un admin o manager recibe 403). */
@ApiTags('SystemSettings')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@RolesAccess(ROLES.SUADMIN)
@Controller('system-settings')
export class SystemSettingsController {
  constructor(private readonly settings: SystemSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Parámetros vigentes (con sus valores por defecto si no se cambiaron)' })
  async get(): Promise<ApiResponse<SystemSettings & { updatedAt: Date | null }>> {
    return { success: true, statusCode: 200, data: await this.settings.getWithMeta() };
  }

  @Patch()
  @ApiOperation({ summary: 'Cambiar parámetros (solo los enviados)' })
  async update(
    @Body() dto: UpdateSystemSettingsDto,
    @GetUser('id') userId: string,
  ): Promise<ApiResponse<SystemSettings & { updatedAt: Date | null }>> {
    return {
      success: true,
      statusCode: 200,
      message: 'Parámetros guardados.',
      data: await this.settings.update({ images: dto.images, ai: dto.ai }, userId),
    };
  }
}
