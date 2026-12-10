import {
  Body,
  Controller,
  Get,
  Delete,
  Param,
  UseGuards,
  ParseUUIDPipe,
  Query,
  Patch,
  Post,
  BadRequestException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';

import { RolesAccess, GetUser } from '../../../auth/decorators';
import { AuthGuard, RolesGuard } from '../../../auth/guards';
import { QueryDto } from '../../../common/dto/query.dto';
import {
  CreateEmergencyDto,
  UpdateEmergencyDto,
  ChangeEmergencyStateDto,
  AssignCommanderDto,
  TransferCommandDto,
  MarkArrivalDto,
} from '../dto/';
import {
  EmergencyService,
  PendingForms,
  TransferReadiness,
  ZONE_SUGGEST_FIELDS,
  ZoneSuggestField,
} from './../services/emergency.service';
import { Department } from '../enums/department.enum';
import { ApiResponse } from '../../../common/interfaces/responseMessage.interface';
import { ROLES } from '../../../common/constants';
import { EmergencyEntity } from '../entities/emergency.entity';
import { EmergencyStateChangeEntity } from '../entities/emergency-state-change.entity';
import { EmergencyFinalReport, EmergencyFinalReportService, ReportLogOption } from '../services/emergency-report.service';

@ApiTags('Emergency')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Controller('emergency')
export class EmergencyController {
  constructor(
    private readonly emergencyService: EmergencyService,
    private readonly finalReport: EmergencyFinalReportService,
  ) {}

  @Post()
  async createEmergency(
    @Body() createEmergencyDto: CreateEmergencyDto,
    @GetUser('id') userId: string,
  ): Promise<ApiResponse<EmergencyEntity>> {
    return {
      success: true,
      statusCode: 201,
      data: await this.emergencyService.create(createEmergencyDto, userId),
    };
  }

  @Get()
  public async findAll(
    @Query() queryDto: QueryDto,
  ): Promise<ApiResponse<EmergencyEntity[]>> {
    const { items, total } = await this.emergencyService.findAll(queryDto);
    return {
      success: true,
      statusCode: 200,
      data: items,
      meta: {
        total,
        limit: queryDto.limit ?? items.length,
        offset: queryDto.offset ?? 0,
      },
    };
  }

  /** Autocompletado de municipio y distrito (T1.3): cualquier usuario con sesión. Antes de `:id`. */
  @ApiQuery({ name: 'field', enum: ZONE_SUGGEST_FIELDS })
  @ApiQuery({ name: 'department', enum: Department, required: false })
  @ApiQuery({ name: 'search', type: 'string', required: false })
  @Get('zones/suggest')
  public async suggestZone(
    @Query('field') field: ZoneSuggestField,
    @Query('search') search?: string,
    @Query('department') department?: string,
  ): Promise<ApiResponse<string[]>> {
    if (department && !Object.values(Department).includes(department as Department)) {
      throw new BadRequestException('department: debe ser uno de los nueve departamentos.');
    }
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyService.suggestZone(field, search ?? '', department),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Get(':id')
  public async findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiResponse<EmergencyEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyService.findOne(id),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Patch(':id')
  public async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateEmergencyDto: UpdateEmergencyDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<EmergencyEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyService.update(
        id,
        updateEmergencyDto,
        userId,
        userRole,
      ),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Patch(':id/state')
  public async changeState(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() changeStateDto: ChangeEmergencyStateDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<EmergencyEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyService.changeState(
        id,
        changeStateDto,
        userId,
        userRole,
      ),
    };
  }

  /** Primer arribo a la escena (T1.4): CI activo o manager+, con la emergencia abierta. */
  @ApiParam({ name: 'id', type: 'string' })
  @Patch(':id/arrival')
  public async markArrival(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkArrivalDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<EmergencyEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyService.markArrival(id, dto, userId, userRole),
    };
  }

  /** Línea de tiempo de estados: mismos permisos de lectura que la emergencia. */
  @ApiParam({ name: 'id', type: 'string' })
  @Get(':id/state-history')
  public async stateHistory(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiResponse<EmergencyStateChangeEntity[]>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyService.getStateHistory(id),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Post(':id/attend/assign-commander')
  public async assignCommander(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() assignCommanderDto: AssignCommanderDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<EmergencyEntity>> {
    const data = await this.emergencyService.assignCommander(
      id,
      assignCommanderDto,
      userId,
      userRole,
    );
    return {
      success: true,
      statusCode: 200,
      message: 'Comandante de Incidente inicial asignado exitosamente.',
      data,
    };
  }

  /**
   * Informe completo de la emergencia (T8.8): el CI (vigente o de algún mando) o manager+.
   * `?log=all|manual` incluye la bitácora; `?patients=true` el detalle por paciente (con permiso);
   * `?images=false` omite las imágenes oficiales.
   */
  @ApiParam({ name: 'id', type: 'string' })
  @ApiQuery({ name: 'log', required: false, enum: ['none', 'all', 'manual'] })
  @ApiQuery({ name: 'patients', required: false, type: Boolean })
  @ApiQuery({ name: 'images', required: false, type: Boolean })
  @Get(':id/report')
  public async report(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('log') log: string | undefined,
    @Query('patients') patients: string | undefined,
    @Query('images') images: string | undefined,
    @GetUser('id') userId: string,
    @GetUser('role') role: string,
  ): Promise<ApiResponse<EmergencyFinalReport>> {
    const options = {
      log: (['all', 'manual'].includes(log ?? '') ? log : 'none') as ReportLogOption,
      patients: patients === 'true',
      images: images !== 'false',
    };
    return { success: true, statusCode: 200, data: await this.finalReport.build(id, { id: userId, role }, options) };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Get(':id/close-readiness')
  public async closeReadiness(@Param('id', ParseUUIDPipe) id: string) {
    return { success: true, statusCode: 200, data: await this.emergencyService.getCloseReadiness(id) };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Get(':id/forms/pending')
  public async findPendingForms(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiResponse<TransferReadiness>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.emergencyService.getTransferReadiness(id),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Post(':id/forms/finalize-all')
  public async finalizeAllForms(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<PendingForms>> {
    return {
      success: true,
      statusCode: 200,
      message: 'Formularios finalizados. Ya no se pueden cargar datos en ellos.',
      data: await this.emergencyService.finalizeAllForms(id, userId, userRole),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Post(':id/attend/transfer-command')
  public async transferCommand(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() transferCommandDto: TransferCommandDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<EmergencyEntity>> {
    const data = await this.emergencyService.transferCommand(
      id,
      transferCommandDto,
      userId,
      userRole,
    );
    return {
      success: true,
      statusCode: 200,
      message: 'Traspaso de mando completado exitosamente.',
      data,
    };
  }

  @RolesAccess(ROLES.ADMIN)
  @ApiParam({ name: 'id', type: 'string' })
  @Delete(':id')
  public async delete(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiResponse<null>> {
    return await this.emergencyService.delete(id);
  }
}
