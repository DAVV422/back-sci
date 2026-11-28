import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EQUIPMENT_CATEGORY_LABELS, EquipmentCategory } from '../../organization_module/equipment/equipment-catalog';
import { ReportFilterDto } from '../dto/report-filter.dto';
import {
  buildEmergencyWhereClause,
  formatLocalDate,
  resolveReportFilters,
} from '../utils/period.util';
import { DataSinceService, ReportEnvelopeWithCsv } from './data-since.service';

export interface MostDispatchedRow {
  equipmentId: string;
  equipmentName: string;
  category: string;
  categoryLabel: string;
  dispatchesCount: number;
  totalUnitsDispatched: number;
  byEmergencyType: { typeName: string; units: number }[];
}

export interface NotReturnedRow {
  resourceId: string;
  equipmentId: string;
  equipmentName: string;
  unitsInUse: number;
  emergencyId: string;
  emergencyCode: string;
  emergencyName: string;
  emergencyState: string;
  isEmergencyClosed: boolean;
  closedAt: string | null;
  daysSinceClosed: number | null;
}

export interface CriticalStockRow {
  equipmentId: string;
  equipmentName: string;
  category: string;
  categoryLabel: string;
  availableQuantity: number;
  minQuantity: number;
  totalQuantity: number;
  deficit: number;
}

export interface UsageTimeRow {
  equipmentId: string;
  equipmentName: string;
  returnsSampleSize: number;
  smallSample: boolean;
  medianHours: number | null;
  maxHours: number | null;
}

export interface VehicleUsageRow {
  vehicleId: string;
  code: string;
  vehicleType: string;
  plate: string | null;
  dispatchesCount: number;
  activeDispatches: number;
  hoursOutOfBase: number;
}

export interface QualityEmergencyActionRow {
  emergencyId: string;
  emergencyCode: string;
  emergencyName: string;
  manualCount: number;
  systemCount: number;
  voiceCount: number;
  totalCount: number;
}

export interface QualityReportData {
  finishedEmergencies: number;
  finishedWithAll201Finalized: number;
  pct201Finalized: number | null;
  emergenciesWithVictims: number;
  emergenciesWithAll207Finalized: number;
  pct207Finalized: number | null;
  actionsSummary: {
    manualCount: number;
    systemCount: number;
    voiceCount: number;
    totalCount: number;
    byEmergency: QualityEmergencyActionRow[];
  };
  timeToFirst201: {
    available: boolean;
    sampleSize: number;
    smallSample: boolean;
    medianMinutes: number | null;
    p90Minutes: number | null;
  };
  closedWithUnreturnedResourcesCount: number;
  closedWithUnreturnedResources: {
    emergencyId: string;
    emergencyCode: string;
    emergencyName: string;
    closedDate: string | null;
    pendingUnits: number;
    daysSinceClosed: number | null;
  }[];
}

function round1(val: number | null | undefined): number | null {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return null;
  return Math.round(Number(val) * 10) / 10;
}

@Injectable()
export class ResourceReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly dataSinceService: DataSinceService,
  ) {}

  /** `/report/resources/most-dispatched`: equipos más despachados en total y desglosados por tipo de emergencia. */
  async getMostDispatched(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ totalUnits: number; items: MostDispatchedRow[] }>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters);

    const rows: {
      equipment_id: string;
      equipment_name: string;
      category: EquipmentCategory;
      type_name: string;
      dispatches: string;
      units: string;
    }[] = await this.dataSource.query(
      `SELECT eq.id AS equipment_id,
              eq.name AS equipment_name,
              COALESCE(eq.category, 'otro') AS category,
              COALESCE(et.name, e.type, 'Sin clasificar') AS type_name,
              COUNT(r.id) AS dispatches,
              SUM(r.amount) AS units
         FROM resource r
         JOIN equipment eq ON eq.id = r.equipment_id
         JOIN emergency e ON e.id = r.emergency_id
         LEFT JOIN emergency_type et ON et.id = e.type_id
        WHERE r.is_deleted = false AND ${whereSql}
        GROUP BY eq.id, eq.name, COALESCE(eq.category, 'otro'), COALESCE(et.name, e.type, 'Sin clasificar')
        ORDER BY eq.name ASC`,
      params,
    );

    const byEq = new Map<string, MostDispatchedRow>();
    let totalUnits = 0;

    for (const r of rows) {
      const units = Number(r.units);
      const dispatches = Number(r.dispatches);
      totalUnits += units;
      const existing = byEq.get(r.equipment_id) ?? {
        equipmentId: r.equipment_id,
        equipmentName: r.equipment_name,
        category: r.category,
        categoryLabel: EQUIPMENT_CATEGORY_LABELS[r.category] ?? 'Otro',
        dispatchesCount: 0,
        totalUnitsDispatched: 0,
        byEmergencyType: [],
      };
      existing.dispatchesCount += dispatches;
      existing.totalUnitsDispatched += units;
      existing.byEmergencyType.push({ typeName: r.type_name, units });
      byEq.set(r.equipment_id, existing);
    }

    const items = [...byEq.values()]
      .map((item) => ({
        ...item,
        byEmergencyType: item.byEmergencyType.sort((a, b) => b.units - a.units),
      }))
      .sort(
        (a, b) =>
          b.totalUnitsDispatched - a.totalUnitsDispatched ||
          a.equipmentName.localeCompare(b.equipmentName),
      );

    return this.dataSinceService.wrap(
      filters,
      { totalUnits, items },
      {
        'most-dispatched': {
          filenamePrefix: 'reporte-recursos-mas-despachados',
          columns: [
            { key: 'equipmentName', header: 'Equipo' },
            { key: 'categoryLabel', header: 'Categoría' },
            { key: 'dispatchesCount', header: 'Despachos' },
            { key: 'totalUnitsDispatched', header: 'Unidades despachadas' },
            { key: 'byTypeJoined' as any, header: 'Por tipo de emergencia' },
          ],
          rows: items.map((i) => ({
            ...i,
            byTypeJoined: i.byEmergencyType.map((t) => `${t.typeName}: ${t.units}`).join(', '),
          })),
        },
      },
    );
  }

  /**
   * `/report/resources/not-returned`: unidades actualmente en uso (`amount > amount_returned`),
   * destacando las no devueltas tras el cierre de la emergencia y los días transcurridos desde el cierre.
   */
  async getNotReturned(
    dto: ReportFilterDto,
    now: Date = new Date(),
  ): Promise<
    ReportEnvelopeWithCsv<{
      totalUnitsInUse: number;
      totalUnitsInClosedEmergencies: number;
      items: NotReturnedRow[];
    }>
  > {
    const filters = resolveReportFilters(dto, now);
    const { whereSql, params } = buildEmergencyWhereClause(filters);

    const rows: {
      resource_id: string;
      equipment_id: string;
      equipment_name: string;
      units_in_use: string;
      emergency_id: string;
      emergency_code: string;
      emergency_name: string;
      emergency_state: string;
      closed_at: Date | null;
    }[] = await this.dataSource.query(
      `SELECT r.id AS resource_id,
              eq.id AS equipment_id,
              eq.name AS equipment_name,
              (r.amount - COALESCE(r.amount_returned, 0)) AS units_in_use,
              e.id AS emergency_id,
              e.code AS emergency_code,
              e.name AS emergency_name,
              e.state AS emergency_state,
              closed.closed_at
         FROM resource r
         JOIN equipment eq ON eq.id = r.equipment_id
         JOIN emergency e ON e.id = r.emergency_id
         LEFT JOIN LATERAL (
           SELECT MAX(sc.occurred_at) AS closed_at
             FROM emergency_state_change sc
            WHERE sc.emergency_id = e.id AND sc.to_state IN ('f', 'c')
         ) closed ON true
        WHERE r.is_deleted = false
          AND (r.amount - COALESCE(r.amount_returned, 0)) > 0
          AND ${whereSql}
        ORDER BY (e.state IN ('f', 'c')) DESC, closed.closed_at ASC NULLS LAST, eq.name ASC`,
      params,
    );

    let totalUnitsInUse = 0;
    let totalUnitsInClosedEmergencies = 0;
    const nowMs = now.getTime();

    const items: NotReturnedRow[] = rows.map((r) => {
      const unitsInUse = Number(r.units_in_use);
      const isEmergencyClosed = r.emergency_state === 'f' || r.emergency_state === 'c';
      totalUnitsInUse += unitsInUse;
      if (isEmergencyClosed) totalUnitsInClosedEmergencies += unitsInUse;

      const closedAtDate = isEmergencyClosed && r.closed_at ? new Date(r.closed_at) : null;
      const daysSinceClosed =
        closedAtDate !== null
          ? Math.max(0, Math.floor((nowMs - closedAtDate.getTime()) / 86_400_000))
          : null;

      return {
        resourceId: r.resource_id,
        equipmentId: r.equipment_id,
        equipmentName: r.equipment_name,
        unitsInUse,
        emergencyId: r.emergency_id,
        emergencyCode: r.emergency_code,
        emergencyName: r.emergency_name,
        emergencyState: r.emergency_state,
        isEmergencyClosed,
        closedAt: closedAtDate ? closedAtDate.toISOString() : null,
        daysSinceClosed,
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { totalUnitsInUse, totalUnitsInClosedEmergencies, items },
      {
        'not-returned': {
          filenamePrefix: 'reporte-recursos-sin-devolver',
          columns: [
            { key: 'equipmentName', header: 'Equipo' },
            { key: 'unitsInUse', header: 'Unidades sin devolver' },
            { key: 'emergencyCode', header: 'Código emergencia' },
            { key: 'emergencyName', header: 'Emergencia' },
            { key: 'emergencyState', header: 'Estado' },
            { key: 'daysSinceClosed', header: 'Días desde el cierre' },
          ],
          rows: items,
        },
      },
    );
  }

  /** `/report/resources/critical-stock`: equipos cuyo `available_quantity < min_quantity` (con `min_quantity IS NOT NULL`). */
  async getCriticalStock(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ totalCritical: number; items: CriticalStockRow[] }>> {
    const filters = resolveReportFilters(dto);

    const rows: {
      id: string;
      name: string;
      category: EquipmentCategory;
      available_quantity: number;
      min_quantity: number;
      total_quantity: number;
    }[] = await this.dataSource.query(
      `SELECT id,
              name,
              COALESCE(category, 'otro') AS category,
              available_quantity,
              min_quantity,
              total_quantity
         FROM equipment
        WHERE is_deleted = false
          AND min_quantity IS NOT NULL
          AND available_quantity < min_quantity
        ORDER BY (min_quantity - available_quantity) DESC, name ASC`,
    );

    const items: CriticalStockRow[] = rows.map((r) => ({
      equipmentId: r.id,
      equipmentName: r.name,
      category: r.category,
      categoryLabel: EQUIPMENT_CATEGORY_LABELS[r.category] ?? 'Otro',
      availableQuantity: Number(r.available_quantity),
      minQuantity: Number(r.min_quantity),
      totalQuantity: Number(r.total_quantity),
      deficit: Number(r.min_quantity) - Number(r.available_quantity),
    }));

    return this.dataSinceService.wrap(
      filters,
      { totalCritical: items.length, items },
      {
        'critical-stock': {
          filenamePrefix: 'reporte-recursos-stock-critico',
          columns: [
            { key: 'equipmentName', header: 'Equipo' },
            { key: 'categoryLabel', header: 'Categoría' },
            { key: 'availableQuantity', header: 'Disponible' },
            { key: 'minQuantity', header: 'Mínimo configurado' },
            { key: 'deficit', header: 'Faltante' },
            { key: 'totalQuantity', header: 'Total inventario' },
          ],
          rows: items,
        },
      },
    );
  }

  /** `/report/resources/usage-time`: tiempo de uso (despacho → devolución) por equipo: mediana y máximo en horas (T1.5). */
  async getUsageTime(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ available: boolean; note: string; items: UsageTimeRow[] }>> {
    const filters = resolveReportFilters(dto);
    const dataSince = await this.dataSinceService.getDataSince(filters.timezone);
    const note =
      'Tiempo desde el despacho del recurso hasta cada devolución registrada (T1.5). Excluye devoluciones aproximadas.';

    if (!dataSince.resourceReturn || filters.to < dataSince.resourceReturn) {
      return this.dataSinceService.wrap(
        filters,
        { available: false, note, items: [] },
        {
          'usage-time': {
            filenamePrefix: 'reporte-recursos-tiempo-uso',
            columns: [
              { key: 'equipmentName', header: 'Equipo' },
              { key: 'returnsSampleSize', header: 'Devoluciones (n)' },
              { key: 'medianHours', header: 'Mediana (h)' },
              { key: 'maxHours', header: 'Máximo (h)' },
            ],
            rows: [],
          },
        },
        dataSince,
      );
    }

    const { whereSql, params } = buildEmergencyWhereClause(filters);
    const rows: {
      equipment_id: string;
      equipment_name: string;
      n: string;
      median_hours: number | null;
      max_hours: number | null;
    }[] = await this.dataSource.query(
      `WITH usage_samples AS (
         SELECT eq.id AS equipment_id,
                eq.name AS equipment_name,
                GREATEST(0, EXTRACT(EPOCH FROM (rr.occurred_at - r.created_at)) / 3600.0) AS hours
           FROM resource_return rr
           JOIN resource r ON r.id = rr.resource_id AND r.is_deleted = false
           JOIN equipment eq ON eq.id = r.equipment_id
           JOIN emergency e ON e.id = r.emergency_id
          WHERE rr.is_approximate = false
            AND ${whereSql}
       )
       SELECT equipment_id,
              equipment_name,
              COUNT(*) AS n,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY hours) AS median_hours,
              MAX(hours) AS max_hours
         FROM usage_samples
        GROUP BY equipment_id, equipment_name
        ORDER BY COUNT(*) DESC, equipment_name ASC`,
      params,
    );

    const items: UsageTimeRow[] = rows.map((r) => {
      const n = Number(r.n);
      return {
        equipmentId: r.equipment_id,
        equipmentName: r.equipment_name,
        returnsSampleSize: n,
        smallSample: n < 5,
        medianHours: round1(r.median_hours),
        maxHours: round1(r.max_hours),
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { available: true, note, items },
      {
        'usage-time': {
          filenamePrefix: 'reporte-recursos-tiempo-uso',
          columns: [
            { key: 'equipmentName', header: 'Equipo' },
            { key: 'returnsSampleSize', header: 'Devoluciones (n)' },
            { key: 'medianHours', header: 'Mediana (h)' },
            { key: 'maxHours', header: 'Máximo (h)' },
          ],
          rows: items,
        },
      },
      dataSince,
    );
  }

  /** `/report/resources/vehicles`: uso de vehículos: despachos y horas fuera de base. */
  async getVehicles(
    dto: ReportFilterDto,
    now: Date = new Date(),
  ): Promise<ReportEnvelopeWithCsv<{ totalDispatches: number; items: VehicleUsageRow[] }>> {
    const filters = resolveReportFilters(dto, now);
    const { whereSql, params, nextIndex } = buildEmergencyWhereClause(filters);

    const rows: {
      vehicle_id: string;
      code: string;
      vehicle_type: string;
      plate: string | null;
      dispatches: string;
      active_dispatches: string;
      hours_out: number;
    }[] = await this.dataSource.query(
      `SELECT v.id AS vehicle_id,
              v.code,
              v.vehicle_type,
              v.plate,
              COUNT(vd.id) AS dispatches,
              COUNT(vd.id) FILTER (WHERE vd.returned_at IS NULL) AS active_dispatches,
              COALESCE(SUM(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(vd.returned_at, $${nextIndex}) - vd.created_at)) / 3600.0)), 0) AS hours_out
         FROM vehicle_dispatch vd
         JOIN vehicle v ON v.id = vd.vehicle_id
         JOIN emergency e ON e.id = vd.emergency_id
        WHERE vd.is_deleted = false AND ${whereSql}
        GROUP BY v.id, v.code, v.vehicle_type, v.plate
        ORDER BY COUNT(vd.id) DESC, v.code ASC`,
      [...params, now],
    );

    let totalDispatches = 0;
    const items: VehicleUsageRow[] = rows.map((r) => {
      const dispatchesCount = Number(r.dispatches);
      totalDispatches += dispatchesCount;
      return {
        vehicleId: r.vehicle_id,
        code: r.code,
        vehicleType: r.vehicle_type,
        plate: r.plate ?? null,
        dispatchesCount,
        activeDispatches: Number(r.active_dispatches),
        hoursOutOfBase: round1(r.hours_out) ?? 0,
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { totalDispatches, items },
      {
        vehicles: {
          filenamePrefix: 'reporte-recursos-vehiculos',
          columns: [
            { key: 'code', header: 'Código vehículo' },
            { key: 'vehicleType', header: 'Tipo' },
            { key: 'plate', header: 'Placa' },
            { key: 'dispatchesCount', header: 'Despachos' },
            { key: 'activeDispatches', header: 'En escena ahora' },
            { key: 'hoursOutOfBase', header: 'Horas fuera de base' },
          ],
          rows: items,
        },
      },
    );
  }

  /** `/report/quality`: §5 Calidad del proceso SCI (F201, F207, bitácora por origen, tiempo al primer 201 y cerradas con recursos sin devolver). */
  async getQuality(
    dto: ReportFilterDto,
    now: Date = new Date(),
  ): Promise<ReportEnvelopeWithCsv<QualityReportData>> {
    const filters = resolveReportFilters(dto, now);
    const dataSince = await this.dataSinceService.getDataSince(filters.timezone);
    const { whereSql, params } = buildEmergencyWhereClause(filters);

    const [
      f201Rows,
      f207Rows,
      actionRows,
      first201Rows,
      unreturnedRows,
    ]: [
      { finished_total: string; finished_with_201_ok: string }[],
      { with_victims_total: string; with_207_ok: string }[],
      {
        emergency_id: string;
        code: string;
        name: string;
        manual_count: string;
        system_count: string;
        voice_count: string;
        total_count: string;
      }[],
      { n: string; median_min: number | null; p90_min: number | null }[],
      {
        emergency_id: string;
        code: string;
        name: string;
        closed_at: Date | null;
        pending_units: string;
      }[],
    ] = await Promise.all([
      // 1. % de emergencias finalizadas que tienen al menos un F201 y todos sus F201 finalizados
      this.dataSource.query(
        `SELECT COUNT(*) FILTER (WHERE e.state = 'f') AS finished_total,
                COUNT(*) FILTER (
                  WHERE e.state = 'f'
                    AND EXISTS (SELECT 1 FROM form201 f WHERE f.emergency_id = e.id AND f.is_deleted = false)
                    AND NOT EXISTS (SELECT 1 FROM form201 f WHERE f.emergency_id = e.id AND f.is_deleted = false AND f.is_finalized = false)
                ) AS finished_with_201_ok
           FROM emergency e
          WHERE ${whereSql}`,
        params,
      ),
      // 2. % de emergencias con víctimas que tienen todos sus F207 finalizados
      this.dataSource.query(
        `WITH emg_victims AS (
           SELECT e.id,
                  COUNT(DISTINCT r.victim_id) AS victims_count,
                  BOOL_AND(f.is_finalized) AS all_207_finalized
             FROM emergency e
             JOIN form207 f ON f.emergency_id = e.id AND f.is_deleted = false
             JOIN registration r ON r.form207_id = f.id
             JOIN victim v ON v.id = r.victim_id AND v.is_deleted = false
            WHERE ${whereSql}
            GROUP BY e.id
           HAVING COUNT(DISTINCT r.victim_id) > 0
         )
         SELECT COUNT(*) AS with_victims_total,
                COUNT(*) FILTER (WHERE all_207_finalized = true) AS with_207_ok
           FROM emg_victims`,
        params,
      ),
      // 3. Entradas de bitácora por emergencia y origen (manual, system, voice)
      this.dataSource.query(
        `SELECT e.id AS emergency_id,
                e.code,
                e.name,
                COUNT(a.id) FILTER (WHERE a.source = 'manual' AND a.audio_id IS NULL) AS manual_count,
                COUNT(a.id) FILTER (WHERE a.source = 'system') AS system_count,
                COUNT(a.id) FILTER (WHERE a.source = 'voice' OR a.audio_id IS NOT NULL) AS voice_count,
                COUNT(a.id) AS total_count
           FROM emergency e
           LEFT JOIN action a ON a.emergency_id = e.id AND a.is_deleted = false
          WHERE ${whereSql}
          GROUP BY e.id, e.code, e.name, COALESCE(e.occurred_at, e.created_at)
          ORDER BY COALESCE(e.occurred_at, e.created_at) DESC`,
        params,
      ),
      // 4. Tiempo desde la activación (T1.1, no aproximada) hasta el primer F201
      this.dataSource.query(
        `WITH samples AS (
           SELECT EXTRACT(EPOCH FROM (first_f201.created_at - activated.activated_at)) / 60.0 AS minutes
             FROM emergency e
             JOIN LATERAL (
               SELECT MIN(sc.occurred_at) AS activated_at
                 FROM emergency_state_change sc
                WHERE sc.emergency_id = e.id AND sc.to_state = 'a' AND sc.is_approximate = false
             ) activated ON activated.activated_at IS NOT NULL
             JOIN LATERAL (
               SELECT MIN(COALESCE(f.prepared_at, f.created_at)) AS created_at
                 FROM form201 f
                WHERE f.emergency_id = e.id AND f.is_deleted = false
             ) first_f201 ON first_f201.created_at IS NOT NULL AND first_f201.created_at >= activated.activated_at
            WHERE ${whereSql}
         )
         SELECT COUNT(*) AS n,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) AS median_min,
                percentile_cont(0.9) WITHIN GROUP (ORDER BY minutes) AS p90_min
           FROM samples`,
        params,
      ),
      // 5. Emergencias cerradas con recursos sin devolver
      this.dataSource.query(
        `SELECT e.id AS emergency_id,
                e.code,
                e.name,
                closed.closed_at,
                SUM(r.amount - COALESCE(r.amount_returned, 0)) AS pending_units
           FROM emergency e
           JOIN resource r ON r.emergency_id = e.id AND r.is_deleted = false
           LEFT JOIN LATERAL (
             SELECT MAX(sc.occurred_at) AS closed_at
               FROM emergency_state_change sc
              WHERE sc.emergency_id = e.id AND sc.to_state IN ('f', 'c')
           ) closed ON true
          WHERE ${whereSql}
            AND e.state IN ('f', 'c')
            AND (r.amount - COALESCE(r.amount_returned, 0)) > 0
          GROUP BY e.id, e.code, e.name, closed.closed_at
          ORDER BY closed.closed_at ASC NULLS LAST`,
        params,
      ),
    ]);

    const finishedEmergencies = Number(f201Rows[0]?.finished_total ?? 0);
    const finishedWithAll201Finalized = Number(f201Rows[0]?.finished_with_201_ok ?? 0);
    const pct201Finalized =
      finishedEmergencies > 0
        ? round1((finishedWithAll201Finalized / finishedEmergencies) * 100)
        : null;

    const emergenciesWithVictims = Number(f207Rows[0]?.with_victims_total ?? 0);
    const emergenciesWithAll207Finalized = Number(f207Rows[0]?.with_207_ok ?? 0);
    const pct207Finalized =
      emergenciesWithVictims > 0
        ? round1((emergenciesWithAll207Finalized / emergenciesWithVictims) * 100)
        : null;

    let manualCount = 0;
    let systemCount = 0;
    let voiceCount = 0;
    let totalCount = 0;
    const byEmergency: QualityEmergencyActionRow[] = actionRows.map((r) => {
      const m = Number(r.manual_count);
      const s = Number(r.system_count);
      const v = Number(r.voice_count);
      const t = Number(r.total_count);
      manualCount += m;
      systemCount += s;
      voiceCount += v;
      totalCount += t;
      return {
        emergencyId: r.emergency_id,
        emergencyCode: r.code,
        emergencyName: r.name,
        manualCount: m,
        systemCount: s,
        voiceCount: v,
        totalCount: t,
      };
    });

    const f201SampleN = Number(first201Rows[0]?.n ?? 0);
    const timeToFirst201Available = Boolean(
      dataSince.stateChanges && filters.to >= dataSince.stateChanges,
    );
    const timeToFirst201 = {
      available: timeToFirst201Available,
      sampleSize: timeToFirst201Available ? f201SampleN : 0,
      smallSample: f201SampleN < 5,
      medianMinutes:
        timeToFirst201Available && f201SampleN > 0 ? round1(first201Rows[0]?.median_min) : null,
      p90Minutes:
        timeToFirst201Available && f201SampleN > 0 ? round1(first201Rows[0]?.p90_min) : null,
    };

    const nowMs = now.getTime();
    const closedWithUnreturnedResources = unreturnedRows.map((r) => {
      const closedDateObj = r.closed_at ? new Date(r.closed_at) : null;
      return {
        emergencyId: r.emergency_id,
        emergencyCode: r.code,
        emergencyName: r.name,
        closedDate: closedDateObj ? formatLocalDate(closedDateObj, filters.timezone) : null,
        pendingUnits: Number(r.pending_units),
        daysSinceClosed:
          closedDateObj !== null
            ? Math.max(0, Math.floor((nowMs - closedDateObj.getTime()) / 86_400_000))
            : null,
      };
    });

    const data: QualityReportData = {
      finishedEmergencies,
      finishedWithAll201Finalized,
      pct201Finalized,
      emergenciesWithVictims,
      emergenciesWithAll207Finalized,
      pct207Finalized,
      actionsSummary: {
        manualCount,
        systemCount,
        voiceCount,
        totalCount,
        byEmergency,
      },
      timeToFirst201,
      closedWithUnreturnedResourcesCount: closedWithUnreturnedResources.length,
      closedWithUnreturnedResources,
    };

    return this.dataSinceService.wrap(
      filters,
      data,
      {
        actions: {
          filenamePrefix: 'reporte-calidad-bitacora',
          columns: [
            { key: 'emergencyCode', header: 'Código' },
            { key: 'emergencyName', header: 'Emergencia' },
            { key: 'manualCount', header: 'Entradas manuales' },
            { key: 'systemCount', header: 'Entradas automáticas' },
            { key: 'voiceCount', header: 'Notas de voz' },
            { key: 'totalCount', header: 'Total' },
          ],
          rows: byEmergency,
        },
        'unreturned-closed': {
          filenamePrefix: 'reporte-calidad-cerradas-sin-devolver',
          columns: [
            { key: 'emergencyCode', header: 'Código' },
            { key: 'emergencyName', header: 'Emergencia' },
            { key: 'closedDate', header: 'Fecha cierre' },
            { key: 'pendingUnits', header: 'Unidades pendientes' },
            { key: 'daysSinceClosed', header: 'Días desde el cierre' },
          ],
          rows: closedWithUnreturnedResources,
        },
      },
      dataSince,
    );
  }
}
