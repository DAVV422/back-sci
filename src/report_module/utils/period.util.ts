import { BadRequestException } from '@nestjs/common';
import { getAppTimezone, utcOffsetOf } from '../../config/timezone';
import { EmergencyStatus } from '../../organization_module/emergency/enums/emergency-status.enum';
import { Department } from '../../organization_module/emergency/enums/department.enum';
import { REPORT_GROUP_BY, ReportFilterDto, ReportGroupBy } from '../dto/report-filter.dto';

/** Rango máximo permitido: 3 años (1096 días, contempla año bisiesto). */
export const MAX_REPORT_DAYS = 1096;
/** Por defecto: últimos 30 días de calendario en la zona de la institución. */
export const DEFAULT_REPORT_DAYS = 30;

export interface ResolvedReportFilters {
  /** `YYYY-MM-DD` local inclusivo. */
  from: string;
  /** `YYYY-MM-DD` local inclusivo. */
  to: string;
  /** Inicio del día `from` (00:00:00 local) convertido a UTC. */
  fromUtc: Date;
  /** Fin exclusivo: 00:00:00 local del día siguiente a `to`, convertido a UTC. */
  toExclusiveUtc: Date;
  /** Inicio del periodo anterior de igual duración (para comparaciones en `/by-type`). */
  previousFromUtc: Date;
  /** Fin exclusivo del periodo anterior (= `fromUtc`). */
  previousToExclusiveUtc: Date;
  /** Días de calendario abarcados (`to - from + 1`). */
  days: number;
  timezone: string;
  groupBy: ReportGroupBy;
  typeId?: string;
  department?: Department;
  municipality?: string;
  states?: EmergencyStatus[];
  userId?: string;
  hours: number;
}

export interface DataSinceMap {
  stateChanges: string | null;
  firstArrival: string | null;
  attendRelease: string | null;
  resourceReturn: string | null;
  userAvailability: string | null;
}

export interface ReportEnvelope<T> {
  filters: {
    from: string;
    to: string;
    timezone: string;
    groupBy: ReportGroupBy;
    typeId?: string;
    department?: Department;
    municipality?: string;
    states?: EmergencyStatus[];
  };
  dataSince: DataSinceMap;
  data: T;
}

/** Convierte un instante a fecha `YYYY-MM-DD` en la zona horaria indicada. */
export function formatLocalDate(instant: Date, timezone: string = getAppTimezone()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Suma o resta días a una fecha de calendario `YYYY-MM-DD` sin depender de la zona del servidor. */
export function addCalendarDays(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/** Valida que `YYYY-MM-DD` sea una fecha real del calendario (rechaza p. ej. `2026-02-30`). */
export function isValidCalendarDate(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Instante UTC correspondiente a las `00:00:00` del día `ymd` en la zona `timezone`.
 * Ejemplo en `America/La_Paz` (`-04:00`): `2026-11-30` → `2026-11-30T04:00:00.000Z`.
 */
export function localDayStartToUtc(ymd: string, timezone: string = getAppTimezone()): Date {
  if (!isValidCalendarDate(ymd)) {
    throw new BadRequestException(`Fecha inválida: ${ymd}.`);
  }
  const probe = new Date(`${ymd}T12:00:00Z`);
  const offset = utcOffsetOf(timezone, probe);
  return new Date(`${ymd}T00:00:00${offset}`);
}

/**
 * Resuelve y valida los filtros del reporte en la zona de la institución (`APP_TIMEZONE`).
 */
export function resolveReportFilters(
  dto: ReportFilterDto = {},
  now: Date = new Date(),
  timezone: string = getAppTimezone(),
): ResolvedReportFilters {
  const todayLocal = formatLocalDate(now, timezone);
  const to = dto.to ?? todayLocal;
  const from = dto.from ?? addCalendarDays(to, -(DEFAULT_REPORT_DAYS - 1));

  if (!isValidCalendarDate(from)) {
    throw new BadRequestException('from: fecha no válida.');
  }
  if (!isValidCalendarDate(to)) {
    throw new BadRequestException('to: fecha no válida.');
  }
  if (from > to) {
    throw new BadRequestException('El rango de fechas no es válido: "from" no puede ser posterior a "to".');
  }

  const fromUtc = localDayStartToUtc(from, timezone);
  const nextDay = addCalendarDays(to, 1);
  const toExclusiveUtc = localDayStartToUtc(nextDay, timezone);

  const days = Math.round((Date.parse(`${nextDay}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  if (days > MAX_REPORT_DAYS) {
    throw new BadRequestException(`El rango máximo permitido es de 3 años (${MAX_REPORT_DAYS} días).`);
  }

  const prevFrom = addCalendarDays(from, -days);
  const previousFromUtc = localDayStartToUtc(prevFrom, timezone);
  const previousToExclusiveUtc = fromUtc;

  const groupBy: ReportGroupBy =
    dto.groupBy && REPORT_GROUP_BY.includes(dto.groupBy) ? dto.groupBy : 'day';

  return {
    from,
    to,
    fromUtc,
    toExclusiveUtc,
    previousFromUtc,
    previousToExclusiveUtc,
    days,
    timezone,
    groupBy,
    typeId: dto.typeId || undefined,
    department: dto.department || undefined,
    municipality: dto.municipality?.trim() || undefined,
    states: dto.states?.length ? dto.states : undefined,
    userId: dto.userId || undefined,
    hours: dto.hours && dto.hours > 0 ? dto.hours : 12,
  };
}

/**
 * Etiqueta de periodo local (`YYYY-MM-DD`, `YYYY-MM` o `YYYY`) para un instante UTC,
 * agrupado según `groupBy` en la zona `timezone`.
 * - `day`: `YYYY-MM-DD`
 * - `week`: `YYYY-MM-DD` del lunes de esa semana ISO local
 * - `month`: `YYYY-MM`
 * - `year`: `YYYY`
 */
export function bucketLocalPeriod(
  instant: Date,
  groupBy: ReportGroupBy,
  timezone: string = getAppTimezone(),
): string {
  const ymd = formatLocalDate(instant, timezone);
  if (groupBy === 'day') return ymd;
  if (groupBy === 'month') return ymd.slice(0, 7);
  if (groupBy === 'year') return ymd.slice(0, 4);
  // week: lunes ISO de esa fecha local
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay() || 7; // 1 (lunes) .. 7 (domingo)
  return addCalendarDays(ymd, -(dow - 1));
}

/**
 * Construye la cláusula `WHERE` parametrizada sobre la tabla `emergency` (alias `e`),
 * usando siempre `COALESCE(e.occurred_at, e.created_at)` como fecha base del incidente.
 */
export function buildEmergencyWhereClause(
  filters: ResolvedReportFilters,
  options: {
    alias?: string;
    startIndex?: number;
    fromUtc?: Date;
    toExclusiveUtc?: Date;
    includeStatesFilter?: boolean;
  } = {},
): { whereSql: string; params: unknown[]; nextIndex: number } {
  const alias = options.alias ?? 'e';
  const from = options.fromUtc ?? filters.fromUtc;
  const to = options.toExclusiveUtc ?? filters.toExclusiveUtc;
  const includeStates = options.includeStatesFilter ?? true;

  const params: unknown[] = [];
  let idx = options.startIndex ?? 1;
  const conditions: string[] = [`${alias}.is_deleted = false`];

  params.push(from);
  conditions.push(`COALESCE(${alias}.occurred_at, ${alias}.created_at) >= $${idx++}`);

  params.push(to);
  conditions.push(`COALESCE(${alias}.occurred_at, ${alias}.created_at) < $${idx++}`);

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
  if (includeStates && filters.states?.length) {
    params.push(filters.states);
    conditions.push(`${alias}.state = ANY($${idx++})`);
  }

  return {
    whereSql: conditions.join(' AND '),
    params,
    nextIndex: idx,
  };
}

/** Expresión SQL segura para truncar un `timestamptz` en la zona de la institución. */
export function pgLocalPeriodExpr(columnSql: string, groupBy: ReportGroupBy, tzParamRef: string): string {
  const fmt =
    groupBy === 'year'
      ? 'YYYY'
      : groupBy === 'month'
        ? 'YYYY-MM'
        : 'YYYY-MM-DD';
  // `groupBy` ya está validado contra la lista blanca REPORT_GROUP_BY.
  // En PostgreSQL `AT TIME ZONE $n` exige la forma de función `timezone($n, timestamptz)`.
  return `to_char(date_trunc('${groupBy}', timezone(${tzParamRef}, ${columnSql})), '${fmt}')`;
}
