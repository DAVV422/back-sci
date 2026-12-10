import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EmergencyFinalReportService, geoPoint } from './emergency-report.service';
import { EmergencyAccessService } from './emergency-access.service';
import { DataSinceService } from '../../../report_module/services/data-since.service';

/**
 * Permisos y armado vacío del informe (T8.8). Las piezas de cálculo se prueban en
 * `emergency-report.builder.spec.ts`; el recorrido con datos reales, en el E2E 32.
 */
describe('EmergencyFinalReportService', () => {
  const EMERGENCY = {
    id: 'em-1', code: 'EMG-001', name: 'Prueba', type_name: 'Incendio', state: 'c',
    created_at: '2026-12-09T12:00:00Z', occurred_at: null, first_arrival_at: null, coordinates: '-63.18,-17.78', coordinates_pc: null,
  };
  let query: jest.Mock;
  let access: { assertWasCommanderOrManager: jest.Mock; assertCanViewPatients: jest.Mock };
  let service: EmergencyFinalReportService;

  beforeEach(() => {
    // Primera consulta: la emergencia; el resto (secciones) vacías.
    query = jest.fn().mockImplementation((sql: string) => Promise.resolve(sql.includes('FROM emergency e') && sql.includes('emergency_type') ? [EMERGENCY] : []));
    access = { assertWasCommanderOrManager: jest.fn().mockResolvedValue(undefined), assertCanViewPatients: jest.fn().mockResolvedValue(undefined) };
    const dataSince = { getAttendReleaseCutoff: jest.fn().mockResolvedValue(null) };
    service = new EmergencyFinalReportService(
      { query } as unknown as DataSource,
      access as unknown as EmergencyAccessService,
      dataSince as unknown as DataSinceService,
    );
  });

  const options = { log: 'none' as const, patients: false, images: true };
  const user = { id: 'user-1', role: 'basic' };

  it('emergencia inexistente: 404 antes de validar permisos', async () => {
    query.mockResolvedValue([]);
    await expect(service.build('em-x', user, options)).rejects.toThrow(NotFoundException);
    expect(access.assertWasCommanderOrManager).not.toHaveBeenCalled();
  });

  it('quien nunca fue CI ni es manager+: 403', async () => {
    access.assertWasCommanderOrManager.mockRejectedValue(new ForbiddenException());
    await expect(service.build('em-1', user, options)).rejects.toThrow(ForbiddenException);
  });

  it('sin permiso de pacientes: la opción de detalle se rechaza y sin ella el informe sale con totales', async () => {
    access.assertCanViewPatients.mockRejectedValue(new ForbiddenException());
    await expect(service.build('em-1', user, { ...options, patients: true })).rejects.toThrow(ForbiddenException);
    const report = await service.build('em-1', user, options);
    expect(report.permissions.canViewPatients).toBe(false);
    expect(report.patients).toBeNull();
  });

  it('sin registros: cada sección vacía, sin bitácora si no se pidió, y cancelada no es borrador', async () => {
    const report = await service.build('em-1', user, options);
    expect(report.isDraft).toBe(false);
    expect(report.emergency.coordinates).toEqual([-63.18, -17.78]);
    expect(report.emergency.coordinatesPc).toBeNull();
    expect(report.stateChanges).toEqual([]);
    expect(report.assessment).toBeNull();
    expect(report.commanders).toEqual([]);
    expect(report.personnel).toEqual({ rows: [], totalPeople: 0, totalHours: 0 });
    expect(report.plans).toEqual([]);
    expect(report.lastForm201Id).toBeNull();
    expect(report.victims.total).toBe(0);
    expect(report.log).toBeNull();
    expect(report.images).toEqual([]);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('FROM action'))).toBe(false);
  });

  it('bitácora «solo manuales» excluye las entradas del sistema en la consulta', async () => {
    const report = await service.build('em-1', user, { ...options, log: 'manual' });
    const logSql = query.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes('FROM action'));
    expect(logSql).toContain(`a.source <> 'system'`);
    expect(report.log).toEqual([]);
  });

  it('emergencia abierta: borrador', async () => {
    query.mockImplementation((sql: string) => Promise.resolve(sql.includes('emergency_type') ? [{ ...EMERGENCY, state: 'a' }] : []));
    expect((await service.build('em-1', user, options)).isDraft).toBe(true);
  });

  it('coordenadas: texto de simple-array, arreglo o GeoJSON; lo inválido, null', () => {
    expect(geoPoint('-63.18,-17.78')).toEqual([-63.18, -17.78]);
    expect(geoPoint(['-63.18', '-17.78'])).toEqual([-63.18, -17.78]);
    expect(geoPoint({ type: 'Point', coordinates: [-63.18, -17.78] })).toEqual([-63.18, -17.78]);
    expect(geoPoint('')).toBeNull();
    expect(geoPoint('abc,1')).toBeNull();
  });
});
