import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { lastValueFrom } from 'rxjs';
import { RolesGuard } from '../auth/guards';
import { ROLES } from '../common/constants';
import {
  CsvExportInterceptor,
  buildCsvContent,
  formatCsvCell,
} from './interceptors/csv-export.interceptor';
import { ReportController } from './report.controller';
import {
  bucketLocalPeriod,
  localDayStartToUtc,
  resolveReportFilters,
} from './utils/period.util';

describe('T3.1 — Base del módulo de reportes', () => {
  describe('Permisos del controlador (RolesGuard)', () => {
    const guard = new RolesGuard(new Reflector());
    const methods: (keyof ReportController)[] = [
      'getEmergenciesVolume',
      'getEmergenciesByType',
      'getEmergenciesCancellations',
      'getEmergenciesHeatmap',
      'getEmergenciesByZone',
      'getEmergenciesSimultaneity',
      'getEmergenciesDuration',
      'getEmergenciesResponseTime',
      'getVictimsByTriage',
      'getVictimsDemographics',
      'getVictimsTransfers',
      'getVictimsTriageEvolution',
      'getVictimsDeceased',
      'getVictimsPending207',
      'getPersonnelParticipation',
      'getPersonnelCharges',
      'getPersonnelFatigue',
      'getPersonnelAvailability',
      'getPersonnelCommandTransfers',
      'getResourcesMostDispatched',
      'getResourcesNotReturned',
      'getResourcesCriticalStock',
      'getResourcesUsageTime',
      'getResourcesVehicles',
      'getQuality',
    ];

    const contextFor = (method: keyof ReportController, roleUser: ROLES): ExecutionContext =>
      ({
        getHandler: () => ReportController.prototype[method],
        getClass: () => ReportController,
        switchToHttp: () => ({ getRequest: () => ({ roleUser }) }),
      }) as unknown as ExecutionContext;

    it.each([ROLES.BASIC, ROLES.ADVANCED])(
      'rechaza a %s con 403 en todas las rutas de reportes',
      (role) => {
        for (const method of methods) {
          expect(() => guard.canActivate(contextFor(method, role))).toThrow(ForbiddenException);
        }
      },
    );

    it.each([ROLES.MANAGER, ROLES.ADMIN, ROLES.SUADMIN])(
      'permite a %s en todas las rutas de reportes',
      (role) => {
        for (const method of methods) {
          expect(guard.canActivate(contextFor(method, role))).toBe(true);
        }
      },
    );
  });

  describe('period.util — Zona horaria America/La_Paz (UTC-4)', () => {
    it('una emergencia del 30/11 a las 22:00 en Bolivia (01/12 02:00 UTC) cuenta en noviembre, no en diciembre', () => {
      // 30 de noviembre a las 22:00 en Bolivia (UTC-4) es 2026-12-01T02:00:00Z
      const emergencyAt = new Date('2026-12-01T02:00:00.000Z');
      expect(bucketLocalPeriod(emergencyAt, 'day', 'America/La_Paz')).toBe('2026-11-30');
      expect(bucketLocalPeriod(emergencyAt, 'month', 'America/La_Paz')).toBe('2026-11');
      expect(bucketLocalPeriod(emergencyAt, 'week', 'America/La_Paz')).toBe('2026-11-30'); // lunes 30/11/2026

      const novFilters = resolveReportFilters(
        { from: '2026-11-01', to: '2026-11-30' },
        new Date('2026-12-05T12:00:00Z'),
        'America/La_Paz',
      );
      expect(novFilters.fromUtc.toISOString()).toBe('2026-11-01T04:00:00.000Z');
      expect(novFilters.toExclusiveUtc.toISOString()).toBe('2026-12-01T04:00:00.000Z');
      expect(emergencyAt.getTime() >= novFilters.fromUtc.getTime()).toBe(true);
      expect(emergencyAt.getTime() < novFilters.toExclusiveUtc.getTime()).toBe(true);
    });

    it('rechaza rangos invertidos o mayores a 3 años', () => {
      expect(() =>
        resolveReportFilters({ from: '2026-12-10', to: '2026-12-01' }),
      ).toThrow(BadRequestException);

      expect(() =>
        resolveReportFilters({ from: '2022-01-01', to: '2026-12-01' }),
      ).toThrow(BadRequestException);
    });

    it('convierte el inicio del día local a UTC', () => {
      expect(localDayStartToUtc('2026-11-30', 'America/La_Paz').toISOString()).toBe(
        '2026-11-30T04:00:00.000Z',
      );
    });
  });

  describe('CsvExportInterceptor — BOM, separador ; y escape de fórmulas', () => {
    it('prefija con comilla simple los valores que empiezan con =, +, - o @ (sin alterar números negativos)', () => {
      expect(formatCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
      expect(formatCsvCell('+1+1')).toBe("'+1+1");
      expect(formatCsvCell('-cmd|...')).toBe("'-cmd|...");
      expect(formatCsvCell('@IMPORT')).toBe("'@IMPORT");
      expect(formatCsvCell('-68.1193')).toBe('-68.1193');
      expect(formatCsvCell('Incendio; forestal "A"')).toBe('"Incendio; forestal ""A"""');
    });

    it('genera CSV con UTF-8 BOM y separador ;', () => {
      const csv = buildCsvContent(
        [
          { key: 'typeName', header: 'Tipo de emergencia' },
          { key: 'count', header: 'Cantidad' },
        ],
        [
          { typeName: 'Incendio forestal', count: 7 },
          { typeName: '=HYPERLINK("http://evil")', count: 1 },
        ],
      );
      expect(csv.startsWith('\uFEFF')).toBe(true);
      const lines = csv.slice(1).trim().split('\r\n');
      expect(lines[0]).toBe('Tipo de emergencia;Cantidad');
      expect(lines[1]).toBe('Incendio forestal;7');
      expect(lines[2]).toBe('"\'=HYPERLINK(""http://evil"")";1');
    });

    it('cuando format=csv, envía el adjunto y registra export.report_csv en AuditLogService', async () => {
      const audit = { log: jest.fn().mockResolvedValue(undefined) };
      const interceptor = new CsvExportInterceptor(audit as any);
      const headers: Record<string, string> = {};
      let sentBody = '';
      const res = {
        status: jest.fn().mockReturnThis(),
        setHeader: jest.fn((k: string, v: string) => {
          headers[k] = v;
        }),
        send: jest.fn((body: string) => {
          sentBody = body;
        }),
      };
      const req = {
        query: { format: 'csv', table: 'by-type' },
        path: '/api/report/emergencies/by-type',
        idUser: 'user-1',
        roleUser: 'manager',
        ip: '127.0.0.1',
      };
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => req,
          getResponse: () => res,
        }),
      } as unknown as ExecutionContext;

      const envelope: any = {
        filters: { from: '2026-11-01', to: '2026-11-30', timezone: 'America/La_Paz', groupBy: 'day' },
        dataSince: {},
        data: {},
      };
      Object.defineProperty(envelope, '__csvTables', {
        value: {
          'by-type': {
            filenamePrefix: 'reporte-emergencias-por-tipo',
            columns: [
              { key: 'typeName', header: 'Tipo de emergencia' },
              { key: 'count', header: 'Cantidad' },
            ],
            rows: [{ typeName: 'Rescate vehicular', count: 4 }],
          },
        },
      });

      await lastValueFrom(interceptor.intercept(ctx, { handle: () => of(envelope) }));

      expect(headers['Content-Type']).toContain('text/csv');
      expect(headers['Content-Disposition']).toBe(
        'attachment; filename="reporte-emergencias-por-tipo-2026-11.csv"',
      );
      expect(sentBody.startsWith('\uFEFF')).toBe(true);
      expect(sentBody).toContain('Rescate vehicular;4');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          userRole: 'manager',
          entityName: 'export.report_csv',
        }),
      );
    });
  });
});
