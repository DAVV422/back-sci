import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AuthGuard, RolesGuard } from '../../auth/guards';
import { GetUser } from '../../auth/decorators';
import { SyncService } from '../services/sync.service';
import { SyncBatchDto, SyncOperationResult } from '../dto/sync-batch.dto';
import { ApiResponse } from '../interfaces/responseMessage.interface';

@ApiTags('Sync')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Controller('sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Post('batch')
  @ApiOperation({
    summary: 'Sincronizar cola de operaciones offline del dispositivo (T4.1 - T4.5)',
  })
  async processBatch(
    @Body() syncBatchDto: SyncBatchDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<{ results: SyncOperationResult[] }>> {
    const results = await this.syncService.processBatch(
      syncBatchDto,
      userId,
      userRole,
    );
    return {
      success: true,
      statusCode: 200,
      message: 'Sincronización por lote procesada.',
      data: { results },
    };
  }

  @Get('catalogs')
  @ApiOperation({
    summary: 'Descargar catálogos completos o diferenciales para trabajo offline (T4.6.1)',
  })
  async getCatalogs(
    @Query('since') since?: string,
  ): Promise<ApiResponse<any>> {
    const data = await this.syncService.getCatalogs(since);
    return {
      success: true,
      statusCode: 200,
      data,
    };
  }

  @Get('emergencies')
  @ApiOperation({
    summary: 'Listar emergencias abiertas del usuario para descarga offline (T4.6.2)',
  })
  async getEmergencies(
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<any[]>> {
    const data = await this.syncService.getMyEmergencies(userId, userRole);
    return {
      success: true,
      statusCode: 200,
      data,
    };
  }

  @Get('emergency/:id')
  @ApiOperation({
    summary: 'Descargar contenido completo o diferencial de una emergencia para offline (T4.6.3)',
  })
  async getEmergency(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
    @Query('since') since?: string,
  ): Promise<ApiResponse<any>> {
    const data = await this.syncService.getEmergencyBundle(id, userId, userRole, since);
    return {
      success: true,
      statusCode: 200,
      data,
    };
  }
}
