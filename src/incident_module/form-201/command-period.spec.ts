import { commandPeriodFor, commandPeriods } from './command-period';

const at = (hhmm: string) => new Date(`2026-12-09T${hhmm}:00Z`);
const CREATED = at('08:00');

describe('periodo de mando de un 201 (T8.7)', () => {
  it('primer CI: empieza con la emergencia aunque la asignación sea posterior, y sigue abierto', () => {
    expect(commandPeriods([{ userId: 'ana', start: at('08:05'), releasedAt: null }], CREATED)).toEqual([
      { userId: 'ana', from: CREATED, to: null },
    ]);
  });

  it('traspaso: el saliente termina al liberarse y el entrante empieza en ese instante', () => {
    const assignments = [
      { userId: 'ana', start: at('08:05'), releasedAt: at('10:30') },
      // La hora declarada del nuevo CI está redondeada al minuto (10:29): no se solapan.
      { userId: 'beto', start: at('10:29'), releasedAt: null },
    ];
    expect(commandPeriodFor({ authorId: 'ana', createdAt: at('08:10') }, assignments, CREATED)).toEqual({
      userId: 'ana', from: CREATED, to: at('10:30'),
    });
    expect(commandPeriodFor({ authorId: 'beto', createdAt: at('10:35') }, assignments, CREATED)).toEqual({
      userId: 'beto', from: at('10:30'), to: null,
    });
  });

  it('un CI que vuelve a tener el mando: vale su periodo más reciente antes del 201', () => {
    const assignments = [
      { userId: 'ana', start: at('08:05'), releasedAt: at('09:00') },
      { userId: 'beto', start: at('09:00'), releasedAt: at('11:00') },
      { userId: 'ana', start: at('11:00'), releasedAt: null },
    ];
    expect(commandPeriodFor({ authorId: 'ana', createdAt: at('11:10') }, assignments, CREATED)).toEqual({
      userId: 'ana', from: at('11:00'), to: null,
    });
  });

  it('emergencia cerrada: el último periodo queda sin fin (tras cerrar no se suben fotos)', () => {
    const assignments = [{ userId: 'ana', start: at('08:05'), releasedAt: null }];
    expect(commandPeriodFor({ authorId: 'ana', createdAt: at('08:10') }, assignments, CREATED).to).toBeNull();
  });

  it('201 redactado por un manager: el periodo en curso al crearlo', () => {
    const assignments = [
      { userId: 'ana', start: at('08:05'), releasedAt: at('10:30') },
      { userId: 'beto', start: at('10:30'), releasedAt: null },
    ];
    expect(commandPeriodFor({ authorId: 'manager', createdAt: at('09:00') }, assignments, CREATED).userId).toBe('ana');
  });

  it('sin asignaciones de CI, toda la emergencia', () => {
    expect(commandPeriodFor({ authorId: 'x', createdAt: at('09:00') }, [], CREATED)).toEqual({ userId: null, from: CREATED, to: null });
  });
});
