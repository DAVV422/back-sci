import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { getAppTimezone } from '../../config/timezone';
import { CsvTableSpec } from '../interceptors/csv-export.interceptor';
import {
  DataSinceMap,
  ReportEnvelope,
  ResolvedReportFilters,
  formatLocalDate,
} from '../utils/period.util';

export interface ReportEnvelopeWithCsv<T> extends ReportEnvelope<T> {
  __csvTables?: Record<string, CsvTableSpec>;
}

/** Entradas de bitácora que solo existen desde T1.7: la primera marca cuándo empezó a regir. */
const T17_LOG_SQL = `(description LIKE 'Liberado:%' OR description LIKE 'Asignación anulada:%')`;
/** Entradas de bitácora que solo existen desde T1.4. */
const T14_LOG_SQL = `(description LIKE 'Arribo a la escena:%' OR description LIKE 'Arribo corregido:%')`;

/**
 * Calcula `dataSince` para la respuesta de los reportes (T3.1): por cada dato de la fase 1, la
 * fecha local desde la que el sistema lo **registra de verdad**.
 *
 * Se mira cuándo se grabó cada dato, nunca la hora que declara: el inicio de una emergencia, una
 * liberación o un arribo se pueden cargar con una hora pasada, y una emergencia registrada hoy con
 * inicio en octubre no significa que haya historial desde octubre. Por eso:
 * - historial de estados: `created_at` de la primera fila no aproximada;
 * - arribo y liberación (T1.4, T1.7): la primera entrada de bitácora que solo esos cambios escriben;
 * - devoluciones y disponibilidad: su `occurred_at`, que siempre es la hora del servidor.
 *
 * Sin ningún registro devuelve `null` (indicador «sin datos todavía»). No se usa `migrations.timestamp`:
 * en TypeORM es el número de versión de la migración, no la fecha en que se aplicó.
 */
function toDate(val: unknown): Date | null {
  if (!val) return null;
  const dt = val instanceof Date ? val : new Date(String(val));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

@Injectable()
export class DataSinceService {
  constructor(private readonly dataSource: DataSource) {}

  async getDataSince(timezone: string = getAppTimezone()): Promise<DataSinceMap> {
    const rows = await this.dataSource.query(`
      SELECT
        (SELECT MIN(created_at) FROM emergency_state_change WHERE is_approximate = false) AS state_changes,
        (SELECT MIN(created_at) FROM action WHERE source = 'system' AND ${T14_LOG_SQL}) AS first_arrival,
        (SELECT MIN(created_at) FROM action WHERE source = 'system' AND ${T17_LOG_SQL}) AS attend_release,
        (SELECT MIN(occurred_at) FROM resource_return WHERE is_approximate = false) AS resource_return,
        (SELECT MIN(occurred_at) FROM user_availability_change WHERE is_approximate = false) AS user_availability
    `);

    const r = rows?.[0] ?? {};
    const local = (val: unknown): string | null => {
      const dt = toDate(val);
      return dt ? formatLocalDate(dt, timezone) : null;
    };

    return {
      stateChanges: local(r.state_changes),
      firstArrival: local(r.first_arrival),
      attendRelease: local(r.attend_release),
      resourceReturn: local(r.resource_return),
      userAvailability: local(r.user_availability),
    };
  }

  /**
   * Instante desde el que rige T1.7 (liberar distinto de anular): la primera liberación o anulación
   * registrada en la bitácora. Antes, `removed` era desmovilizar (suma horas); desde entonces es una
   * asignación anulada por error (no suma). Sin ninguna, `null`: todo `removed` es del régimen anterior.
   */
  async getAttendReleaseCutoff(): Promise<Date | null> {
    const rows = await this.dataSource.query(
      `SELECT MIN(created_at) AS cutoff FROM action WHERE source = 'system' AND ${T17_LOG_SQL}`,
    );
    return toDate(rows?.[0]?.cutoff);
  }

  async wrap<T>(
    filters: ResolvedReportFilters,
    data: T,
    csvTables?: Record<string, CsvTableSpec>,
    overrideDataSince?: DataSinceMap,
  ): Promise<ReportEnvelopeWithCsv<T>> {
    const dataSince = overrideDataSince ?? (await this.getDataSince(filters.timezone));
    const envelope: ReportEnvelopeWithCsv<T> = {
      filters: {
        from: filters.from,
        to: filters.to,
        timezone: filters.timezone,
        groupBy: filters.groupBy,
        ...(filters.typeId ? { typeId: filters.typeId } : {}),
        ...(filters.department ? { department: filters.department } : {}),
        ...(filters.municipality ? { municipality: filters.municipality } : {}),
        ...(filters.states ? { states: filters.states } : {}),
      },
      dataSince,
      data,
    };
    if (csvTables) {
      Object.defineProperty(envelope, '__csvTables', {
        value: csvTables,
        enumerable: false,
      });
    }
    return envelope;
  }
}
