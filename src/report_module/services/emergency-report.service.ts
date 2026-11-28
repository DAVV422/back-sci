import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DEPARTMENT_LABELS, Department } from '../../organization_module/emergency/enums/department.enum';
import { ReportFilterDto } from '../dto/report-filter.dto';
import {
  ResolvedReportFilters,
  bucketLocalPeriod,
  buildEmergencyWhereClause,
  pgLocalPeriodExpr,
  resolveReportFilters,
} from '../utils/period.util';
import { DataSinceService, ReportEnvelopeWithCsv } from './data-since.service';

export interface VolumeSeriesRow {
  period: string;
  reported: number;
  pending: number;
  active: number;
  finished: number;
  canceled: number;
  finishedInPeriod: number;
}

export interface EmergencyVolumeData {
  totals: {
    reported: number;
    pending: number;
    active: number;
    finished: number;
    canceled: number;
    finishedInPeriod: number;
  };
  series: VolumeSeriesRow[];
}

export interface ByTypeRow {
  typeId: string | null;
  typeName: string;
  count: number;
  percentage: number;
  previousCount: number;
  delta: number;
  deltaPercentage: number | null;
}

export interface CancellationsData {
  totalReported: number;
  totalCanceled: number;
  cancellationRate: number;
  reasons: { reason: string; count: number; percentage: number }[];
}

export interface HeatmapCell {
  /** 1 = lunes … 7 = domingo (ISO). */
  dayOfWeek: number;
  dayLabel: string;
  /** 0 … 23 en la zona de la institución. */
  hour: number;
  count: number;
}

export interface ByZoneRow {
  department: string | null;
  departmentLabel: string;
  municipality: string;
  count: number;
  percentage: number;
}

export interface ZoneMapPoint {
  id: string;
  code: string;
  type: string;
  state: string;
  department: string | null;
  municipality: string | null;
  /** `[lng, lat]` en orden GeoJSON. */
  coordinates: [number, number];
}

export interface SimultaneityPeriodRow {
  period: string;
  peakActive: number;
  peakAt: string | null;
}

export interface SimultaneityData {
  available: boolean;
  peakActive: number | null;
  peakAt: string | null;
  series: SimultaneityPeriodRow[];
}

export interface DurationByTypeRow {
  typeId: string | null;
  typeName: string;
  sampleSize: number;
  smallSample: boolean;
  medianMinutes: number | null;
  p90Minutes: number | null;
  maxMinutes: number | null;
}

export interface DurationData {
  available: boolean;
  note: string;
  overall: {
    sampleSize: number;
    smallSample: boolean;
    medianMinutes: number | null;
    p90Minutes: number | null;
    maxMinutes: number | null;
  };
  byType: DurationByTypeRow[];
}

export interface ResponseTimeGroupRow {
  groupKey: string;
  groupLabel: string;
  activationSampleSize: number;
  activationSmallSample: boolean;
  reportToActivationMedianMinutes: number | null;
  reportToActivationP90Minutes: number | null;
  arrivalSampleSize: number;
  arrivalSmallSample: boolean;
  activationToArrivalMedianMinutes: number | null;
  activationToArrivalP90Minutes: number | null;
  reportToArrivalMedianMinutes: number | null;
  reportToArrivalP90Minutes: number | null;
}

export interface ResponseTimeData {
  available: boolean;
  note: string;
  overall: ResponseTimeGroupRow;
  byType: ResponseTimeGroupRow[];
  byZone: ResponseTimeGroupRow[];
}

const ISO_DAY_LABELS: Record<number, string> = {
  1: 'Lunes',
  2: 'Martes',
  3: 'Miércoles',
  4: 'Jueves',
  5: 'Viernes',
  6: 'Sábado',
  7: 'Domingo',
};

function round1(val: number | null | undefined): number | null {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return null;
  return Math.round(Number(val) * 10) / 10;
}

function parseCoords(raw: string | number[] | null | undefined): [number, number] | null {
  if (!raw) return null;
  const parts = Array.isArray(raw) ? raw.map(Number) : String(raw).split(',').map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  return [parts[0], parts[1]];
}

@Injectable()
export class EmergencyReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly dataSinceService: DataSinceService,
  ) {}

  /** `/report/emergencies/volume`: emergencias por estado y serie por periodo local. */
  async getVolume(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<EmergencyVolumeData>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params, nextIndex } = buildEmergencyWhereClause(filters);
    const tzIdx = nextIndex;
    const periodExpr = pgLocalPeriodExpr('COALESCE(e.occurred_at, e.created_at)', filters.groupBy, `$${tzIdx}`);

    const rows: {
      period: string;
      reported: string;
      pending: string;
      active: string;
      finished: string;
      canceled: string;
    }[] = await this.dataSource.query(
      `SELECT ${periodExpr} AS period,
              COUNT(*) AS reported,
              COUNT(*) FILTER (WHERE e.state = 'p') AS pending,
              COUNT(*) FILTER (WHERE e.state = 'a') AS active,
              COUNT(*) FILTER (WHERE e.state = 'f') AS finished,
              COUNT(*) FILTER (WHERE e.state = 'c') AS canceled
         FROM emergency e
        WHERE ${whereSql}
        GROUP BY period
        ORDER BY period ASC`,
      [...params, filters.timezone],
    );

    // «Finalizadas en el periodo» según la fecha del cambio a 'f' en emergency_state_change (T1.1).
    const {
      whereSql: emgFilterNoDate,
      params: filterNoDateParams,
      nextIndex: idx2,
    } = this.buildEmergencyAttributeFilter(filters, 'e', 3);
    const closePeriodExpr = pgLocalPeriodExpr('sc.occurred_at', filters.groupBy, `$${idx2}`);
    const closedRows: { period: string; count: string }[] = await this.dataSource.query(
      `SELECT ${closePeriodExpr} AS period, COUNT(DISTINCT sc.emergency_id) AS count
         FROM emergency_state_change sc
         JOIN emergency e ON e.id = sc.emergency_id
        WHERE sc.to_state = 'f'
          AND sc.occurred_at >= $1
          AND sc.occurred_at < $2
          AND ${emgFilterNoDate}
        GROUP BY period`,
      [filters.fromUtc, filters.toExclusiveUtc, ...filterNoDateParams, filters.timezone],
    );
    const closedByPeriod = new Map(closedRows.map((r) => [r.period, Number(r.count)]));

    const series: VolumeSeriesRow[] = rows.map((r) => ({
      period: r.period,
      reported: Number(r.reported),
      pending: Number(r.pending),
      active: Number(r.active),
      finished: Number(r.finished),
      canceled: Number(r.canceled),
      finishedInPeriod: closedByPeriod.get(r.period) ?? 0,
    }));

    const totals = series.reduce(
      (acc, r) => ({
        reported: acc.reported + r.reported,
        pending: acc.pending + r.pending,
        active: acc.active + r.active,
        finished: acc.finished + r.finished,
        canceled: acc.canceled + r.canceled,
        finishedInPeriod: acc.finishedInPeriod + r.finishedInPeriod,
      }),
      { reported: 0, pending: 0, active: 0, finished: 0, canceled: 0, finishedInPeriod: 0 },
    );

    return this.dataSinceService.wrap(
      filters,
      { totals, series },
      {
        volume: {
          filenamePrefix: 'reporte-emergencias-volumen',
          columns: [
            { key: 'period', header: 'Periodo' },
            { key: 'reported', header: 'Reportadas' },
            { key: 'pending', header: 'Pendientes' },
            { key: 'active', header: 'Activas' },
            { key: 'finished', header: 'Finalizadas' },
            { key: 'canceled', header: 'Canceladas' },
            { key: 'finishedInPeriod', header: 'Finalizadas en el periodo' },
          ],
          rows: series,
        },
      },
    );
  }

  /** `/report/emergencies/by-type`: cantidad por tipo del catálogo, % y comparación con el periodo anterior. */
  async getByType(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<{ total: number; items: ByTypeRow[] }>> {
    const filters = resolveReportFilters(dto);
    const currentWhere = buildEmergencyWhereClause(filters);
    const prevWhere = buildEmergencyWhereClause(filters, {
      fromUtc: filters.previousFromUtc,
      toExclusiveUtc: filters.previousToExclusiveUtc,
    });

    const [currentRows, prevRows]: [
      { type_id: string | null; type_name: string; count: string }[],
      { type_id: string | null; type_name: string; count: string }[],
    ] = await Promise.all([
      this.dataSource.query(
        `SELECT e.type_id, COALESCE(et.name, e.type, 'Sin clasificar') AS type_name, COUNT(*) AS count
           FROM emergency e
           LEFT JOIN emergency_type et ON et.id = e.type_id
          WHERE ${currentWhere.whereSql}
          GROUP BY e.type_id, COALESCE(et.name, e.type, 'Sin clasificar')
          ORDER BY COUNT(*) DESC, type_name ASC`,
        currentWhere.params,
      ),
      this.dataSource.query(
        `SELECT e.type_id, COALESCE(et.name, e.type, 'Sin clasificar') AS type_name, COUNT(*) AS count
           FROM emergency e
           LEFT JOIN emergency_type et ON et.id = e.type_id
          WHERE ${prevWhere.whereSql}
          GROUP BY e.type_id, COALESCE(et.name, e.type, 'Sin clasificar')`,
        prevWhere.params,
      ),
    ]);

    const prevMap = new Map<string, number>();
    for (const r of prevRows) {
      prevMap.set(r.type_id ?? `name:${r.type_name}`, Number(r.count));
    }

    const total = currentRows.reduce((sum, r) => sum + Number(r.count), 0);
    const items: ByTypeRow[] = currentRows.map((r) => {
      const count = Number(r.count);
      const key = r.type_id ?? `name:${r.type_name}`;
      const previousCount = prevMap.get(key) ?? 0;
      const delta = count - previousCount;
      const deltaPercentage =
        previousCount > 0 ? round1(((count - previousCount) / previousCount) * 100) : null;
      return {
        typeId: r.type_id,
        typeName: r.type_name,
        count,
        percentage: total > 0 ? round1((count / total) * 100) ?? 0 : 0,
        previousCount,
        delta,
        deltaPercentage,
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { total, items },
      {
        'by-type': {
          filenamePrefix: 'reporte-emergencias-por-tipo',
          columns: [
            { key: 'typeName', header: 'Tipo de emergencia' },
            { key: 'count', header: 'Cantidad' },
            { key: 'percentage', header: 'Porcentaje (%)' },
            { key: 'previousCount', header: 'Periodo anterior' },
            { key: 'delta', header: 'Variación' },
            { key: 'deltaPercentage', header: 'Variación (%)' },
          ],
          rows: items,
        },
      },
    );
  }

  /** `/report/emergencies/cancellations`: tasa de cancelación y motivos más frecuentes. */
  async getCancellations(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<CancellationsData>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters);

    const [totalsRows, reasonRows]: [
      { reported: string; canceled: string }[],
      { reason: string; count: string }[],
    ] = await Promise.all([
      this.dataSource.query(
        `SELECT COUNT(*) AS reported,
                COUNT(*) FILTER (WHERE e.state = 'c') AS canceled
           FROM emergency e
          WHERE ${whereSql}`,
        params,
      ),
      this.dataSource.query(
        `SELECT COALESCE(NULLIF(TRIM(last_cancel.reason), ''), 'Sin motivo especificado') AS reason,
                COUNT(*) AS count
           FROM emergency e
           LEFT JOIN LATERAL (
             SELECT sc.reason
               FROM emergency_state_change sc
              WHERE sc.emergency_id = e.id AND sc.to_state = 'c'
              ORDER BY sc.occurred_at DESC
              LIMIT 1
           ) last_cancel ON true
          WHERE ${whereSql} AND e.state = 'c'
          GROUP BY COALESCE(NULLIF(TRIM(last_cancel.reason), ''), 'Sin motivo especificado')
          ORDER BY COUNT(*) DESC, reason ASC`,
        params,
      ),
    ]);

    const totalReported = Number(totalsRows[0]?.reported ?? 0);
    const totalCanceled = Number(totalsRows[0]?.canceled ?? 0);
    const cancellationRate =
      totalReported > 0 ? round1((totalCanceled / totalReported) * 100) ?? 0 : 0;

    const reasons = reasonRows.map((r) => {
      const count = Number(r.count);
      return {
        reason: r.reason,
        count,
        percentage: totalCanceled > 0 ? round1((count / totalCanceled) * 100) ?? 0 : 0,
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { totalReported, totalCanceled, cancellationRate, reasons },
      {
        cancellations: {
          filenamePrefix: 'reporte-emergencias-cancelaciones',
          columns: [
            { key: 'reason', header: 'Motivo de cancelación' },
            { key: 'count', header: 'Cantidad' },
            { key: 'percentage', header: 'Porcentaje sobre canceladas (%)' },
          ],
          rows: reasons,
        },
      },
    );
  }

  /** `/report/emergencies/heatmap`: matriz día de la semana (1-7 ISO) × hora del día (0-23) en zona local. */
  async getHeatmap(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<{ total: number; cells: HeatmapCell[] }>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params, nextIndex } = buildEmergencyWhereClause(filters);
    const tzParam = `$${nextIndex}`;

    const rows: { dow: string; hour: string; count: string }[] = await this.dataSource.query(
      `SELECT EXTRACT(ISODOW FROM timezone(${tzParam}, COALESCE(e.occurred_at, e.created_at)))::int AS dow,
              EXTRACT(HOUR FROM timezone(${tzParam}, COALESCE(e.occurred_at, e.created_at)))::int AS hour,
              COUNT(*) AS count
         FROM emergency e
        WHERE ${whereSql}
        GROUP BY 1, 2
        ORDER BY 1 ASC, 2 ASC`,
      [...params, filters.timezone],
    );

    const byKey = new Map<string, number>();
    let total = 0;
    for (const r of rows) {
      const c = Number(r.count);
      total += c;
      byKey.set(`${r.dow}:${r.hour}`, c);
    }

    const cells: HeatmapCell[] = [];
    for (let dow = 1; dow <= 7; dow++) {
      for (let hour = 0; hour < 24; hour++) {
        cells.push({
          dayOfWeek: dow,
          dayLabel: ISO_DAY_LABELS[dow],
          hour,
          count: byKey.get(`${dow}:${hour}`) ?? 0,
        });
      }
    }

    return this.dataSinceService.wrap(
      filters,
      { total, cells },
      {
        heatmap: {
          filenamePrefix: 'reporte-emergencias-mapa-calor',
          columns: [
            { key: 'dayLabel', header: 'Día de la semana' },
            { key: 'hour', header: 'Hora (0-23)' },
            { key: 'count', header: 'Emergencias' },
          ],
          rows: cells,
        },
      },
    );
  }

  /** `/report/emergencies/by-zone`: agregados por departamento/municipio y puntos georreferenciados sin datos personales. */
  async getByZone(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ total: number; zones: ByZoneRow[]; points: ZoneMapPoint[] }>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters);

    const [zoneRows, pointRows]: [
      { department: Department | null; municipality: string | null; count: string }[],
      {
        id: string;
        code: string;
        type_name: string;
        state: string;
        department: string | null;
        municipality: string | null;
        coordinates: string | null;
      }[],
    ] = await Promise.all([
      this.dataSource.query(
        `SELECT e.department,
                COALESCE(NULLIF(TRIM(e.municipality), ''), 'Sin zona') AS municipality,
                COUNT(*) AS count
           FROM emergency e
          WHERE ${whereSql}
          GROUP BY e.department, COALESCE(NULLIF(TRIM(e.municipality), ''), 'Sin zona')
          ORDER BY COUNT(*) DESC, municipality ASC`,
        params,
      ),
      this.dataSource.query(
        `SELECT e.id, e.code, COALESCE(et.name, e.type, 'Sin clasificar') AS type_name,
                e.state, e.department, e.municipality, e.coordinates
           FROM emergency e
           LEFT JOIN emergency_type et ON et.id = e.type_id
          WHERE ${whereSql} AND e.coordinates IS NOT NULL
          ORDER BY COALESCE(e.occurred_at, e.created_at) DESC`,
        params,
      ),
    ]);

    const total = zoneRows.reduce((acc, r) => acc + Number(r.count), 0);
    const zones: ByZoneRow[] = zoneRows.map((r) => {
      const count = Number(r.count);
      return {
        department: r.department ?? null,
        departmentLabel: r.department ? DEPARTMENT_LABELS[r.department] ?? r.department : 'Sin zona',
        municipality: r.municipality ?? 'Sin zona',
        count,
        percentage: total > 0 ? round1((count / total) * 100) ?? 0 : 0,
      };
    });

    const points: ZoneMapPoint[] = [];
    for (const p of pointRows) {
      const coords = parseCoords(p.coordinates);
      if (!coords) continue;
      points.push({
        id: p.id,
        code: p.code,
        type: p.type_name,
        state: p.state,
        department: p.department ?? null,
        municipality: p.municipality ?? null,
        coordinates: coords,
      });
    }

    return this.dataSinceService.wrap(
      filters,
      { total, zones, points },
      {
        'by-zone': {
          filenamePrefix: 'reporte-emergencias-por-zona',
          columns: [
            { key: 'departmentLabel', header: 'Departamento' },
            { key: 'municipality', header: 'Municipio' },
            { key: 'count', header: 'Emergencias' },
            { key: 'percentage', header: 'Porcentaje (%)' },
          ],
          rows: zones,
        },
      },
    );
  }

  /** `/report/emergencies/simultaneity`: pico de emergencias activas simultáneamente por periodo. */
  async getSimultaneity(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<SimultaneityData>> {
    const filters = resolveReportFilters(dto);
    const dataSince = await this.dataSinceService.getDataSince(filters.timezone);

    // Fuera del rango de dataSince.stateChanges devuelve null, no cero (criterio 4 de T3.2).
    if (!dataSince.stateChanges || filters.to < dataSince.stateChanges) {
      return this.dataSinceService.wrap(
        filters,
        { available: false, peakActive: null, peakAt: null, series: [] },
        {
          simultaneity: {
            filenamePrefix: 'reporte-emergencias-simultaneidad',
            columns: [
              { key: 'period', header: 'Periodo' },
              { key: 'peakActive', header: 'Pico de emergencias activas' },
              { key: 'peakAt', header: 'Momento del pico (UTC)' },
            ],
            rows: [],
          },
        },
        dataSince,
      );
    }

    const { whereSql: attrWhere, params: attrParams } = this.buildEmergencyAttributeFilter(filters, 'e', 1);
    const stateEvents: { emergency_id: string; to_state: string; occurred_at: Date }[] =
      await this.dataSource.query(
        `SELECT sc.emergency_id, sc.to_state, sc.occurred_at
           FROM emergency_state_change sc
           JOIN emergency e ON e.id = sc.emergency_id
          WHERE sc.is_approximate = false
            AND ${attrWhere}
          ORDER BY sc.emergency_id, sc.occurred_at ASC`,
        attrParams,
      );

    // Reconstruir intervalos activos [activación, cierre) de cada emergencia y recortarlos al rango.
    const intervals: { start: number; end: number }[] = [];
    const byEmergency = new Map<string, { to_state: string; occurred_at: Date }[]>();
    for (const ev of stateEvents) {
      const list = byEmergency.get(ev.emergency_id) ?? [];
      list.push(ev);
      byEmergency.set(ev.emergency_id, list);
    }

    const rangeStart = filters.fromUtc.getTime();
    const rangeEnd = Math.min(filters.toExclusiveUtc.getTime(), Date.now());
    for (const events of byEmergency.values()) {
      let openStart: number | null = null;
      for (const ev of events) {
        const t = new Date(ev.occurred_at).getTime();
        if (ev.to_state === 'a' && openStart === null) {
          openStart = t;
        } else if ((ev.to_state === 'f' || ev.to_state === 'c') && openStart !== null) {
          if (t > rangeStart && openStart < rangeEnd) {
            intervals.push({ start: Math.max(openStart, rangeStart), end: Math.min(t, rangeEnd) });
          }
          openStart = null;
        }
      }
      if (openStart !== null && openStart < rangeEnd) {
        intervals.push({ start: Math.max(openStart, rangeStart), end: rangeEnd });
      }
    }

    // Barrido de eventos +1 / -1 ordenados por instante (en empate, -1 antes que +1).
    const points: { t: number; delta: number }[] = [];
    for (const iv of intervals) {
      if (iv.end <= iv.start) continue;
      points.push({ t: iv.start, delta: +1 });
      points.push({ t: iv.end, delta: -1 });
    }
    points.sort((a, b) => a.t - b.t || a.delta - b.delta);

    let current = 0;
    let peakActive = 0;
    let peakAt: string | null = null;
    const byPeriod = new Map<string, { peakActive: number; peakAt: string | null }>();

    for (const pt of points) {
      current += pt.delta;
      if (pt.delta > 0) {
        const iso = new Date(pt.t).toISOString();
        const period = bucketLocalPeriod(new Date(pt.t), filters.groupBy, filters.timezone);
        const existing = byPeriod.get(period) ?? { peakActive: 0, peakAt: null };
        if (current > existing.peakActive) {
          byPeriod.set(period, { peakActive: current, peakAt: iso });
        }
        if (current > peakActive) {
          peakActive = current;
          peakAt = iso;
        }
      }
    }

    const series: SimultaneityPeriodRow[] = [...byPeriod.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([period, val]) => ({
        period,
        peakActive: val.peakActive,
        peakAt: val.peakAt,
      }));

    return this.dataSinceService.wrap(
      filters,
      { available: true, peakActive, peakAt, series },
      {
        simultaneity: {
          filenamePrefix: 'reporte-emergencias-simultaneidad',
          columns: [
            { key: 'period', header: 'Periodo' },
            { key: 'peakActive', header: 'Pico de emergencias activas' },
            { key: 'peakAt', header: 'Momento del pico (UTC)' },
          ],
          rows: series,
        },
      },
      dataSince,
    );
  }

  /** `/report/emergencies/duration`: duración de activación a cierre (mediana, p90 y máximo) por tipo. */
  async getDuration(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<DurationData>> {
    const filters = resolveReportFilters(dto);
    const dataSince = await this.dataSinceService.getDataSince(filters.timezone);
    const note =
      'Del primer paso a Activa al último cierre (Finalizada o Cancelada). Excluye registros aproximados.';

    if (!dataSince.stateChanges || filters.to < dataSince.stateChanges) {
      return this.dataSinceService.wrap(
        filters,
        {
          available: false,
          note,
          overall: {
            sampleSize: 0,
            smallSample: true,
            medianMinutes: null,
            p90Minutes: null,
            maxMinutes: null,
          },
          byType: [],
        },
        {
          duration: {
            filenamePrefix: 'reporte-emergencias-duracion',
            columns: [
              { key: 'typeName', header: 'Tipo de emergencia' },
              { key: 'sampleSize', header: 'Casos (n)' },
              { key: 'medianMinutes', header: 'Mediana (min)' },
              { key: 'p90Minutes', header: 'Percentil 90 (min)' },
              { key: 'maxMinutes', header: 'Máximo (min)' },
            ],
            rows: [],
          },
        },
        dataSince,
      );
    }

    const { whereSql, params } = buildEmergencyWhereClause(filters);
    const cteSql = `
      WITH durations AS (
        SELECT e.id,
               e.type_id,
               COALESCE(et.name, e.type, 'Sin clasificar') AS type_name,
               EXTRACT(EPOCH FROM (closed.closed_at - activated.activated_at)) / 60.0 AS minutes
          FROM emergency e
          LEFT JOIN emergency_type et ON et.id = e.type_id
          JOIN LATERAL (
            SELECT MIN(sc.occurred_at) AS activated_at
              FROM emergency_state_change sc
             WHERE sc.emergency_id = e.id AND sc.to_state = 'a' AND sc.is_approximate = false
          ) activated ON activated.activated_at IS NOT NULL
          JOIN LATERAL (
            SELECT MAX(sc.occurred_at) AS closed_at
              FROM emergency_state_change sc
             WHERE sc.emergency_id = e.id AND sc.to_state IN ('f', 'c') AND sc.is_approximate = false
          ) closed ON closed.closed_at IS NOT NULL AND closed.closed_at >= activated.activated_at
         WHERE ${whereSql}
      )`;

    const [overallRows, typeRows]: [
      { n: string; median: number | null; p90: number | null; max: number | null }[],
      {
        type_id: string | null;
        type_name: string;
        n: string;
        median: number | null;
        p90: number | null;
        max: number | null;
      }[],
    ] = await Promise.all([
      this.dataSource.query(
        `${cteSql}
         SELECT COUNT(*) AS n,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) AS median,
                percentile_cont(0.9) WITHIN GROUP (ORDER BY minutes) AS p90,
                MAX(minutes) AS max
           FROM durations`,
        params,
      ),
      this.dataSource.query(
        `${cteSql}
         SELECT type_id,
                type_name,
                COUNT(*) AS n,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) AS median,
                percentile_cont(0.9) WITHIN GROUP (ORDER BY minutes) AS p90,
                MAX(minutes) AS max
           FROM durations
          GROUP BY type_id, type_name
          ORDER BY COUNT(*) DESC, type_name ASC`,
        params,
      ),
    ]);

    const ov = overallRows[0];
    const overallN = Number(ov?.n ?? 0);
    const overall = {
      sampleSize: overallN,
      smallSample: overallN < 5,
      medianMinutes: overallN > 0 ? round1(ov?.median) : null,
      p90Minutes: overallN > 0 ? round1(ov?.p90) : null,
      maxMinutes: overallN > 0 ? round1(ov?.max) : null,
    };

    const byType: DurationByTypeRow[] = typeRows.map((r) => {
      const n = Number(r.n);
      return {
        typeId: r.type_id,
        typeName: r.type_name,
        sampleSize: n,
        smallSample: n < 5,
        medianMinutes: round1(r.median),
        p90Minutes: round1(r.p90),
        maxMinutes: round1(r.max),
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { available: true, note, overall, byType },
      {
        duration: {
          filenamePrefix: 'reporte-emergencias-duracion',
          columns: [
            { key: 'typeName', header: 'Tipo de emergencia' },
            { key: 'sampleSize', header: 'Casos (n)' },
            { key: 'medianMinutes', header: 'Mediana (min)' },
            { key: 'p90Minutes', header: 'Percentil 90 (min)' },
            { key: 'maxMinutes', header: 'Máximo (min)' },
          ],
          rows: byType,
        },
      },
      dataSince,
    );
  }

  /** `/report/emergencies/response-time`: reporte → activación y activación → primer arribo (mediana y p90). */
  async getResponseTime(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<ResponseTimeData>> {
    const filters = resolveReportFilters(dto);
    const dataSince = await this.dataSinceService.getDataSince(filters.timezone);
    const note =
      'Mediana y percentil 90 en minutos. Excluye cambios de estado aproximados. Con n < 5 la muestra es pequeña.';

    const earliestSince = dataSince.firstArrival ?? dataSince.stateChanges;
    if (!earliestSince || filters.to < earliestSince) {
      const emptyRow: ResponseTimeGroupRow = {
        groupKey: 'overall',
        groupLabel: 'Total',
        activationSampleSize: 0,
        activationSmallSample: true,
        reportToActivationMedianMinutes: null,
        reportToActivationP90Minutes: null,
        arrivalSampleSize: 0,
        arrivalSmallSample: true,
        activationToArrivalMedianMinutes: null,
        activationToArrivalP90Minutes: null,
        reportToArrivalMedianMinutes: null,
        reportToArrivalP90Minutes: null,
      };
      return this.dataSinceService.wrap(
        filters,
        { available: false, note, overall: emptyRow, byType: [], byZone: [] },
        {
          'by-type': {
            filenamePrefix: 'reporte-emergencias-tiempo-respuesta-tipo',
            columns: this.responseTimeCsvColumns('Tipo de emergencia'),
            rows: [],
          },
          'by-zone': {
            filenamePrefix: 'reporte-emergencias-tiempo-respuesta-zona',
            columns: this.responseTimeCsvColumns('Zona'),
            rows: [],
          },
        },
        dataSince,
      );
    }

    const { whereSql, params } = buildEmergencyWhereClause(filters);
    const cteSql = `
      WITH samples AS (
        SELECT e.id,
               COALESCE(e.type_id::text, 'none') AS type_key,
               COALESCE(et.name, e.type, 'Sin clasificar') AS type_label,
               COALESCE(e.department, 'SIN_ZONA') AS zone_key,
               CASE
                 WHEN e.department IS NOT NULL AND NULLIF(TRIM(e.municipality), '') IS NOT NULL
                   THEN e.municipality || ' (' || e.department || ')'
                 WHEN e.department IS NOT NULL THEN e.department
                 WHEN NULLIF(TRIM(e.municipality), '') IS NOT NULL THEN e.municipality
                 ELSE 'Sin zona'
               END AS zone_label,
               CASE
                 WHEN activated.activated_at IS NOT NULL AND activated.activated_at >= COALESCE(e.occurred_at, e.created_at)
                   THEN EXTRACT(EPOCH FROM (activated.activated_at - COALESCE(e.occurred_at, e.created_at))) / 60.0
                 ELSE NULL
               END AS rep_to_act,
               CASE
                 WHEN e.first_arrival_at IS NOT NULL AND activated.activated_at IS NOT NULL AND e.first_arrival_at >= activated.activated_at
                   THEN EXTRACT(EPOCH FROM (e.first_arrival_at - activated.activated_at)) / 60.0
                 ELSE NULL
               END AS act_to_arr,
               CASE
                 WHEN e.first_arrival_at IS NOT NULL AND e.first_arrival_at >= COALESCE(e.occurred_at, e.created_at)
                   THEN EXTRACT(EPOCH FROM (e.first_arrival_at - COALESCE(e.occurred_at, e.created_at))) / 60.0
                 ELSE NULL
               END AS rep_to_arr
          FROM emergency e
          LEFT JOIN emergency_type et ON et.id = e.type_id
          LEFT JOIN LATERAL (
            SELECT MIN(sc.occurred_at) AS activated_at
              FROM emergency_state_change sc
             WHERE sc.emergency_id = e.id AND sc.to_state = 'a' AND sc.is_approximate = false
          ) activated ON true
         WHERE ${whereSql}
      )`;

    const aggSelect = `
      COUNT(rep_to_act) AS act_n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY rep_to_act) AS rep_act_med,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY rep_to_act) AS rep_act_p90,
      COUNT(rep_to_arr) AS arr_n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY act_to_arr) AS act_arr_med,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY act_to_arr) AS act_arr_p90,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY rep_to_arr) AS rep_arr_med,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY rep_to_arr) AS rep_arr_p90
    `;

    const [overallRows, byTypeRows, byZoneRows] = await Promise.all([
      this.dataSource.query(
        `${cteSql} SELECT 'overall' AS group_key, 'Total' AS group_label, ${aggSelect} FROM samples`,
        params,
      ),
      this.dataSource.query(
        `${cteSql}
         SELECT type_key AS group_key, type_label AS group_label, ${aggSelect}
           FROM samples
          GROUP BY type_key, type_label
         HAVING COUNT(rep_to_act) > 0 OR COUNT(rep_to_arr) > 0
          ORDER BY COUNT(rep_to_arr) DESC, COUNT(rep_to_act) DESC, group_label ASC`,
        params,
      ),
      this.dataSource.query(
        `${cteSql}
         SELECT zone_key AS group_key, zone_label AS group_label, ${aggSelect}
           FROM samples
          GROUP BY zone_key, zone_label
         HAVING COUNT(rep_to_act) > 0 OR COUNT(rep_to_arr) > 0
          ORDER BY COUNT(rep_to_arr) DESC, COUNT(rep_to_act) DESC, group_label ASC`,
        params,
      ),
    ]);

    const mapRow = (r: any): ResponseTimeGroupRow => {
      const actN = Number(r?.act_n ?? 0);
      const arrN = Number(r?.arr_n ?? 0);
      return {
        groupKey: r?.group_key ?? 'overall',
        groupLabel: r?.group_label ?? 'Total',
        activationSampleSize: actN,
        activationSmallSample: actN < 5,
        reportToActivationMedianMinutes: actN > 0 ? round1(r.rep_act_med) : null,
        reportToActivationP90Minutes: actN > 0 ? round1(r.rep_act_p90) : null,
        arrivalSampleSize: arrN,
        arrivalSmallSample: arrN < 5,
        activationToArrivalMedianMinutes: arrN > 0 ? round1(r.act_arr_med) : null,
        activationToArrivalP90Minutes: arrN > 0 ? round1(r.act_arr_p90) : null,
        reportToArrivalMedianMinutes: arrN > 0 ? round1(r.rep_arr_med) : null,
        reportToArrivalP90Minutes: arrN > 0 ? round1(r.rep_arr_p90) : null,
      };
    };

    const overall = mapRow(overallRows[0]);
    const byType = byTypeRows.map(mapRow);
    const byZone = byZoneRows.map(mapRow);

    return this.dataSinceService.wrap(
      filters,
      { available: true, note, overall, byType, byZone },
      {
        'by-type': {
          filenamePrefix: 'reporte-emergencias-tiempo-respuesta-tipo',
          columns: this.responseTimeCsvColumns('Tipo de emergencia'),
          rows: byType,
        },
        'by-zone': {
          filenamePrefix: 'reporte-emergencias-tiempo-respuesta-zona',
          columns: this.responseTimeCsvColumns('Zona'),
          rows: byZone,
        },
      },
      dataSince,
    );
  }

  private responseTimeCsvColumns(labelHeader: string) {
    return [
      { key: 'groupLabel', header: labelHeader },
      { key: 'activationSampleSize', header: 'Casos activación (n)' },
      { key: 'reportToActivationMedianMinutes', header: 'Reporte a activación mediana (min)' },
      { key: 'reportToActivationP90Minutes', header: 'Reporte a activación P90 (min)' },
      { key: 'arrivalSampleSize', header: 'Casos arribo (n)' },
      { key: 'activationToArrivalMedianMinutes', header: 'Activación a arribo mediana (min)' },
      { key: 'activationToArrivalP90Minutes', header: 'Activación a arribo P90 (min)' },
      { key: 'reportToArrivalMedianMinutes', header: 'Reporte a arribo mediana (min)' },
      { key: 'reportToArrivalP90Minutes', header: 'Reporte a arribo P90 (min)' },
    ] as const;
  }

  /** Filtros de atributo (tipo, zona, estados) sobre `emergency` sin filtrar por `occurred_at`. */
  private buildEmergencyAttributeFilter(
    filters: ResolvedReportFilters,
    alias = 'e',
    startIndex = 1,
  ): { whereSql: string; params: unknown[]; nextIndex: number } {
    const params: unknown[] = [];
    let idx = startIndex;
    const conditions: string[] = [`${alias}.is_deleted = false`];

    if (filters.typeId) {
      params.push(filters.typeId);
      conditions.push(`${alias}.type_id = $${idx++}`);
    }
    if (filters.department) {
      params.push(filters.department);
      conditions.push(`${alias}.department = $${idx++}`);
    }
    if (filters.municipality) {
      params.push(filters.municipality);
      conditions.push(`LOWER(TRIM(${alias}.municipality)) = LOWER(TRIM($${idx++}))`);
    }
    if (filters.states?.length) {
      params.push(filters.states);
      conditions.push(`${alias}.state = ANY($${idx++})`);
    }

    return { whereSql: conditions.join(' AND '), params, nextIndex: idx };
  }
}
