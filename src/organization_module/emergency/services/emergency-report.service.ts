import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EmergencyAccessService, SCI_CHARGE } from './emergency-access.service';
import { DataSinceService } from '../../../report_module/services/data-since.service';
import { RawOrgEvent, buildPersonnelSpans } from '../../../report_module/services/personnel-report.service';
import {
  ReportCommander, ReportPatient, ReportPersonnelRow, ReportRegistration, ReportStateChange, ReportTimes, ReportVictims,
  buildCommanders, buildPatients, buildPersonnel, buildReportTimes, buildVictims,
} from '../emergency-report.builder';
import { commandPeriods } from '../../../incident_module/form-201/command-period';

export type ReportLogOption = 'none' | 'all' | 'manual';

export interface EmergencyReportOptions {
  readonly log: ReportLogOption;
  readonly patients: boolean;
  readonly images: boolean;
}

/** Informe completo de la emergencia (T8.8): todo lo registrado, en orden de lectura. */
export interface EmergencyFinalReport {
  readonly generatedAt: Date;
  readonly generatedBy: string;
  /** Emergencia abierta: cada página dice «Borrador: emergencia en curso». */
  readonly isDraft: boolean;
  readonly options: EmergencyReportOptions;
  readonly permissions: { readonly canViewPatients: boolean };
  readonly institution: { readonly name: string; readonly shortName: string | null; readonly hasLogo: boolean } | null;
  readonly emergency: {
    readonly id: string; readonly code: string; readonly name: string; readonly type: string | null;
    readonly locationDescription: string | null; readonly department: string | null; readonly municipality: string | null;
    readonly district: string | null; readonly coordinates: number[] | null; readonly coordinatesPc: number[] | null;
    readonly coordinatesE: number[] | null; readonly state: string; readonly timezone: string | null;
  };
  readonly times: ReportTimes;
  readonly stateChanges: ReportStateChange[];
  readonly assessment: Record<string, unknown> | null;
  readonly commanders: ReportCommander[];
  readonly personnel: { rows: ReportPersonnelRow[]; totalPeople: number; totalHours: number };
  readonly plans: Array<Record<string, unknown>>;
  readonly victims: ReportVictims;
  /** Solo con `patients=true` y permiso. */
  readonly patients: ReportPatient[] | null;
  readonly resources: {
    readonly vehicles: Array<{ code: string; type: string; plate: string | null; dispatchedAt: Date; returnedAt: Date | null; note: string | null }>;
    /** `vehicleCode`: salió cargado en ese vehículo. */
    readonly equipment: Array<{ name: string; dispatched: number; returned: number; notReturned: number; note: string | null; dispatchedAt: Date; vehicleCode: string | null }>;
  };
  /** El último 201 (mapa y croquis de la sección 10). */
  readonly lastForm201Id: string | null;
  /** Solo con «Incluir bitácora». */
  readonly log: Array<{ at: Date; author: string | null; text: string; source: string }> | null;
  readonly officialImagesCount: number;
  /** Solo con «Incluir imágenes oficiales». */
  readonly images: Array<{
    id: string; caption: string | null; uploadedAt: Date; takenAt: Date | null; uploadedBy: string | null; commander: string | null;
  }> | null;
}

/**
 * Arma el informe con unas pocas consultas, reutilizando el cálculo de tramos del reporte de
 * personal (casilla 14) y el criterio único de triage vigente.
 */
@Injectable()
export class EmergencyFinalReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: EmergencyAccessService,
    private readonly dataSince: DataSinceService,
  ) {}

  async build(emergencyId: string, user: { id: string; role: string }, options: EmergencyReportOptions, now = new Date()): Promise<EmergencyFinalReport> {
    const [emergency] = await this.dataSource.query(
      `SELECT e.*, COALESCE(et.name, e.type) AS type_name FROM emergency e
         LEFT JOIN emergency_type et ON et.id = e.type_id
        WHERE e.id = $1 AND e.is_deleted = false`,
      [emergencyId],
    );
    if (!emergency) throw new NotFoundException('Emergencia no encontrada.');
    await this.access.assertWasCommanderOrManager(emergencyId, user.id, user.role);
    const canViewPatients = await this.access.assertCanViewPatients(emergencyId, user.id, user.role).then(() => true, () => false);
    if (options.patients && !canViewPatients) {
      throw new ForbiddenException('No puedes ver los datos de los pacientes de esta emergencia.');
    }

    const q = <T = any>(sql: string, params: unknown[] = [emergencyId]): Promise<T[]> => this.dataSource.query(sql, params);
    const [
      [institution], [me], stateRows, [assessment], plans, orgEvents, cutoff, registrations, vehicles, equipment, logRows, images, attends,
    ] = await Promise.all([
      q(`SELECT name, short_name, logo_file_name FROM institution LIMIT 1`, []),
      q(`SELECT TRIM(name || ' ' || last_name) AS name FROM "user" WHERE id = $1`, [user.id]),
      q(`SELECT from_state, to_state, occurred_at, user_name, reason, is_approximate FROM emergency_state_change
          WHERE emergency_id = $1 ORDER BY occurred_at ASC, created_at ASC`),
      q(`SELECT ia.* FROM initial_assessment ia JOIN emergency e ON e.initial_assessment_id = ia.id
          WHERE e.id = $1 AND ia.is_deleted = false`),
      q(`SELECT f.*, TRIM(u.name || ' ' || u.last_name) AS author FROM form201 f LEFT JOIN "user" u ON u.id = f.user_id
          WHERE f.emergency_id = $1 AND f.is_deleted = false ORDER BY f.created_at ASC`),
      q<RawOrgEvent>(`SELECT oc.attend_id, oc.emergency_id, e.code AS emergency_code, e.name AS emergency_name, e.state AS emergency_state,
                closed.closed_at AS emergency_closed_at, oc.user_id,
                COALESCE(NULLIF(TRIM(u.name || ' ' || u.last_name), ''), oc.user_name) AS user_name, u.grade AS user_grade,
                oc.change_type, oc.charge_id, COALESCE(c.name, oc.charge_name) AS charge_name, c.system_name AS charge_system_name, oc.occurred_at
           FROM organization_change oc
           JOIN emergency e ON e.id = oc.emergency_id
           LEFT JOIN "user" u ON u.id = oc.user_id
           LEFT JOIN charge c ON c.id = oc.charge_id
           LEFT JOIN LATERAL (SELECT MAX(sc.occurred_at) AS closed_at FROM emergency_state_change sc
                               WHERE sc.emergency_id = e.id AND sc.to_state IN ('f', 'c')) closed ON true
          WHERE oc.emergency_id = $1
          ORDER BY oc.attend_id, oc.occurred_at ASC, oc.created_at ASC`),
      this.dataSince.getAttendReleaseCutoff(),
      q(`SELECT r.victim_id, v.identifier, v.age_estimated, v.gender, r.classification, r.occurred_at, r.created_at,
                hf.name AS destination, r.transport_means, r.transferred_by
           FROM registration r
           JOIN form207 f ON f.id = r.form207_id AND f.is_deleted = false
           JOIN victim v ON v.id = r.victim_id AND v.is_deleted = false
           LEFT JOIN health_facility hf ON hf.id = r.transfer_destination_id
          WHERE f.emergency_id = $1`),
      q(`SELECT v.code, v.vehicle_type, v.plate, d.created_at AS dispatched_at, d.returned_at, d.note FROM vehicle_dispatch d
           JOIN vehicle v ON v.id = d.vehicle_id
          WHERE d.emergency_id = $1 AND d.is_deleted = false ORDER BY d.created_at ASC`),
      q(`SELECT eq.name, r.amount, r.amount_returned, r.note, r.created_at, v.code AS vehicle_code FROM resource r
           JOIN equipment eq ON eq.id = r.equipment_id
           LEFT JOIN vehicle_dispatch d ON d.id = r.vehicle_dispatch_id
           LEFT JOIN vehicle v ON v.id = d.vehicle_id
          WHERE r.emergency_id = $1 AND r.is_deleted = false ORDER BY r.created_at ASC`),
      options.log === 'none'
        ? Promise.resolve([])
        : q(`SELECT COALESCE(a.occurred_at, a.created_at) AS at, TRIM(u.name || ' ' || u.last_name) AS author, a.description, a.source
               FROM action a LEFT JOIN "user" u ON u.id = a.user_id
              WHERE a.emergency_id = $1 AND a.is_deleted = false ${options.log === 'manual' ? `AND a.source <> 'system'` : ''}
              ORDER BY COALESCE(a.occurred_at, a.created_at) ASC, a.created_at ASC`),
      q(`SELECT i.id, i.caption, i.uploaded_at, i.taken_at, TRIM(u.name || ' ' || u.last_name) AS uploaded_by
           FROM emergency_image i LEFT JOIN "user" u ON u.id = i.uploaded_by_id
          WHERE i.emergency_id = $1 AND i.is_official = true AND i.deleted_at IS NULL ORDER BY i.uploaded_at ASC`),
      q(`SELECT a.user_id, TRIM(u.name || ' ' || u.last_name) AS name, COALESCE(a.occurred_at, a.created_at) AS start, a.released_at
           FROM attend a JOIN "user" u ON u.id = a.user_id
          WHERE a.emergency_id = $1 AND a.is_deleted = false AND a.charge_system_name = $2`, [emergencyId, SCI_CHARGE.INCIDENT_COMMANDER]),
    ]);

    const { spans } = buildPersonnelSpans(orgEvents, {
      fromUtc: new Date(0), toExclusiveUtc: new Date(8.64e15), attendReleaseCutoff: cutoff, now,
    });
    const stateChanges: ReportStateChange[] = stateRows.map((r: any) => ({
      fromState: r.from_state, toState: r.to_state, occurredAt: new Date(r.occurred_at), userName: r.user_name, reason: r.reason, isApproximate: r.is_approximate,
    }));
    const patients = buildPatients(registrations.map((r: any): ReportRegistration => ({
      victimId: r.victim_id, identifier: r.identifier, age: r.age_estimated, gender: r.gender, classification: r.classification,
      occurredAt: r.occurred_at ? new Date(r.occurred_at) : null, createdAt: new Date(r.created_at),
      destination: r.destination, transportMeans: r.transport_means, transferredBy: r.transferred_by,
    })));
    // Mando en que se subió cada imagen: el mismo cálculo de periodos que el anexo del 201.
    const periods = commandPeriods(
      attends.map((a: any) => ({ userId: a.user_id, start: new Date(a.start), releasedAt: a.released_at ? new Date(a.released_at) : null })),
      new Date(emergency.created_at),
    );
    const names = new Map<string, string>(attends.map((a: any) => [a.user_id, a.name]));
    const commanderAt = (at: Date) => {
      const p = periods.find((x) => x.from.getTime() <= at.getTime() && (x.to === null || at.getTime() < x.to.getTime()));
      return p?.userId ? (names.get(p.userId) ?? null) : null;
    };

    return {
      generatedAt: now,
      generatedBy: me?.name ?? '',
      isDraft: emergency.state !== 'f' && emergency.state !== 'c',
      options,
      permissions: { canViewPatients },
      institution: institution ? { name: institution.name, shortName: institution.short_name, hasLogo: !!institution.logo_file_name } : null,
      emergency: {
        id: emergency.id, code: emergency.code, name: emergency.name, type: emergency.type_name ?? null,
        locationDescription: emergency.location_description ?? null, department: emergency.department ?? null,
        municipality: emergency.municipality ?? null, district: emergency.district ?? null,
        coordinates: geoPoint(emergency.coordinates), coordinatesPc: geoPoint(emergency.coordinates_pc), coordinatesE: geoPoint(emergency.coordinates_e),
        state: emergency.state, timezone: emergency.timezone ?? null,
      },
      times: buildReportTimes(
        { state: emergency.state, occurredAt: emergency.occurred_at ? new Date(emergency.occurred_at) : null, createdAt: new Date(emergency.created_at),
          firstArrivalAt: emergency.first_arrival_at ? new Date(emergency.first_arrival_at) : null },
        stateChanges, now,
      ),
      stateChanges,
      assessment: assessment
        ? pick(assessment, ['hazard_type', 'nature_of_incident', 'threats', 'affected_area', 'isolation', 'severity_level',
          'affected_people_estimated', 'situation_description', 'weather_conditions'])
        : null,
      commanders: buildCommanders(spans),
      personnel: buildPersonnel(spans),
      plans: plans.map((f: any) => ({
        id: f.id, code: f.code, author: f.author, isFinalized: f.is_finalized, createdAt: f.created_at, finalizedAt: f.finalized_at,
        nature: f.nature, thread: f.thread, affectedArea: f.affected_area, objectives: f.objectives, strategies: f.strategies,
        tactics: f.tactics, safetyMessage: f.safety_message, communicationsChannel: f.communications_channel,
        entryRoute: f.entry_route, egressRoute: f.egress_route,
      })),
      victims: buildVictims(patients),
      patients: options.patients ? patients : null,
      resources: {
        vehicles: vehicles.map((v: any) => ({
          code: v.code, type: v.vehicle_type, plate: v.plate, dispatchedAt: v.dispatched_at, returnedAt: v.returned_at, note: v.note,
        })),
        equipment: equipment.map((r: any) => ({
          name: r.name, dispatched: r.amount, returned: r.amount_returned ?? 0,
          notReturned: Math.max(0, r.amount - (r.amount_returned ?? 0)), note: r.note, dispatchedAt: r.created_at,
          vehicleCode: r.vehicle_code ?? null,
        })),
      },
      lastForm201Id: plans.length ? plans[plans.length - 1].id : null,
      log: options.log === 'none' ? null : logRows.map((a: any) => ({ at: a.at, author: a.author, text: a.description, source: a.source })),
      officialImagesCount: images.length,
      images: options.images
        ? images.map((i: any) => ({
          id: i.id, caption: i.caption, uploadedAt: i.uploaded_at, takenAt: i.taken_at, uploadedBy: i.uploaded_by,
          commander: commanderAt(new Date(i.uploaded_at)),
        }))
        : null,
    };
  }
}

function pick(row: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, row[k] ?? null]));
}

/**
 * Coordenadas `[lng, lat]`, o `null`. Las columnas son `simple-array`: la consulta directa (sin la
 * entidad) las devuelve como texto «-63.18,-17.78».
 */
export function geoPoint(value: unknown): number[] | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const parts = value.split(',').map((v) => Number(v.trim()));
    return parts.length === 2 && parts.every((n) => Number.isFinite(n)) ? parts : null;
  }
  if (Array.isArray(value)) return value.map(Number);
  const coords = (value as { coordinates?: number[] }).coordinates;
  return Array.isArray(coords) ? coords : null;
}
