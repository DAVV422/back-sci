/**
 * Piezas puras del informe completo de la emergencia (T8.8), separadas de las consultas para
 * probarlas solas: tiempos, mando, víctimas y pacientes.
 */
import { PersonnelSpan } from '../../report_module/services/personnel-report.service';
import { SCI_CHARGE } from './services/emergency-access.service';

// ---------------------------------------------------------------- tiempos

export interface ReportStateChange {
  readonly fromState: string | null;
  readonly toState: string;
  readonly occurredAt: Date;
  readonly userName: string | null;
  readonly reason: string | null;
  readonly isApproximate: boolean;
}

export interface ReportTimes {
  /** Inicio declarado del incidente (`occurred_at`), o el alta. */
  readonly startedAt: Date;
  /** Primera activación; `null` si no se registró (p. ej. datos anteriores a la fase 1). */
  readonly activatedAt: Date | null;
  readonly firstArrivalAt: Date | null;
  /** Último cierre vigente (finalizada o cancelada) si la emergencia está cerrada. */
  readonly closedAt: Date | null;
  readonly closedState: 'f' | 'c' | null;
  readonly cancellationReason: string | null;
  /** Inicio → cierre (o ahora, si sigue abierta). */
  readonly totalMinutes: number;
  /** Inicio → primer arribo. */
  readonly responseMinutes: number | null;
}

const minutesBetween = (from: Date, to: Date) => Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));

export function buildReportTimes(
  emergency: { state: string; occurredAt?: Date | null; createdAt: Date; firstArrivalAt?: Date | null },
  changes: readonly ReportStateChange[],
  now = new Date(),
): ReportTimes {
  const startedAt = emergency.occurredAt ?? emergency.createdAt;
  const sorted = [...changes].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const activation = sorted.find((c) => c.toState === 'a');
  const isClosed = emergency.state === 'f' || emergency.state === 'c';
  // Tras una reapertura vale el último cierre.
  const closing = isClosed ? [...sorted].reverse().find((c) => c.toState === emergency.state) : undefined;
  const closedAt = closing?.occurredAt ?? null;
  return {
    startedAt,
    activatedAt: activation?.occurredAt ?? null,
    firstArrivalAt: emergency.firstArrivalAt ?? null,
    closedAt,
    closedState: isClosed ? (emergency.state as 'f' | 'c') : null,
    cancellationReason: emergency.state === 'c' ? (closing?.reason ?? null) : null,
    totalMinutes: minutesBetween(startedAt, closedAt ?? now),
    responseMinutes: emergency.firstArrivalAt ? minutesBetween(startedAt, emergency.firstArrivalAt) : null,
  };
}

// ---------------------------------------------------------------- mando y personal

export interface ReportCommander {
  readonly name: string;
  readonly from: Date;
  readonly to: Date;
  readonly inProgress: boolean;
  readonly minutes: number;
}

/**
 * Cada periodo de Comandante del Incidente, en orden, a partir de los tramos de participación
 * (mismo cálculo que el reporte de personal): un tramo con cargo de CI desde que lo tomó hasta que
 * cambió de cargo o se liberó.
 */
export function buildCommanders(spans: readonly PersonnelSpan[]): ReportCommander[] {
  const commanders: ReportCommander[] = [];
  for (const span of spans) {
    span.charges.forEach((charge, index) => {
      if (charge.systemName !== SCI_CHARGE.INCIDENT_COMMANDER) return;
      const next = span.charges[index + 1];
      const to = next ? next.at : span.endAt;
      const last = !next;
      commanders.push({
        name: span.userName,
        from: charge.at,
        to,
        inProgress: last && span.inProgress,
        minutes: minutesBetween(charge.at, to),
      });
    });
  }
  return commanders.sort((a, b) => a.from.getTime() - b.from.getTime());
}

export interface ReportPersonnelRow {
  readonly name: string;
  readonly grade: string | null;
  /** Cargos ocupados en el tramo, en orden («Jefe de Operaciones → Oficial de Seguridad»). */
  readonly charges: readonly string[];
  readonly from: Date;
  readonly to: Date;
  readonly inProgress: boolean;
  readonly hours: number;
}

export function buildPersonnel(spans: readonly PersonnelSpan[]): { rows: ReportPersonnelRow[]; totalPeople: number; totalHours: number } {
  const rows = [...spans]
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime())
    .map((s) => ({
      name: s.userName,
      grade: s.userGrade,
      charges: s.charges.map((c) => c.chargeName),
      from: s.startAt,
      to: s.endAt,
      inProgress: s.inProgress,
      hours: s.continuousHours,
    }));
  return {
    rows,
    totalPeople: new Set(spans.map((s) => s.userId)).size,
    totalHours: Math.round(spans.reduce((sum, s) => sum + s.continuousHours, 0) * 100) / 100,
  };
}

// ---------------------------------------------------------------- víctimas

export type Triage = 'rojo' | 'amarillo' | 'verde' | 'negro';

/** Una evaluación de triage (fila de `registration`). */
export interface ReportRegistration {
  readonly victimId: string;
  readonly identifier: string | null;
  readonly age: number | null;
  readonly gender: string | null;
  readonly classification: Triage;
  readonly occurredAt: Date | null;
  readonly createdAt: Date;
  readonly destination: string | null;
  readonly transportMeans: string | null;
  readonly transferredBy: string | null;
}

export interface ReportPatient {
  readonly identifier: string | null;
  readonly age: number | null;
  readonly gender: string;
  readonly initialTriage: Triage;
  readonly currentTriage: Triage;
  readonly destination: string | null;
  readonly transportMeans: string | null;
  readonly transferredBy: string | null;
  /** Hora de la evaluación vigente. */
  readonly at: Date;
}

export interface ReportVictims {
  readonly total: number;
  readonly byTriage: Record<Triage, number>;
  readonly byGender: { label: string; count: number }[];
  readonly byAge: { label: string; count: number }[];
  readonly transfersByDestination: { label: string; count: number }[];
  readonly transfersByMeans: { label: string; count: number }[];
  readonly deceased: number;
}

export const AGE_RANGES = ['0-4', '5-14', '15-29', '30-44', '45-59', '60+', 'No determinada'] as const;
export const MEANS_LABELS: Record<string, string> = { ambulancia: 'Ambulancia', aereo: 'Aéreo', embarcacion: 'Embarcación', otro: 'Otro' };

/** Mismas franjas que el reporte de víctimas. */
export function ageRange(age: number | null): string {
  if (age === null || age === undefined) return 'No determinada';
  if (age <= 4) return '0-4';
  if (age <= 14) return '5-14';
  if (age <= 29) return '15-29';
  if (age <= 44) return '30-44';
  if (age <= 59) return '45-59';
  return '60+';
}

/** Misma normalización que el reporte de víctimas. */
export function genderLabel(gender: string | null): string {
  const g = (gender ?? '').trim().toLowerCase();
  if (!g || ['no determinado', 'no determinada', 'nd', 'otro'].includes(g)) return 'No determinado';
  if (['m', 'masculino', 'hombre'].includes(g)) return 'Masculino';
  if (['f', 'femenino', 'mujer'].includes(g)) return 'Femenino';
  return (gender ?? '').trim();
}

const evaluatedAt = (r: ReportRegistration) => (r.occurredAt ?? r.createdAt).getTime();
/** Criterio único de triage vigente (`current-triage.ts`): la última por hora de evaluación; a igual hora, la última registrada. */
const latestFirst = (a: ReportRegistration, b: ReportRegistration) =>
  evaluatedAt(b) - evaluatedAt(a) || b.createdAt.getTime() - a.createdAt.getTime();

export function buildPatients(registrations: readonly ReportRegistration[]): ReportPatient[] {
  const byVictim = new Map<string, ReportRegistration[]>();
  for (const r of registrations) byVictim.set(r.victimId, [...(byVictim.get(r.victimId) ?? []), r]);
  const patients: ReportPatient[] = [];
  for (const list of byVictim.values()) {
    const sorted = [...list].sort(latestFirst);
    const current = sorted[0];
    const initial = sorted[sorted.length - 1];
    // El traslado vigente: la última evaluación que registró destino o medio.
    const transfer = sorted.find((r) => r.destination || r.transportMeans);
    patients.push({
      identifier: current.identifier,
      age: current.age,
      gender: genderLabel(current.gender),
      initialTriage: initial.classification,
      currentTriage: current.classification,
      destination: transfer?.destination ?? null,
      transportMeans: transfer?.transportMeans ?? null,
      transferredBy: transfer?.transferredBy ?? null,
      at: current.occurredAt ?? current.createdAt,
    });
  }
  return patients.sort((a, b) => a.at.getTime() - b.at.getTime());
}

const countBy = (values: readonly string[], order?: readonly string[]) => {
  const counts = new Map<string, number>((order ?? []).map((k) => [k, 0]));
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const entries = [...counts.entries()].map(([label, count]) => ({ label, count }));
  return order ? entries : entries.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};

export function buildVictims(patients: readonly ReportPatient[]): ReportVictims {
  const byTriage: Record<Triage, number> = { rojo: 0, amarillo: 0, verde: 0, negro: 0 };
  for (const p of patients) byTriage[p.currentTriage]++;
  return {
    total: patients.length,
    byTriage,
    byGender: countBy(patients.map((p) => p.gender)),
    byAge: countBy(patients.map((p) => ageRange(p.age)), AGE_RANGES),
    transfersByDestination: countBy(patients.filter((p) => p.destination).map((p) => p.destination!)),
    transfersByMeans: countBy(patients.filter((p) => p.transportMeans).map((p) => MEANS_LABELS[p.transportMeans!] ?? p.transportMeans!)),
    deceased: byTriage.negro,
  };
}
