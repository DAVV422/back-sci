import {
  DEFAULT_APP_TIMEZONE,
  getAppTimezone,
  isValidTimezone,
  utcDateHour,
  utcDateHourToInstant,
  utcOffsetOf,
} from './timezone';

describe('config/timezone', () => {
  const original = process.env.APP_TIMEZONE;
  afterEach(() => {
    if (original === undefined) delete process.env.APP_TIMEZONE;
    else process.env.APP_TIMEZONE = original;
  });

  it('fija el proceso en UTC: todo lo que genera el servidor queda en UTC', () => {
    expect(process.env.TZ).toBe('UTC');
    expect(new Date(Date.UTC(2026, 9, 3, 23, 30)).getHours()).toBe(23);
  });

  it('por defecto usa la zona de Bolivia', () => {
    delete process.env.APP_TIMEZONE;
    expect(getAppTimezone()).toBe(DEFAULT_APP_TIMEZONE);
    expect(DEFAULT_APP_TIMEZONE).toBe('America/La_Paz');
  });

  it('respeta APP_TIMEZONE válida y descarta una inválida', () => {
    process.env.APP_TIMEZONE = 'America/Lima';
    expect(getAppTimezone()).toBe('America/Lima');
    process.env.APP_TIMEZONE = 'Marte/Olympus';
    expect(getAppTimezone()).toBe(DEFAULT_APP_TIMEZONE);
    expect(isValidTimezone(undefined)).toBe(false);
  });

  it('calcula el desfase: Bolivia es UTC-4 todo el año', () => {
    expect(utcOffsetOf('America/La_Paz', new Date('2026-01-15T12:00:00Z'))).toBe('-04:00');
    expect(utcOffsetOf('America/La_Paz', new Date('2026-07-15T12:00:00Z'))).toBe('-04:00');
    expect(utcOffsetOf('UTC')).toBe('+00:00');
  });

  it('lee el par date + hour en UTC, como lo guarda la API (occurred_at)', () => {
    expect(utcDateHourToInstant('2026-11-28', '14:30')?.toISOString()).toBe('2026-11-28T14:30:00.000Z');
    expect(utcDateHourToInstant('2026-11-28', '14:30:00')?.toISOString()).toBe('2026-11-28T14:30:00.000Z');
    expect(utcDateHourToInstant(undefined, '14:30')).toBeNull();
    expect(utcDateHourToInstant('2026-11-28', 'mediodía')).toBeNull();
  });

  it('da el par date + hour en UTC de un instante', () => {
    expect(utcDateHour(new Date('2026-11-29T02:15:40Z'))).toEqual({ date: '2026-11-29', hour: '02:15' });
  });
});
