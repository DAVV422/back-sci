import { DataSinceService } from './data-since.service';
import { EmergencyReportService } from './emergency-report.service';
import { buildPersonnelSpans, PersonnelReportService } from './personnel-report.service';
import { ResourceReportService } from './resource-report.service';
import { VictimReportService } from './victim-report.service';

const DEFAULT_SINCE = {
  stateChanges: '2026-11-01',
  firstArrival: '2026-11-01',
  attendRelease: '2026-11-15',
  resourceReturn: '2026-11-01',
  userAvailability: '2026-11-01',
};

function mockDataSince(since = DEFAULT_SINCE): DataSinceService {
  const ds = {
    getDataSince: jest.fn().mockResolvedValue(since),
    wrap: jest.fn(async (filters, data, csvTables, override) => {
      const envelope: any = {
        filters: {
          from: filters.from,
          to: filters.to,
          timezone: filters.timezone,
          groupBy: filters.groupBy,
        },
        dataSince: override ?? since,
        data,
      };
      if (csvTables) {
        Object.defineProperty(envelope, '__csvTables', { value: csvTables, enumerable: false });
      }
      return envelope;
    }),
  };
  return ds as unknown as DataSinceService;
}

describe('T3.2 a T3.5 — Servicios de reportes', () => {
  describe('T3.2 — EmergencyReportService', () => {
    it('calcula volumen, cancelaciones, simultaneidad y devuelve null fuera de dataSince', async () => {
      const query = jest.fn();
      const service = new EmergencyReportService({ query } as any, mockDataSince());

      // 1. Volume
      query
        .mockResolvedValueOnce([
          { period: '2026-11-10', reported: '3', pending: '1', active: '1', finished: '1', canceled: '0' },
          { period: '2026-11-11', reported: '2', pending: '0', active: '0', finished: '1', canceled: '1' },
        ])
        .mockResolvedValueOnce([{ period: '2026-11-10', count: '1' }]);

      const vol = await service.getVolume({ from: '2026-11-01', to: '2026-11-30', groupBy: 'day' });
      expect(vol.data.totals).toEqual({
        reported: 5,
        pending: 1,
        active: 1,
        finished: 2,
        canceled: 1,
        finishedInPeriod: 1,
      });

      // 2. Simultaneity con dos emergencias solapadas entre 14:00 y 15:00
      query.mockResolvedValueOnce([
        { emergency_id: 'e1', to_state: 'a', occurred_at: new Date('2026-11-10T13:00:00Z') },
        { emergency_id: 'e1', to_state: 'f', occurred_at: new Date('2026-11-10T16:00:00Z') },
        { emergency_id: 'e2', to_state: 'a', occurred_at: new Date('2026-11-10T14:00:00Z') },
        { emergency_id: 'e2', to_state: 'f', occurred_at: new Date('2026-11-10T15:00:00Z') },
      ]);
      const sim = await service.getSimultaneity({ from: '2026-11-01', to: '2026-11-30' });
      expect(sim.data.available).toBe(true);
      expect(sim.data.peakActive).toBe(2);
      expect(sim.data.peakAt).toBe('2026-11-10T14:00:00.000Z');

      // 3. Fuera de dataSince (rango octubre, dataSince es 2026-11-01) -> null, no cero
      const oldDur = await service.getDuration({ from: '2026-10-01', to: '2026-10-15' });
      expect(oldDur.data.available).toBe(false);
      expect(oldDur.data.overall.medianMinutes).toBeNull();

      const oldResp = await service.getResponseTime({ from: '2026-10-01', to: '2026-10-15' });
      expect(oldResp.data.available).toBe(false);
      expect(oldResp.data.overall.reportToActivationMedianMinutes).toBeNull();
    });
  });

  describe('T3.3 — VictimReportService (agregados y privacidad)', () => {
    it('calcula evolución de triage (empeoró, mejoró, correcciones desde negro) y nunca expone datos personales', async () => {
      const query = jest.fn();
      const service = new VictimReportService({ query } as any, mockDataSince());

      // Evolución:
      // v1: amarillo -> rojo (empeoró)
      // v2: rojo -> amarillo (mejoró)
      // v3: verde -> verde con 2 evaluaciones (sin cambio)
      // v4: negro -> rojo (corrección de registro, no mejora)
      // v5: amarillo con 1 sola evaluación (sin cambio)
      query.mockResolvedValueOnce([
        { first_class: 'amarillo', last_class: 'rojo', evaluations: '2' },
        { first_class: 'rojo', last_class: 'amarillo', evaluations: '2' },
        { first_class: 'verde', last_class: 'verde', evaluations: '2' },
        { first_class: 'negro', last_class: 'rojo', evaluations: '2' },
        { first_class: 'amarillo', last_class: 'amarillo', evaluations: '1' },
      ]);

      const evo = await service.getTriageEvolution({ from: '2026-11-01', to: '2026-11-30' });
      expect(evo.data).toEqual({
        totalVictims: 5,
        reEvaluatedVictims: 4,
        worsened: 1,
        improved: 1,
        unchanged: 2,
        correctionsFromBlack: 1,
      });

      // byTriage
      query
        .mockResolvedValueOnce([
          { period: '2026-11-10', total: '3', rojo: '1', amarillo: '1', verde: '1', negro: '0' },
        ])
        .mockResolvedValueOnce([
          {
            type_id: 't1',
            type_name: 'Incendio',
            total: '3',
            rojo: '1',
            amarillo: '1',
            verde: '1',
            negro: '0',
          },
        ]);
      const byTriage = await service.getByTriage({ from: '2026-11-01', to: '2026-11-30' });
      expect(byTriage.data.totals).toEqual({ total: 3, rojo: 1, amarillo: 1, verde: 1, negro: 0 });

      // Ninguna respuesta contiene claves sensibles de víctimas
      const serialized = JSON.stringify({ evo, byTriage });
      expect(serialized).not.toMatch(/identifier|cellphone|referenceCellphone/i);
    });
  });

  describe('T3.4 — PersonnelReportService y buildPersonnelSpans', () => {
    const baseEvent = {
      emergency_id: 'emg-1',
      emergency_code: 'EMG-001',
      emergency_name: 'Incendio Centro',
      emergency_state: 'f',
      emergency_closed_at: new Date('2026-11-20T22:00:00Z'),
      user_id: 'u-1',
      user_name: 'Carlos Rojas',
      user_grade: 'Capitán',
      charge_id: 'ch-ei',
      charge_name: 'Integrante EI',
      charge_system_name: 'intervention_team_member',
    };

    it('suma múltiples tramos (10:00-14:00 y 16:00-18:00 = 6 h) y un cambio de cargo no corta las horas pero cuenta dos cargos', () => {
      const { spans } = buildPersonnelSpans(
        [
          {
            ...baseEvent,
            attend_id: 'att-1',
            change_type: 'assigned',
            occurred_at: new Date('2026-11-20T10:00:00Z'),
          },
          {
            ...baseEvent,
            attend_id: 'att-1',
            change_type: 'charge_changed',
            charge_id: 'ch-lumed',
            charge_name: 'Líder Unidad Médica',
            charge_system_name: 'medical_unit_leader',
            occurred_at: new Date('2026-11-20T12:00:00Z'),
          },
          {
            ...baseEvent,
            attend_id: 'att-1',
            change_type: 'released',
            occurred_at: new Date('2026-11-20T14:00:00Z'),
          },
          {
            ...baseEvent,
            attend_id: 'att-2',
            change_type: 'assigned',
            occurred_at: new Date('2026-11-20T16:00:00Z'),
          },
          {
            ...baseEvent,
            attend_id: 'att-2',
            change_type: 'released',
            occurred_at: new Date('2026-11-20T18:00:00Z'),
          },
        ],
        {
          fromUtc: new Date('2026-11-20T00:00:00Z'),
          toExclusiveUtc: new Date('2026-11-21T00:00:00Z'),
          attendReleaseCutoff: new Date('2026-11-15T00:00:00Z'),
        },
      );

      expect(spans).toHaveLength(2);
      const totalHours = spans.reduce((sum, s) => sum + s.clippedHours, 0);
      expect(totalHours).toBe(6);
      expect(spans[0].charges.map((c) => c.chargeName)).toEqual([
        'Integrante EI',
        'Líder Unidad Médica',
      ]);
    });

    it('trata removed antes de T1.7 como fin de tramo que suma horas, y después de T1.7 como asignación anulada (0 h)', () => {
      const cutoff = new Date('2026-11-15T00:00:00Z');
      const { spans } = buildPersonnelSpans(
        [
          // Antes de T1.7: suma 3 h
          {
            ...baseEvent,
            attend_id: 'att-old',
            change_type: 'assigned',
            occurred_at: new Date('2026-11-10T08:00:00Z'),
          },
          {
            ...baseEvent,
            attend_id: 'att-old',
            change_type: 'removed',
            occurred_at: new Date('2026-11-10T11:00:00Z'),
          },
          // Después de T1.7: anulada por error, no genera tramo
          {
            ...baseEvent,
            attend_id: 'att-new',
            change_type: 'assigned',
            occurred_at: new Date('2026-11-18T08:00:00Z'),
          },
          {
            ...baseEvent,
            attend_id: 'att-new',
            change_type: 'removed',
            occurred_at: new Date('2026-11-18T11:00:00Z'),
          },
        ],
        {
          fromUtc: new Date('2026-11-01T00:00:00Z'),
          toExclusiveUtc: new Date('2026-11-30T00:00:00Z'),
          attendReleaseCutoff: cutoff,
        },
      );

      expect(spans).toHaveLength(1);
      expect(spans[0].attendId).toBe('att-old');
      expect(spans[0].clippedHours).toBe(3);
    });

    it('recorta al borde del rango un tramo que empezó antes de from y detecta fatiga (> 12 h continuas)', async () => {
      const fromUtc = new Date('2026-11-20T10:00:00Z');
      const toExclusiveUtc = new Date('2026-11-21T10:00:00Z');
      const { spans } = buildPersonnelSpans(
        [
          {
            ...baseEvent,
            attend_id: 'att-long',
            change_type: 'assigned',
            // Empieza 2 h antes de fromUtc y dura 14 h continuas (08:00 a 22:00)
            occurred_at: new Date('2026-11-20T08:00:00Z'),
          },
          {
            ...baseEvent,
            attend_id: 'att-long',
            change_type: 'released',
            occurred_at: new Date('2026-11-20T22:00:00Z'),
          },
        ],
        {
          fromUtc,
          toExclusiveUtc,
          attendReleaseCutoff: new Date('2026-11-15T00:00:00Z'),
        },
      );

      expect(spans).toHaveLength(1);
      expect(spans[0].continuousHours).toBe(14);
      expect(spans[0].clippedHours).toBe(12); // solo las 12 h dentro de [10:00, 22:00]
    });
  });

  describe('T3.5 — ResourceReportService', () => {
    it('calcula días desde el cierre en recursos sin devolver y stock crítico', async () => {
      const query = jest.fn();
      const service = new ResourceReportService({ query } as any, mockDataSince());

      const now = new Date('2026-11-25T15:00:00Z');
      const closedThreeDaysAgo = new Date('2026-11-22T12:00:00Z');
      query.mockResolvedValueOnce([
        {
          resource_id: 'res-1',
          equipment_id: 'eq-1',
          equipment_name: 'Motobomba',
          units_in_use: '2',
          emergency_id: 'emg-1',
          emergency_code: 'EMG-010',
          emergency_name: 'Inundación Sur',
          emergency_state: 'f',
          closed_at: closedThreeDaysAgo,
        },
      ]);

      const notReturned = await service.getNotReturned(
        { from: '2026-11-01', to: '2026-11-25' },
        now,
      );
      expect(notReturned.data.totalUnitsInClosedEmergencies).toBe(2);
      expect(notReturned.data.items[0].daysSinceClosed).toBe(3);

      query.mockResolvedValueOnce([
        {
          id: 'eq-2',
          name: 'Botiquín APH',
          category: 'aph',
          available_quantity: 3,
          min_quantity: 5,
          total_quantity: 8,
        },
      ]);
      const critical = await service.getCriticalStock({ from: '2026-11-01', to: '2026-11-25' });
      expect(critical.data.totalCritical).toBe(1);
      expect(critical.data.items[0]).toMatchObject({
        equipmentName: 'Botiquín APH',
        availableQuantity: 3,
        minQuantity: 5,
        deficit: 2,
      });
    });
  });
});
