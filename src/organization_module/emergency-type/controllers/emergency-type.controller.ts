import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';

import { RolesAccess } from '../../../auth/decorators';
import { AuthGuard, RolesGuard } from '../../../auth/guards';
import { ROLES } from '../../../common/constants';
import { ApiResponse } from '../../../common/interfaces/responseMessage.interface';
import { EmergencyTypeService, EmergencyTypeUsage } from '../services/emergency-type.service';
import { MergeEmergencyTypeDto, RenameEmergencyTypeDto } from '../dto/emergency-type.dto';
import { EmergencyTypeEntity } from '../entities/emergency-type.entity';

@ApiTags('Emergency type')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Controller('emergency-type')
export class EmergencyTypeController {
  constructor(private readonly emergencyTypeService: EmergencyTypeService) {}

  /** Autocompletado del tipo al registrar o editar una emergencia: cualquier usuario con sesión. */
  @ApiQuery({ name: 'search', type: 'string', required: false, description: 'Parte del nombre; sin distinguir tildes' })
  @ApiQuery({ name: 'limit', type: 'number', required: false, description: 'Máximo 20' })
  @Get()
  public async search(
    @Query('search') search?: string,
    @Query('limit') limit?: string,
  ): Promise<ApiResponse<{ id: string; name: string }[]>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyTypeService.search(search ?? '', limit ? Number(limit) || 10 : 10),
    };
  }

  @RolesAccess(ROLES.ADMIN)
  @Get('usage')
  public async usage(): Promise<ApiResponse<EmergencyTypeUsage[]>> {
    return { success: true, statusCode: 200, data: await this.emergencyTypeService.usage() };
  }

  @RolesAccess(ROLES.ADMIN)
  @ApiParam({ name: 'id', type: 'string' })
  @Patch(':id')
  public async rename(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RenameEmergencyTypeDto,
  ): Promise<ApiResponse<EmergencyTypeEntity>> {
    return {
      success: true,
      statusCode: 200,
      message: 'Tipo de emergencia actualizado.',
      data: await this.emergencyTypeService.rename(id, dto.name),
    };
  }

  @RolesAccess(ROLES.ADMIN)
  @ApiParam({ name: 'id', type: 'string', description: 'Tipo que se da de baja' })
  @Post(':id/merge')
  public async merge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MergeEmergencyTypeDto,
  ): Promise<ApiResponse<{ moved: number; into: EmergencyTypeEntity }>> {
    const data = await this.emergencyTypeService.merge(id, dto.intoId);
    return {
      success: true,
      statusCode: 200,
      message: `Tipos fusionados: ${data.moved} emergencias pasaron a «${data.into.name}».`,
      data,
    };
  }
}
