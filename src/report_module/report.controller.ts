import { Controller, Get, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RolesAccess } from '../auth/decorators';
import { AuthGuard, RolesGuard } from '../auth/guards';
import { ROLES } from '../common/constants';
import { ReportFilterDto } from './dto/report-filter.dto';
import { CsvExportInterceptor } from './interceptors/csv-export.interceptor';
import { EmergencyReportService } from './services/emergency-report.service';
import { PersonnelReportService } from './services/personnel-report.service';
import { ResourceReportService } from './services/resource-report.service';
import { VictimReportService } from './services/victim-report.service';

/**
 * Módulo de reportes internos (Fase 3, decisión 37):
 * - Visible únicamente para `manager`, `admin` y `suadmin` (sin elevación táctica).
 * - Solo lectura y datos agregados.
 * - Soporta `?format=csv` (y `&table=<nombre>` cuando hay más de una tabla) mediante `CsvExportInterceptor`.
 */
@ApiTags('Report')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@RolesAccess(ROLES.MANAGER)
@UseInterceptors(CsvExportInterceptor)
@Controller('report')
export class ReportController {
  constructor(
    private readonly emergencyReportService: EmergencyReportService,
    private readonly victimReportService: VictimReportService,
    private readonly personnelReportService: PersonnelReportService,
    private readonly resourceReportService: ResourceReportService,
  ) {}

  // --- §1 Emergencias (T3.2) ---

  @Get('emergencies/volume')
  @ApiOperation({ summary: 'Emergencias por estado y serie por periodo local' })
  getEmergenciesVolume(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getVolume(filter);
  }

  @Get('emergencies/by-type')
  @ApiOperation({ summary: 'Emergencias por tipo del catálogo y variación frente al periodo anterior' })
  getEmergenciesByType(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getByType(filter);
  }

  @Get('emergencies/cancellations')
  @ApiOperation({ summary: 'Tasa de cancelación y motivos más frecuentes' })
  getEmergenciesCancellations(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getCancellations(filter);
  }

  @Get('emergencies/heatmap')
  @ApiOperation({ summary: 'Mapa de calor día de la semana × hora del día en la zona de la institución' })
  getEmergenciesHeatmap(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getHeatmap(filter);
  }

  @Get('emergencies/by-zone')
  @ApiOperation({ summary: 'Emergencias por departamento y municipio, más puntos georreferenciados' })
  getEmergenciesByZone(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getByZone(filter);
  }

  @Get('emergencies/simultaneity')
  @ApiOperation({ summary: 'Pico de emergencias activas simultáneamente por periodo' })
  getEmergenciesSimultaneity(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getSimultaneity(filter);
  }

  @Get('emergencies/duration')
  @ApiOperation({ summary: 'Duración de activación a cierre (mediana, P90 y máximo) por tipo' })
  getEmergenciesDuration(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getDuration(filter);
  }

  @Get('emergencies/response-time')
  @ApiOperation({ summary: 'Tiempos de respuesta (reporte → activación → primer arribo) por tipo y zona' })
  getEmergenciesResponseTime(@Query() filter: ReportFilterDto) {
    return this.emergencyReportService.getResponseTime(filter);
  }

  // --- §2 Víctimas (T3.3) ---

  @Get('victims/by-triage')
  @ApiOperation({ summary: 'Víctimas únicas por clasificación de triage vigente, por periodo y por tipo' })
  getVictimsByTriage(@Query() filter: ReportFilterDto) {
    return this.victimReportService.getByTriage(filter);
  }

  @Get('victims/demographics')
  @ApiOperation({ summary: 'Víctimas por sexo y rango de edad (solo agregados)' })
  getVictimsDemographics(@Query() filter: ReportFilterDto) {
    return this.victimReportService.getDemographics(filter);
  }

  @Get('victims/transfers')
  @ApiOperation({ summary: 'Traslados por centro de salud de destino y por medio' })
  getVictimsTransfers(@Query() filter: ReportFilterDto) {
    return this.victimReportService.getTransfers(filter);
  }

  @Get('victims/triage-evolution')
  @ApiOperation({ summary: 'Evolución del triage entre primera y última evaluación' })
  getVictimsTriageEvolution(@Query() filter: ReportFilterDto) {
    return this.victimReportService.getTriageEvolution(filter);
  }

  @Get('victims/deceased')
  @ApiOperation({ summary: 'Fallecidos (clasificación negro vigente) por tipo de emergencia' })
  getVictimsDeceased(@Query() filter: ReportFilterDto) {
    return this.victimReportService.getDeceased(filter);
  }

  @Get('victims/pending-207')
  @ApiOperation({ summary: 'Emergencias cerradas con víctimas y planillas F207 sin finalizar' })
  getVictimsPending207(@Query() filter: ReportFilterDto) {
    return this.victimReportService.getPending207(filter);
  }

  // --- §3 Personal y participación (T3.4) ---

  @Get('personnel/participation')
  @ApiOperation({ summary: 'Emergencias, horas de participación y cargos ocupados por persona' })
  getPersonnelParticipation(@Query() filter: ReportFilterDto) {
    return this.personnelReportService.getParticipation(filter);
  }

  @Get('personnel/charges')
  @ApiOperation({ summary: 'Veces que cada persona ocupó cada cargo SCI' })
  getPersonnelCharges(@Query() filter: ReportFilterDto) {
    return this.personnelReportService.getCharges(filter);
  }

  @Get('personnel/fatigue')
  @ApiOperation({ summary: 'Tramos continuos en una misma emergencia por encima del umbral de horas' })
  getPersonnelFatigue(@Query() filter: ReportFilterDto) {
    return this.personnelReportService.getFatigue(filter);
  }

  @Get('personnel/availability')
  @ApiOperation({ summary: 'Personal en servicio y fuera de servicio por día local' })
  getPersonnelAvailability(@Query() filter: ReportFilterDto) {
    return this.personnelReportService.getAvailability(filter);
  }

  @Get('personnel/command-transfers')
  @ApiOperation({ summary: 'Traspasos de mando por emergencia y duración media en el mando' })
  getPersonnelCommandTransfers(@Query() filter: ReportFilterDto) {
    return this.personnelReportService.getCommandTransfers(filter);
  }

  // --- §4 Recursos e inventario y §5 Calidad del proceso (T3.5) ---

  @Get('resources/most-dispatched')
  @ApiOperation({ summary: 'Equipos más despachados en total y por tipo de emergencia' })
  getResourcesMostDispatched(@Query() filter: ReportFilterDto) {
    return this.resourceReportService.getMostDispatched(filter);
  }

  @Get('resources/not-returned')
  @ApiOperation({ summary: 'Unidades en uso ahora y no devueltas tras el cierre de la emergencia' })
  getResourcesNotReturned(@Query() filter: ReportFilterDto) {
    return this.resourceReportService.getNotReturned(filter);
  }

  @Get('resources/critical-stock')
  @ApiOperation({ summary: 'Equipos con stock disponible por debajo de su mínimo configurado' })
  getResourcesCriticalStock(@Query() filter: ReportFilterDto) {
    return this.resourceReportService.getCriticalStock(filter);
  }

  @Get('resources/usage-time')
  @ApiOperation({ summary: 'Tiempo de uso (despacho → devolución) por equipo: mediana y máximo' })
  getResourcesUsageTime(@Query() filter: ReportFilterDto) {
    return this.resourceReportService.getUsageTime(filter);
  }

  @Get('resources/vehicles')
  @ApiOperation({ summary: 'Uso de vehículos: despachos y horas fuera de base' })
  getResourcesVehicles(@Query() filter: ReportFilterDto) {
    return this.resourceReportService.getVehicles(filter);
  }

  @Get('quality')
  @ApiOperation({ summary: 'Indicadores de calidad del proceso SCI (§5)' })
  getQuality(@Query() filter: ReportFilterDto) {
    return this.resourceReportService.getQuality(filter);
  }
}
