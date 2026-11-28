import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TRANSPORT_MEANS } from '../../victim_registry_module/registration/entities/registration.entity';
import { ReportFilterDto } from '../dto/report-filter.dto';
import {
  buildEmergencyWhereClause,
  formatLocalDate,
  pgLocalPeriodExpr,
  resolveReportFilters,
} from '../utils/period.util';
import { DataSinceService, ReportEnvelopeWithCsv } from './data-since.service';

export interface TriageBreakdown {
  total: number;
  rojo: number;
  amarillo: number;
  verde: number;
  negro: number;
}

export interface ByTriagePeriodRow extends TriageBreakdown {
  period: string;
}

export interface ByTriageTypeRow extends TriageBreakdown {
  typeId: string | null;
  typeName: string;
}

export interface VictimByTriageData {
  totals: TriageBreakdown;
  byPeriod: ByTriagePeriodRow[];
  byType: ByTriageTypeRow[];
}

export interface DemographicsRow {
  ageRange: string;
  gender: string;
  count: number;
}

export interface VictimDemographicsData {
  total: number;
  byAgeRange: { ageRange: string; count: number; percentage: number }[];
  byGender: { gender: string; count: number; percentage: number }[];
  matrix: DemographicsRow[];
}

export interface VictimTransfersData {
  totalTransferred: number;
  byDestination: { facilityId: string | null; facilityName: string; count: number; percentage: number }[];
  byMeans: { means: string; label: string; count: number; percentage: number }[];
}

export interface TriageEvolutionData {
  totalVictims: number;
  reEvaluatedVictims: number;
  worsened: number;
  improved: number;
  unchanged: number;
  correctionsFromBlack: number;
}

export interface DeceasedByTypeRow {
  typeId: string | null;
  typeName: string;
  deceasedCount: number;
  totalVictims: number;
  mortalityRate: number;
}

export interface Pending207Row {
  emergencyId: string;
  code: string;
  name: string;
  date: string;
  state: string;
  openFormsCount: number;
  victimsCount: number;
}

const AGE_RANGE_ORDER = ['0-4', '5-14', '15-29', '30-44', '45-59', '60+', 'No determinada'] as const;

const MEANS_LABELS: Record<string, string> = {
  ambulancia: 'Ambulancia',
  aereo: 'Aéreo',
  embarcacion: 'Embarcación',
  otro: 'Otro',
};

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

/**
 * Reporte de víctimas (§2 de 08, T3.3).
 * Privacidad: devuelve exclusivamente agregados (y en `/pending-207`, solo código, nombre y fecha
 * de la emergencia). Jamás expone `identifier`, `cellphone` ni `referenceCellphone`.
 */
@Injectable()
export class VictimReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly dataSinceService: DataSinceService,
  ) {}

  /**
   * CTE común que colapsa los registros de triage al estado vigente de cada víctima por emergencia
   * (`DISTINCT ON (f.emergency_id, r.victim_id)` ordenado por `COALESCE(r.occurred_at, r.created_at) DESC, r.created_at DESC`),
   * la misma regla que `RegistrationService.getTriageSummaryByEmergency` y `EmergencyService.attachVictimCounts`.
   */
  private latestVictimRegistrationCte(whereSql: string): string {
    return `
      WITH latest_victim AS (
        SELECT DISTINCT ON (f.emergency_id, r.victim_id)
               f.emergency_id,
               r.victim_id,
               r.classification,
               e.type_id,
               COALESCE(et.name, e.type, 'Sin clasificar') AS type_name,
               COALESCE(e.occurred_at, e.created_at) AS emergency_occurred_at,
               v.age_estimated,
               v.gender
          FROM registration r
          JOIN form207 f ON f.id = r.form207_id AND f.is_deleted = false
          JOIN victim v ON v.id = r.victim_id AND v.is_deleted = false
          JOIN emergency e ON e.id = f.emergency_id
          LEFT JOIN emergency_type et ON et.id = e.type_id
         WHERE ${whereSql}
         ORDER BY f.emergency_id, r.victim_id, COALESCE(r.occurred_at, r.created_at) DESC, r.created_at DESC
      )`;
  }

  /** `/report/victims/by-triage`: víctimas por clasificación vigente, por periodo y por tipo. */
  async getByTriage(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<VictimByTriageData>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params, nextIndex } = buildEmergencyWhereClause(filters);
    const cte = this.latestVictimRegistrationCte(whereSql);
    const periodExpr = pgLocalPeriodExpr('lv.emergency_occurred_at', filters.groupBy, `$${nextIndex}`);

    const [periodRows, typeRows]: [
      { period: string; rojo: string; amarillo: string; verde: string; negro: string; total: string }[],
      {
        type_id: string | null;
        type_name: string;
        rojo: string;
        amarillo: string;
        verde: string;
        negro: string;
        total: string;
      }[],
    ] = await Promise.all([
      this.dataSource.query(
        `${cte}
         SELECT ${periodExpr} AS period,
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE lv.classification = 'rojo') AS rojo,
                COUNT(*) FILTER (WHERE lv.classification = 'amarillo') AS amarillo,
                COUNT(*) FILTER (WHERE lv.classification = 'verde') AS verde,
                COUNT(*) FILTER (WHERE lv.classification = 'negro') AS negro
           FROM latest_victim lv
          GROUP BY period
          ORDER BY period ASC`,
        [...params, filters.timezone],
      ),
      this.dataSource.query(
        `${cte}
         SELECT lv.type_id,
                lv.type_name,
                COUNT(*) AS total,
                COUNT(*) FILTER (WHERE lv.classification = 'rojo') AS rojo,
                COUNT(*) FILTER (WHERE lv.classification = 'amarillo') AS amarillo,
                COUNT(*) FILTER (WHERE lv.classification = 'verde') AS verde,
                COUNT(*) FILTER (WHERE lv.classification = 'negro') AS negro
           FROM latest_victim lv
          GROUP BY lv.type_id, lv.type_name
          ORDER BY COUNT(*) DESC, lv.type_name ASC`,
        params,
      ),
    ]);

    const byPeriod: ByTriagePeriodRow[] = periodRows.map((r) => ({
      period: r.period,
      total: Number(r.total),
      rojo: Number(r.rojo),
      amarillo: Number(r.amarillo),
      verde: Number(r.verde),
      negro: Number(r.negro),
    }));

    const byType: ByTriageTypeRow[] = typeRows.map((r) => ({
      typeId: r.type_id,
      typeName: r.type_name,
      total: Number(r.total),
      rojo: Number(r.rojo),
      amarillo: Number(r.amarillo),
      verde: Number(r.verde),
      negro: Number(r.negro),
    }));

    const totals = byType.reduce(
      (acc, r) => ({
        total: acc.total + r.total,
        rojo: acc.rojo + r.rojo,
        amarillo: acc.amarillo + r.amarillo,
        verde: acc.verde + r.verde,
        negro: acc.negro + r.negro,
      }),
      { total: 0, rojo: 0, amarillo: 0, verde: 0, negro: 0 },
    );

    return this.dataSinceService.wrap(
      filters,
      { totals, byPeriod, byType },
      {
        'by-triage': {
          filenamePrefix: 'reporte-victimas-por-triage',
          columns: [
            { key: 'typeName', header: 'Tipo de emergencia' },
            { key: 'total', header: 'Total víctimas' },
            { key: 'rojo', header: 'Rojo (Inmediato)' },
            { key: 'amarillo', header: 'Amarillo (Diferido)' },
            { key: 'verde', header: 'Verde (Leve)' },
            { key: 'negro', header: 'Negro (Fallecido)' },
          ],
          rows: byType,
        },
        'by-period': {
          filenamePrefix: 'reporte-victimas-triage-periodo',
          columns: [
            { key: 'period', header: 'Periodo' },
            { key: 'total', header: 'Total víctimas' },
            { key: 'rojo', header: 'Rojo' },
            { key: 'amarillo', header: 'Amarillo' },
            { key: 'verde', header: 'Verde' },
            { key: 'negro', header: 'Negro' },
          ],
          rows: byPeriod,
        },
      },
    );
  }

  /** `/report/victims/demographics`: víctimas por sexo y rango de edad (0-4, 5-14, 15-29, 30-44, 45-59, 60+, No determinada). */
  async getDemographics(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<VictimDemographicsData>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters);
    const cte = this.latestVictimRegistrationCte(whereSql);

    const rows: { age_range: string; gender_norm: string; count: string }[] =
      await this.dataSource.query(
        `${cte}
         SELECT CASE
                  WHEN lv.age_estimated IS NULL THEN 'No determinada'
                  WHEN lv.age_estimated <= 4 THEN '0-4'
                  WHEN lv.age_estimated <= 14 THEN '5-14'
                  WHEN lv.age_estimated <= 29 THEN '15-29'
                  WHEN lv.age_estimated <= 44 THEN '30-44'
                  WHEN lv.age_estimated <= 59 THEN '45-59'
                  ELSE '60+'
                END AS age_range,
                CASE
                  WHEN lv.gender IS NULL OR TRIM(lv.gender) = '' OR LOWER(TRIM(lv.gender)) IN ('no determinado', 'no determinada', 'nd', 'otro')
                    THEN 'No determinado'
                  WHEN LOWER(TRIM(lv.gender)) IN ('m', 'masculino', 'hombre') THEN 'Masculino'
                  WHEN LOWER(TRIM(lv.gender)) IN ('f', 'femenino', 'mujer') THEN 'Femenino'
                  ELSE TRIM(lv.gender)
                END AS gender_norm,
                COUNT(*) AS count
           FROM latest_victim lv
          GROUP BY age_range, gender_norm`,
        params,
      );

    let total = 0;
    const ageTotals = new Map<string, number>(AGE_RANGE_ORDER.map((r) => [r, 0]));
    const genderTotals = new Map<string, number>();
    const matrix: DemographicsRow[] = [];

    for (const r of rows) {
      const count = Number(r.count);
      total += count;
      ageTotals.set(r.age_range, (ageTotals.get(r.age_range) ?? 0) + count);
      genderTotals.set(r.gender_norm, (genderTotals.get(r.gender_norm) ?? 0) + count);
      matrix.push({ ageRange: r.age_range, gender: r.gender_norm, count });
    }

    const byAgeRange = AGE_RANGE_ORDER.map((ageRange) => {
      const count = ageTotals.get(ageRange) ?? 0;
      return {
        ageRange,
        count,
        percentage: total > 0 ? round1((count / total) * 100) : 0,
      };
    });

    const byGender = [...genderTotals.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([gender, count]) => ({
        gender,
        count,
        percentage: total > 0 ? round1((count / total) * 100) : 0,
      }));

    return this.dataSinceService.wrap(
      filters,
      { total, byAgeRange, byGender, matrix },
      {
        'by-age': {
          filenamePrefix: 'reporte-victimas-edad',
          columns: [
            { key: 'ageRange', header: 'Rango de edad' },
            { key: 'count', header: 'Víctimas' },
            { key: 'percentage', header: 'Porcentaje (%)' },
          ],
          rows: byAgeRange,
        },
        'by-gender': {
          filenamePrefix: 'reporte-victimas-sexo',
          columns: [
            { key: 'gender', header: 'Sexo' },
            { key: 'count', header: 'Víctimas' },
            { key: 'percentage', header: 'Porcentaje (%)' },
          ],
          rows: byGender,
        },
      },
    );
  }

  /** `/report/victims/transfers`: traslados por centro de salud de destino y por medio (según el traslado vigente de cada víctima). */
  async getTransfers(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<VictimTransfersData>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters);

    // Último registro con traslado por víctima y emergencia (igual que `buildVictimStatuses` en el front).
    const transferCte = `
      WITH latest_transfer AS (
        SELECT DISTINCT ON (f.emergency_id, r.victim_id)
               f.emergency_id,
               r.victim_id,
               r.transfer_destination_id,
               hf.name AS facility_name,
               r.transport_means
          FROM registration r
          JOIN form207 f ON f.id = r.form207_id AND f.is_deleted = false
          JOIN victim v ON v.id = r.victim_id AND v.is_deleted = false
          JOIN emergency e ON e.id = f.emergency_id
          LEFT JOIN health_facility hf ON hf.id = r.transfer_destination_id
         WHERE ${whereSql}
           AND (r.transfer_destination_id IS NOT NULL OR r.transport_means IS NOT NULL)
         ORDER BY f.emergency_id, r.victim_id, COALESCE(r.occurred_at, r.created_at) DESC, r.created_at DESC
      )`;

    const [destRows, meansRows]: [
      { facility_id: string | null; facility_name: string; count: string }[],
      { transport_means: string; count: string }[],
    ] = await Promise.all([
      this.dataSource.query(
        `${transferCte}
         SELECT lt.transfer_destination_id AS facility_id,
                COALESCE(lt.facility_name, 'Sin destino especificado') AS facility_name,
                COUNT(*) AS count
           FROM latest_transfer lt
          WHERE lt.transfer_destination_id IS NOT NULL
          GROUP BY lt.transfer_destination_id, COALESCE(lt.facility_name, 'Sin destino especificado')
          ORDER BY COUNT(*) DESC, facility_name ASC`,
        params,
      ),
      this.dataSource.query(
        `${transferCte}
         SELECT lt.transport_means, COUNT(*) AS count
           FROM latest_transfer lt
          WHERE lt.transport_means IS NOT NULL
          GROUP BY lt.transport_means
          ORDER BY COUNT(*) DESC`,
        params,
      ),
    ]);

    const totalTransferred = destRows.reduce((sum, r) => sum + Number(r.count), 0) ||
      meansRows.reduce((sum, r) => sum + Number(r.count), 0);

    const byDestination = destRows.map((r) => {
      const count = Number(r.count);
      return {
        facilityId: r.facility_id,
        facilityName: r.facility_name,
        count,
        percentage: totalTransferred > 0 ? round1((count / totalTransferred) * 100) : 0,
      };
    });

    const meansCounts = new Map(meansRows.map((r) => [r.transport_means, Number(r.count)]));
    const byMeans = TRANSPORT_MEANS.filter((m) => meansCounts.has(m)).map((m) => {
      const count = meansCounts.get(m)!;
      return {
        means: m,
        label: MEANS_LABELS[m] ?? m,
        count,
        percentage: totalTransferred > 0 ? round1((count / totalTransferred) * 100) : 0,
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { totalTransferred, byDestination, byMeans },
      {
        destinations: {
          filenamePrefix: 'reporte-victimas-traslados-destino',
          columns: [
            { key: 'facilityName', header: 'Centro de salud de destino' },
            { key: 'count', header: 'Traslados' },
            { key: 'percentage', header: 'Porcentaje (%)' },
          ],
          rows: byDestination,
        },
        means: {
          filenamePrefix: 'reporte-victimas-traslados-medio',
          columns: [
            { key: 'label', header: 'Medio de traslado' },
            { key: 'count', header: 'Traslados' },
            { key: 'percentage', header: 'Porcentaje (%)' },
          ],
          rows: byMeans,
        },
      },
    );
  }

  /**
   * `/report/victims/triage-evolution`: evolución entre la primera y la última evaluación de cada víctima.
   * Escala de gravedad: verde (1) < amarillo (2) < rojo (3) < negro (4).
   * Pasar de negro a otro color es una corrección de registro (`correctionsFromBlack`), no una mejora.
   */
  async getTriageEvolution(dto: ReportFilterDto): Promise<ReportEnvelopeWithCsv<TriageEvolutionData>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters);

    const rows: {
      first_class: string;
      last_class: string;
      evaluations: string;
    }[] = await this.dataSource.query(
      `WITH per_victim AS (
         SELECT f.emergency_id,
                r.victim_id,
                COUNT(*) AS evaluations,
                (ARRAY_AGG(r.classification ORDER BY COALESCE(r.occurred_at, r.created_at) ASC, r.created_at ASC))[1] AS first_class,
                (ARRAY_AGG(r.classification ORDER BY COALESCE(r.occurred_at, r.created_at) DESC, r.created_at DESC))[1] AS last_class
           FROM registration r
           JOIN form207 f ON f.id = r.form207_id AND f.is_deleted = false
           JOIN victim v ON v.id = r.victim_id AND v.is_deleted = false
           JOIN emergency e ON e.id = f.emergency_id
          WHERE ${whereSql}
          GROUP BY f.emergency_id, r.victim_id
       )
       SELECT first_class, last_class, evaluations FROM per_victim`,
      params,
    );

    const severity: Record<string, number> = { verde: 1, amarillo: 2, rojo: 3, negro: 4 };
    let totalVictims = 0;
    let reEvaluatedVictims = 0;
    let worsened = 0;
    let improved = 0;
    let unchanged = 0;
    let correctionsFromBlack = 0;

    for (const r of rows) {
      totalVictims += 1;
      const evals = Number(r.evaluations);
      if (evals <= 1) {
        unchanged += 1;
        continue;
      }
      reEvaluatedVictims += 1;
      const firstSev = severity[r.first_class] ?? 0;
      const lastSev = severity[r.last_class] ?? 0;
      if (r.first_class === 'negro' && r.last_class !== 'negro') {
        correctionsFromBlack += 1;
      } else if (lastSev > firstSev) {
        worsened += 1;
      } else if (lastSev < firstSev) {
        improved += 1;
      } else {
        unchanged += 1;
      }
    }

    const data: TriageEvolutionData = {
      totalVictims,
      reEvaluatedVictims,
      worsened,
      improved,
      unchanged,
      correctionsFromBlack,
    };

    return this.dataSinceService.wrap(
      filters,
      data,
      {
        evolution: {
          filenamePrefix: 'reporte-victimas-evolucion-triage',
          columns: [
            { key: 'category', header: 'Evolución' },
            { key: 'count', header: 'Víctimas' },
          ],
          rows: [
            { category: 'Empeoraron', count: worsened },
            { category: 'Mejoraron', count: improved },
            { category: 'Sin cambio de clasificación', count: unchanged },
            { category: 'Correcciones (de negro a otro color)', count: correctionsFromBlack },
          ],
        },
      },
    );
  }

  /** `/report/victims/deceased`: fallecidos (negro vigente) por tipo de emergencia. */
  async getDeceased(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ totalDeceased: number; items: DeceasedByTypeRow[] }>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters);
    const cte = this.latestVictimRegistrationCte(whereSql);

    const rows: {
      type_id: string | null;
      type_name: string;
      deceased: string;
      total: string;
    }[] = await this.dataSource.query(
      `${cte}
       SELECT lv.type_id,
              lv.type_name,
              COUNT(*) FILTER (WHERE lv.classification = 'negro') AS deceased,
              COUNT(*) AS total
         FROM latest_victim lv
        GROUP BY lv.type_id, lv.type_name
       HAVING COUNT(*) FILTER (WHERE lv.classification = 'negro') > 0
        ORDER BY deceased DESC, lv.type_name ASC`,
      params,
    );

    let totalDeceased = 0;
    const items: DeceasedByTypeRow[] = rows.map((r) => {
      const deceasedCount = Number(r.deceased);
      const totalVictims = Number(r.total);
      totalDeceased += deceasedCount;
      return {
        typeId: r.type_id,
        typeName: r.type_name,
        deceasedCount,
        totalVictims,
        mortalityRate: totalVictims > 0 ? round1((deceasedCount / totalVictims) * 100) : 0,
      };
    });

    return this.dataSinceService.wrap(
      filters,
      { totalDeceased, items },
      {
        deceased: {
          filenamePrefix: 'reporte-victimas-fallecidos',
          columns: [
            { key: 'typeName', header: 'Tipo de emergencia' },
            { key: 'deceasedCount', header: 'Fallecidos (Negro)' },
            { key: 'totalVictims', header: 'Total víctimas del tipo' },
            { key: 'mortalityRate', header: 'Tasa (%)' },
          ],
          rows: items,
        },
      },
    );
  }

  /** `/report/victims/pending-207`: emergencias cerradas con víctimas y algún F207 sin finalizar. */
  async getPending207(
    dto: ReportFilterDto,
  ): Promise<ReportEnvelopeWithCsv<{ total: number; items: Pending207Row[] }>> {
    const filters = resolveReportFilters(dto);
    const { whereSql, params } = buildEmergencyWhereClause(filters, { includeStatesFilter: false });

    const rows: {
      id: string;
      code: string;
      name: string;
      occurred_at: Date;
      state: string;
      open_forms: string;
      victims: string;
    }[] = await this.dataSource.query(
      `SELECT e.id,
              e.code,
              e.name,
              COALESCE(e.occurred_at, e.created_at) AS occurred_at,
              e.state,
              COUNT(DISTINCT f.id) FILTER (WHERE f.is_finalized = false) AS open_forms,
              COUNT(DISTINCT r.victim_id) AS victims
         FROM emergency e
         JOIN form207 f ON f.emergency_id = e.id AND f.is_deleted = false
         LEFT JOIN registration r ON r.form207_id = f.id
         LEFT JOIN victim v ON v.id = r.victim_id AND v.is_deleted = false
        WHERE ${whereSql}
          AND e.state IN ('f', 'c')
        GROUP BY e.id, e.code, e.name, COALESCE(e.occurred_at, e.created_at), e.state
       HAVING COUNT(DISTINCT f.id) FILTER (WHERE f.is_finalized = false) > 0
          AND COUNT(DISTINCT v.id) > 0
        ORDER BY COALESCE(e.occurred_at, e.created_at) DESC`,
      params,
    );

    const items: Pending207Row[] = rows.map((r) => ({
      emergencyId: r.id,
      code: r.code,
      name: r.name,
      date: formatLocalDate(new Date(r.occurred_at), filters.timezone),
      state: r.state,
      openFormsCount: Number(r.open_forms),
      victimsCount: Number(r.victims),
    }));

    return this.dataSinceService.wrap(
      filters,
      { total: items.length, items },
      {
        'pending-207': {
          filenamePrefix: 'reporte-victimas-207-pendientes',
          columns: [
            { key: 'code', header: 'Código' },
            { key: 'name', header: 'Emergencia' },
            { key: 'date', header: 'Fecha' },
            { key: 'openFormsCount', header: 'Planillas 207 abiertas' },
            { key: 'victimsCount', header: 'Víctimas registradas' },
          ],
          rows: items,
        },
      },
    );
  }
}
