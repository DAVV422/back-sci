import {
  ReportRegistration, ageRange, buildCommanders, buildPatients, buildPersonnel, buildReportTimes, buildVictims, genderLabel,
} from './emergency-report.builder';
import { PersonnelSpan } from '../../report_module/services/personnel-report.service';

const at = (hhmm: string) => new Date(`2026-12-09T${hhmm}:00Z`);
const change = (from: string | null, to: string, hhmm: string, reason: string | null = null) => ({
  fromState: from, toState: to, occurredAt: at(hhmm), userName: 'Carlos', reason, isApproximate: false,
});

describe('informe de la emergencia: tiempos (T8.8)', () => {
  const base = { occurredAt: at('08:00'), createdAt: at('08:02'), firstArrivalAt: at('08:20') };

  it('finalizada: activación, arribo, cierre, duración y tiempo de respuesta', () => {
    const times = buildReportTimes({ ...base, state: 'f' }, [change(null, 'p', '08:02'), change('p', 'a', '08:10'), change('a', 'f', '12:00')]);
    expect(times).toEqual(expect.objectContaining({
      startedAt: at('08:00'), activatedAt: at('08:10'), firstArrivalAt: at('08:20'), closedAt: at('12:00'), closedState: 'f',
      totalMinutes: 240, responseMinutes: 20, cancellationReason: null,
    }));
  });

  it('reabierta y vuelta a finalizar: vale el último cierre', () => {
    const times = buildReportTimes({ ...base, state: 'f' }, [
      change('p', 'a', '08:10'), change('a', 'f', '10:00'), change('f', 'a', '10:30'), change('a', 'f', '11:00'),
    ]);
    expect(times.closedAt).toEqual(at('11:00'));
  });

  it('cancelada: lleva el motivo; sin cambios registrados (datos viejos), activación nula', () => {
    const times = buildReportTimes({ ...base, firstArrivalAt: null, state: 'c' }, [change('p', 'c', '08:30', 'Falsa alarma')]);
    expect(times).toEqual(expect.objectContaining({ closedState: 'c', cancellationReason: 'Falsa alarma', activatedAt: null, responseMinutes: null }));
  });

  it('abierta: la duración corre hasta ahora y no hay cierre', () => {
    const times = buildReportTimes({ ...base, state: 'a' }, [], at('09:00'));
    expect(times).toEqual(expect.objectContaining({ closedAt: null, closedState: null, totalMinutes: 60 }));
  });
});

describe('informe de la emergencia: mando y personal', () => {
  const span = (user: string, charges: Array<[string, string | null, string]>, from: string, to: string, inProgress = false): PersonnelSpan => ({
    attendId: `a-${user}`, emergencyId: 'e', emergencyCode: 'EMG-1', emergencyName: 'x', userId: user, userName: user, userGrade: null,
    startAt: at(from), endAt: at(to), inProgress, continuousHours: (at(to).getTime() - at(from).getTime()) / 3_600_000, clippedHours: 0,
    charges: charges.map(([name, systemName, hhmm]) => ({ chargeId: name, chargeName: name, systemName, at: at(hhmm) })),
  });

  it('cada periodo de CI en orden, también si alguien deja de ser CI y sigue con otro cargo', () => {
    const spans = [
      span('Ana', [['CI', 'incident_commander', '08:00'], ['Operaciones', 'operations_chief', '10:00']], '08:00', '12:00'),
      span('Beto', [['CI', 'incident_commander', '10:00']], '10:00', '12:00', true),
    ];
    expect(buildCommanders(spans)).toEqual([
      { name: 'Ana', from: at('08:00'), to: at('10:00'), inProgress: false, minutes: 120 },
      { name: 'Beto', from: at('10:00'), to: at('12:00'), inProgress: true, minutes: 120 },
    ]);
    const personnel = buildPersonnel(spans);
    expect(personnel.totalPeople).toBe(2);
    expect(personnel.totalHours).toBe(6);
    expect(personnel.rows[0].charges).toEqual(['CI', 'Operaciones']);
  });

  it('sin asignaciones: sin mando ni personal', () => {
    expect(buildCommanders([])).toEqual([]);
    expect(buildPersonnel([])).toEqual({ rows: [], totalPeople: 0, totalHours: 0 });
  });
});

describe('informe de la emergencia: víctimas', () => {
  const reg = (victimId: string, classification: ReportRegistration['classification'], hhmm: string, over: Partial<ReportRegistration> = {}): ReportRegistration => ({
    victimId, identifier: victimId, age: 30, gender: 'M', classification, occurredAt: at(hhmm), createdAt: at(hhmm),
    destination: null, transportMeans: null, transferredBy: null, ...over,
  });

  it('triage vigente por la hora de evaluación (una evaluación que llega tarde no pisa a otra posterior)', () => {
    const patients = buildPatients([
      reg('v1', 'amarillo', '09:00'),
      reg('v1', 'rojo', '09:30', { destination: 'Hospital Japonés', transportMeans: 'ambulancia', transferredBy: 'SAMU 12' }),
      // Sincronizada después, pero hecha antes: no es la vigente.
      reg('v1', 'verde', '09:10', { createdAt: at('11:00') }),
      reg('v2', 'negro', '10:00', { age: null, gender: 'f' }),
    ]);
    expect(patients.map(p => [p.identifier, p.initialTriage, p.currentTriage])).toEqual([['v1', 'amarillo', 'rojo'], ['v2', 'negro', 'negro']]);
    expect(patients[0]).toEqual(expect.objectContaining({ destination: 'Hospital Japonés', transportMeans: 'ambulancia', transferredBy: 'SAMU 12' }));

    const victims = buildVictims(patients);
    expect(victims.total).toBe(2);
    expect(victims.byTriage).toEqual({ rojo: 1, amarillo: 0, verde: 0, negro: 1 });
    expect(victims.deceased).toBe(1);
    expect(victims.byGender).toEqual([{ label: 'Femenino', count: 1 }, { label: 'Masculino', count: 1 }]);
    expect(victims.byAge.find(a => a.label === 'No determinada')!.count).toBe(1);
    expect(victims.transfersByMeans).toEqual([{ label: 'Ambulancia', count: 1 }]);
  });

  it('sin víctimas: totales en cero, con todas las franjas de edad', () => {
    const victims = buildVictims([]);
    expect(victims.total).toBe(0);
    expect(victims.byAge).toHaveLength(7);
    expect(victims.transfersByDestination).toEqual([]);
  });

  it('franjas y sexo como el reporte de víctimas', () => {
    expect([ageRange(4), ageRange(5), ageRange(60), ageRange(null)]).toEqual(['0-4', '5-14', '60+', 'No determinada']);
    expect([genderLabel('mujer'), genderLabel(''), genderLabel('Intersex')]).toEqual(['Femenino', 'No determinado', 'Intersex']);
  });
});
