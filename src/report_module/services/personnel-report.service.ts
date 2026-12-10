import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReportFilterDto } from '../dto/report-filter.dto';
import {
  ResolvedReportFilters,
  addCalendarDays,
  buildEmergencyWhereClause,
  localDayStartToUtc,
  resolveReportFilters,
} from '../utils/period.util';
import { DataSinceService, ReportEnvelopeWithCsv } from './data-since.service';

export interface PersonnelSpan {
  attendId: string;
  emergencyId: string;
  emergencyCode: string;
  emergencyName: string;
  userId: string;
  userName: string;
  userGrade: string | null;
  startAt: Date;
  endAt: Date;
  inProgress: boolean;
  /** Horas brutas continuas de este tramo (para alerta de fatiga). */
  continuousHours: number;
  /** Horas dentro del rango `[fromUtc, toExclusiveUtc)` del filtro. */
  clippedHours: number;
  charges: { chargeId: string; chargeName: string; systemName: string | null; at: Date }[];
}

export interface ParticipationRow {
  userId: string;
  userName: string;
  grade: string | null;
  emergenciesCount: number;
  participationHours: number;
  inProgress: boolean;
  chargesOccupied: string[];
  chargesCount: number;
}

export interface ChargesReportRow {
  userId: string;
  userName: string;
  grade: string | null;
  chargeId: string;
  chargeName: string;
  systemName: string | null;
  timesOccupied: number;
}

export interface FatigueRow {
  userId: string;
  userName: string;
  grade: string | null;
  emergencyId: string;
  emergencyCode: string;
  emergencyName: string;
  startAt: string;
  endAt: string;
  inProgress: boolean;
  continuousHours: number;
  charges: string[];
}

export interface AvailabilityDayRow {
  date: string;
  operational: number;
  outOfService: number;
  totalPersonnel: number;
}

export interface AvailabilityData {
  available: boolean;
  note: string;
  days: AvailabilityDayRow[];
}

export interface CommandTransferEmergencyRow {
  emergencyId: string;
  emergencyCode: string;
  emergencyName: string;
  commandersCount: number;
  transfersCount: number;
  avgCommandHours: number;
  commanders: string[];
}

export interface CommandTransfersData {
  totalEmergenciesWithTransfers: number;
  totalTransfers: number;
  overallAvgCommandHours: number | null;
  items: CommandTransferEmergencyRow[];
}

export interface RawOrgEvent {
  attend_id: string;
  emergency_id: string;
  emergency_code: string;
  emergency_name: string;
  emergency_state: string;
  emergency_closed_at: Date | null;
  user_id: string;
  user_name: string;
  user_grade: string | null;
  change_type: 'assigned' | 'released' | 'charge_changed' | 'removed';
  charge_id: string;
  charge_name: string;
  charge_system_name: string | null;
  occurred_at: Date;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Construye los tramos de participación a partir de los eventos de `organization_change` (T3.4):
 * - Por `attend_id`, `assigned` abre un tramo y lo cierra el siguiente `released` o `removed`.
 * - `charge_changed` no corta el tramo de horas, pero agrega el nuevo cargo a la lista de cargos
 *   ocupados.
 * - Antes del corte `attendReleaseCutoff` (T1.7), `removed` era la forma de desmovilizar y cierra
 *   el tramo sumando horas. Desde `attendReleaseCutoff` en adelante, `removed` es una asignación
 *   anulada por error y el tramo se descarta (no suma horas).
 * - Un tramo sin cierre toma la fecha de cierre de la emergencia si ya está finalizada/cancelada,
 *   o `now` si sigue activa (`inProgress = true`).
 */
export function buildPersonnelSpans(
  events: readonly RawOrgEvent[],
  options: {
    fromUtc: Date;
    toExclusiveUtc: Date;
    attendReleaseCutoff: Date | null;
    now?: Date;
  },
): { spans: PersonnelSpan[]; chargeEvents: RawOrgEvent[] } {
  const now = options.now ?? new Date();
  const cutoffMs = options.attendReleaseCutoff?.getTime() ?? null;
  const fromMs = options.fromUtc.getTime();
  const toMs = options.toExclusiveUtc.getTime();

  const byAttend = new Map<string, RawOrgEvent[]>();
  for (const ev of events) {
    const list = byAttend.get(ev.attend_id) ?? [];
    list.push(ev);
    byAttend.set(ev.attend_id, list);
  }

  const spans: PersonnelSpan[] = [];
  const validChargeEvents: RawOrgEvent[] = [];

  for (const attendEvents of byAttend.values()) {
    const sorted = [...attendEvents].sort(
      (a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime(),
    );

    let open: {
      start: RawOrgEvent;
      charges: { chargeId: string; chargeName: string; systemName: string | null; at: Date }[];
      rawChargeEvents: RawOrgEvent[];
    } | null = null;

    const flushSpan = (endAt: Date, inProgress: boolean) => {
      if (!open) return;
      const startAt = new Date(open.start.occurred_at);
      const safeEnd = endAt.getTime() >= startAt.getTime() ? endAt : startAt;
      const continuousHours = (safeEnd.getTime() - startAt.getTime()) / 3_600_000;

      const clipStart = Math.max(startAt.getTime(), fromMs);
      const clipEnd = Math.min(safeEnd.getTime(), toMs);
      const clippedHours = clipEnd > clipStart ? (clipEnd - clipStart) / 3_600_000 : 0;

      spans.push({
        attendId: open.start.attend_id,
        emergencyId: open.start.emergency_id,
        emergencyCode: open.start.emergency_code,
        emergencyName: open.start.emergency_name,
        userId: open.start.user_id,
        userName: open.start.user_name,
        userGrade: open.start.user_grade,
        startAt,
        endAt: safeEnd,
        inProgress,
        continuousHours: round2(continuousHours),
        clippedHours: round2(clippedHours),
        charges: open.charges,
      });
      validChargeEvents.push(...open.rawChargeEvents);
      open = null;
    };

    for (const ev of sorted) {
      const at = new Date(ev.occurred_at);
      if (ev.change_type === 'assigned') {
        if (open) {
          flushSpan(at, false);
        }
        open = {
          start: ev,
          charges: [
            {
              chargeId: ev.charge_id,
              chargeName: ev.charge_name,
              systemName: ev.charge_system_name,
              at,
            },
          ],
          rawChargeEvents: [ev],
        };
      } else if (ev.change_type === 'charge_changed' && open) {
        open.charges.push({
          chargeId: ev.charge_id,
          chargeName: ev.charge_name,
          systemName: ev.charge_system_name,
          at,
        });
        open.rawChargeEvents.push(ev);
      } else if (ev.change_type === 'released' && open) {
        flushSpan(at, false);
      } else if (ev.change_type === 'removed' && open) {
        // Después de T1.7 (`attendReleaseCutoff`), `removed` es una asignación anulada por error: no suma.
        const isAnnulled = cutoffMs !== null && at.getTime() >= cutoffMs;
        if (isAnnulled) {
          open = null;
        } else {
          flushSpan(at, false);
        }
      }
    }

    if (open) {
      const isClosed =
        open.start.emergency_state === 'f' || open.start.emergency_state === 'c';
      const closedAt = open.start.emergency_closed_at
        ? new Date(open.start.emergency_closed_at)
        : now;
      flushSpan(isClosed ? closedAt : now, !isClosed);
    }
  }

  return { spans, chargeEvents: validChargeEvents };
}

/**
 * Reporte de personal y participación (§3 de 08, T3.4).
 * Privacidad: incluye nombre y grado institucional (objeto del reporte), pero nunca correo ni teléfono.
 */
@Injectable()
export class PersonnelReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly dataSinceService: DataSinceService,
  ) {}

  private async loadSpansForFilters(filters: ResolvedReportFilters): Promise<{
    spans: PersonnelSpan[];
    chargeEvents: RawOrgEvent[];
    attendReleaseCutoff: Date | null;
  }> {
    const { whereSql, params, nextIndex } = this.buildEmergencyFilterForSpans(filters);
    let userClause = '';
    const queryParams = [...params];
    if (filters.userId) {
      queryParams.push(filters.userId);
      userClause = `AND oc.user_id = $${nextIndex}`;
    }

    const [events, attendReleaseCutoff]: [RawOrgEvent[], Date | null] = await Promise.all([
      this.dataSource.query(
        `SELECT oc.attend_id,
                oc.emergency_id,
                e.code AS emergency_code,
                e.name AS emergency_name,
                e.state AS emergency_state,
                closed.closed_at AS emergency_closed_at,
                oc.user_id,
                COALESCE(NULLIF(TRIM(u.name || ' ' || u.last_name), ''), oc.user_name) AS user_name,
                u.grade AS user_grade,
                oc.change_type,
                oc.charge_id,
                COALESCE(c.name, oc.charge_name) AS charge_name,
                c.system_name AS charge_system_name,
                oc.occurred_at
           FROM organization_change oc
           JOIN emergency e ON e.id = oc.emergency_id
           LEFT JOIN "user" u ON u.id = oc.user_id
           LEFT JOIN charge c ON c.id = oc.charge_id
           LEFT JOIN LATERAL (
             SELECT MAX(sc.occurred_at) AS closed_at
               FROM emergency_state_change sc
              WHERE sc.emergency_id = e.id AND sc.to_state IN ('f', 'c')
           ) closed ON true
          WHERE ${whereSql} ${userClause}
          ORDER BY oc.attend_id, oc.occurred_at ASC, oc.created_at ASC`,
        queryParams,
      ),
      // Desde cuándo rige T1.7, según la bitácora (no la versión de la migración ni horas cargadas a mano).
      this.dataSinceService.getAttendReleaseCutoff(),
    ]);

    const { spans, chargeEvents } = buildPersonnelSpans(events, {
      fromUtc: filters.fromUtc,
      toExclusiveUtc: filters.toExclusiveUtc,
      attendReleaseCutoff,
    });

    // Conservar solo tramos que se solapen con el rango solicitado [fromUtc, toExclusiveUtc).
    const activeSpans = spans.filter(
      (s) =>
        s.endAt.getTime() >= filters.fromUtc.getTime() &&
        s.startAt.getTime() < filters.toExclusiveUtc.getTime(),
    );

    return { spans: activeSpans, chargeEvents, attendReleaseCutoff };
  }

  /** `/report/personnel/participation`: por persona: emergencias, horas de participación y cargos ocupados. */
  async getParticipation(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ note: string; items: ParticipationRow[] }>> {
    const filters = resolveReportFilters(dto);
    const { spans } = await this.loadSpansForFilters(filters);

    const byUser = new Map<
      string,
      {
        userId: string;
        userName: string;
        grade: string | null;
        emergencies: Set<string>;
        hours: number;
        inProgress: boolean;
        charges: Set<string>;
      }
    >();

    for (const span of spans) {
      const entry = byUser.get(span.userId) ?? {
        userId: span.userId,
        userName: span.userName,
        grade: span.userGrade ?? null,
        emergencies: new Set<string>(),
        hours: 0,
        inProgress: false,
        charges: new Set<string>(),
      };
      entry.emergencies.add(span.emergencyId);
      entry.hours += span.clippedHours;
      if (span.inProgress) entry.inProgress = true;
      for (const ch of span.charges) entry.charges.add(ch.chargeName);
      byUser.set(span.userId, entry);
    }

    const items: ParticipationRow[] = [...byUser.values()]
      .map((u) => {
        const chargesOccupied = [...u.charges];
        return {
          userId: u.userId,
          userName: u.userName,
          grade: u.grade,
          emergenciesCount: u.emergencies.size,
          participationHours: round2(u.hours),
          inProgress: u.inProgress,
          chargesOccupied,
          chargesCount: chargesOccupied.length,
        };
      })
      .sort((a, b) => b.participationHours - a.participationHours || a.userName.localeCompare(b.userName));

    const note =
      'Suma de tramos asignado → liberado recortados al periodo. Las asignaciones anuladas por error tras T1.7 no suman horas.';

    return this.dataSinceService.wrap(
      filters,
      { note, items },
      {
        participation: {
          filenamePrefix: 'reporte-personal-participacion',
          columns: [
            { key: 'userName', header: 'Personal' },
            { key: 'grade', header: 'Grado' },
            { key: 'emergenciesCount', header: 'Emergencias' },
            { key: 'participationHours', header: 'Horas de participación' },
            { key: 'chargesJoined' as any, header: 'Cargos SCI ocupados' },
          ],
          rows: items.map((i) => ({ ...i, chargesJoined: i.chargesOccupied.join(', ') })),
        },
      },
    );
  }

  /** `/report/personnel/charges`: por persona y cargo SCI: cuántas veces ocupó cada cargo. */
  async getCharges(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ items: ChargesReportRow[] }>> {
    const filters = resolveReportFilters(dto);
    const { spans } = await this.loadSpansForFilters(filters);

    const byUserCharge = new Map<string, ChargesReportRow>();
    for (const span of spans) {
      for (const ch of span.charges) {
        const key = `${span.userId}:${ch.chargeId}`;
        const existing = byUserCharge.get(key) ?? {
          userId: span.userId,
          userName: span.userName,
          grade: span.userGrade ?? null,
          chargeId: ch.chargeId,
          chargeName: ch.chargeName,
          systemName: ch.systemName,
          timesOccupied: 0,
        };
        existing.timesOccupied += 1;
        byUserCharge.set(key, existing);
      }
    }

    const items = [...byUserCharge.values()].sort(
      (a, b) =>
        b.timesOccupied - a.timesOccupied ||
        a.userName.localeCompare(b.userName) ||
        a.chargeName.localeCompare(b.chargeName),
    );

    return this.dataSinceService.wrap(
      filters,
      { items },
      {
        charges: {
          filenamePrefix: 'reporte-personal-cargos',
          columns: [
            { key: 'userName', header: 'Personal' },
            { key: 'grade', header: 'Grado' },
            { key: 'chargeName', header: 'Cargo SCI' },
            { key: 'timesOccupied', header: 'Veces ocupado' },
          ],
          rows: items,
        },
      },
    );
  }

  /** `/report/personnel/fatigue`: tramos continuos en una misma emergencia por encima del umbral (`hours`, 12 h por defecto). */
  async getFatigue(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ thresholdHours: number; items: FatigueRow[] }>> {
    const filters = resolveReportFilters(dto);
    const { spans } = await this.loadSpansForFilters(filters);
    const thresholdHours = filters.hours;

    const items: FatigueRow[] = spans
      .filter((s) => s.continuousHours > thresholdHours)
      .map((s) => ({
        userId: s.userId,
        userName: s.userName,
        grade: s.userGrade ?? null,
        emergencyId: s.emergencyId,
        emergencyCode: s.emergencyCode,
        emergencyName: s.emergencyName,
        startAt: s.startAt.toISOString(),
        endAt: s.endAt.toISOString(),
        inProgress: s.inProgress,
        continuousHours: s.continuousHours,
        charges: [...new Set(s.charges.map((c) => c.chargeName))],
      }))
      .sort((a, b) => b.continuousHours - a.continuousHours);

    return this.dataSinceService.wrap(
      filters,
      { thresholdHours, items },
      {
        fatigue: {
          filenamePrefix: 'reporte-personal-fatiga',
          columns: [
            { key: 'userName', header: 'Personal' },
            { key: 'grade', header: 'Grado' },
            { key: 'emergencyCode', header: 'Código emergencia' },
            { key: 'emergencyName', header: 'Emergencia' },
            { key: 'continuousHours', header: 'Horas continuas' },
            { key: 'startAt', header: 'Inicio (UTC)' },
            { key: 'endAt', header: 'Fin (UTC)' },
          ],
          rows: items,
        },
      },
    );
  }

  /** `/report/personnel/availability`: personal en servicio y fuera de servicio por día local (T1.6). */
  async getAvailability(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<AvailabilityData>> {
    const filters = resolveReportFilters(dto);
    const dataSince = await this.dataSinceService.getDataSince(filters.timezone);
    const note =
      'Estado vigente de cada usuario al cierre de cada día local según user_availability_change (T1.6).';

    if (!dataSince.userAvailability || filters.to < dataSince.userAvailability) {
      return this.dataSinceService.wrap(
        filters,
        { available: false, note, days: [] },
        {
          availability: {
            filenamePrefix: 'reporte-personal-disponibilidad',
            columns: [
              { key: 'date', header: 'Fecha' },
              { key: 'operational', header: 'En servicio' },
              { key: 'outOfService', header: 'Fuera de servicio' },
              { key: 'totalPersonnel', header: 'Total personal' },
            ],
            rows: [],
          },
        },
        dataSince,
      );
    }

    const userFilterSql = filters.userId ? `AND u.id = $2` : '';
    const params: unknown[] = [filters.toExclusiveUtc];
    if (filters.userId) params.push(filters.userId);

    const changes: { user_id: string; is_operational: boolean; occurred_at: Date }[] =
      await this.dataSource.query(
        `SELECT uac.user_id, uac.is_operational, uac.occurred_at
           FROM user_availability_change uac
           JOIN "user" u ON u.id = uac.user_id AND u.is_deleted = false
          WHERE uac.occurred_at < $1 ${userFilterSql}
          ORDER BY uac.user_id, uac.occurred_at ASC`,
        params,
      );

    const byUser = new Map<string, { is_operational: boolean; t: number }[]>();
    for (const c of changes) {
      const list = byUser.get(c.user_id) ?? [];
      list.push({ is_operational: Boolean(c.is_operational), t: new Date(c.occurred_at).getTime() });
      byUser.set(c.user_id, list);
    }

    const days: AvailabilityDayRow[] = [];
    for (let i = 0; i < filters.days; i++) {
      const dayYmd = addCalendarDays(filters.from, i);
      if (dataSince.userAvailability && dayYmd < dataSince.userAvailability) continue;
      const dayEndMs = localDayStartToUtc(addCalendarDays(dayYmd, 1), filters.timezone).getTime() - 1;

      let operational = 0;
      let outOfService = 0;
      for (const history of byUser.values()) {
        // Última fila con occurred_at <= fin del día local
        let state: boolean | null = null;
        for (const h of history) {
          if (h.t <= dayEndMs) state = h.is_operational;
          else break;
        }
        if (state === true) operational += 1;
        else if (state === false) outOfService += 1;
      }

      days.push({
        date: dayYmd,
        operational,
        outOfService,
        totalPersonnel: operational + outOfService,
      });
    }

    return this.dataSinceService.wrap(
      filters,
      { available: true, note, days },
      {
        availability: {
          filenamePrefix: 'reporte-personal-disponibilidad',
          columns: [
            { key: 'date', header: 'Fecha' },
            { key: 'operational', header: 'En servicio' },
            { key: 'outOfService', header: 'Fuera de servicio' },
            { key: 'totalPersonnel', header: 'Total personal' },
          ],
          rows: days,
        },
      },
      dataSince,
    );
  }

  /** `/report/personnel/command-transfers`: traspasos de mando por emergencia y duración media en el mando. */
  async getCommandTransfers(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<CommandTransfersData>> {
    const filters = resolveReportFilters(dto);
    const { spans } = await this.loadSpansForFilters(filters);

    // Tramos donde se ocupó el cargo `incident_commander` (por systemName).
    const ciSpans = spans.filter((s) =>
      s.charges.some((c) => c.systemName === 'incident_commander'),
    );

    const byEmergency = new Map<
      string,
      {
        emergencyId: string;
        emergencyCode: string;
        emergencyName: string;
        spans: PersonnelSpan[];
      }
    >();

    for (const s of ciSpans) {
      const entry = byEmergency.get(s.emergencyId) ?? {
        emergencyId: s.emergencyId,
        emergencyCode: s.emergencyCode,
        emergencyName: s.emergencyName,
        spans: [],
      };
      entry.spans.push(s);
      byEmergency.set(s.emergencyId, entry);
    }

    let totalTransfers = 0;
    let totalCiSpans = 0;
    let totalCiHours = 0;

    const items: CommandTransferEmergencyRow[] = [...byEmergency.values()]
      .map((e) => {
        const sorted = [...e.spans].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
        const commandersCount = sorted.length;
        const transfersCount = Math.max(0, commandersCount - 1);
        const sumHours = sorted.reduce((acc, s) => acc + s.continuousHours, 0);
        const avgCommandHours = commandersCount > 0 ? round2(sumHours / commandersCount) : 0;

        totalTransfers += transfersCount;
        totalCiSpans += commandersCount;
        totalCiHours += sumHours;

        return {
          emergencyId: e.emergencyId,
          emergencyCode: e.emergencyCode,
          emergencyName: e.emergencyName,
          commandersCount,
          transfersCount,
          avgCommandHours,
          commanders: sorted.map((s) => s.userName),
        };
      })
      .sort((a, b) => b.transfersCount - a.transfersCount || b.avgCommandHours - a.avgCommandHours);

    const totalEmergenciesWithTransfers = items.filter((i) => i.transfersCount > 0).length;
    const overallAvgCommandHours = totalCiSpans > 0 ? round2(totalCiHours / totalCiSpans) : null;

    return this.dataSinceService.wrap(
      filters,
      {
        totalEmergenciesWithTransfers,
        totalTransfers,
        overallAvgCommandHours,
        items,
      },
      {
        'command-transfers': {
          filenamePrefix: 'reporte-personal-traspasos-mando',
          columns: [
            { key: 'emergencyCode', header: 'Código' },
            { key: 'emergencyName', header: 'Emergencia' },
            { key: 'commandersCount', header: 'Comandantes (periodos)' },
            { key: 'transfersCount', header: 'Traspasos de mando' },
            { key: 'avgCommandHours', header: 'Duración media en el mando (h)' },
            { key: 'commandersJoined' as any, header: 'Comandantes' },
          ],
          rows: items.map((i) => ({ ...i, commandersJoined: i.commanders.join(' -> ') })),
        },
      },
    );
  }

  /**
   * Para reconstruir tramos que empezaron antes de `from` y siguen abiertos dentro del periodo,
   * buscamos las emergencias cuya fecha de inicio es `< toExclusiveUtc` y aplicamos los filtros de
   * tipo, zona y estado; luego `loadSpansForFilters` recorta los tramos a `[fromUtc, toExclusiveUtc)`.
   */
  private buildEmergencyFilterForSpans(filters: ResolvedReportFilters) {
    const base = buildEmergencyWhereClause(filters, {
      fromUtc: new Date(0),
      toExclusiveUtc: filters.toExclusiveUtc,
    });
    return base;
  }
}
