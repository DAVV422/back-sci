import { DataSinceService } from './data-since.service';

describe('DataSinceService — desde cuándo hay datos reales', () => {
  const build = (row: Record<string, unknown>) => {
    const query = jest.fn().mockResolvedValue([row]);
    return { service: new DataSinceService({ query } as any), query };
  };

  it('usa cuándo se grabó cada dato, no la versión de la migración ni horas cargadas a mano', async () => {
    const { service, query } = build({});
    await service.getDataSince('America/La_Paz');
    const sql: string = query.mock.calls[0][0];

    expect(sql).not.toContain('migrations');
    // Historial de estados: la fila del alta lleva la hora de inicio declarada, que puede ser pasada.
    expect(sql).toContain('SELECT MIN(created_at) FROM emergency_state_change');
    // Arribo y liberación se pueden fechar hacia atrás: se usa la primera entrada de bitácora.
    expect(sql).not.toContain('first_arrival_at');
    expect(sql).not.toContain('released_at');
    expect(sql).toContain("'Arribo a la escena:%'");
    expect(sql).toContain("'Liberado:%'");
  });

  it('sin registros devuelve null; con registros, la fecha en la zona de la institución', async () => {
    const { service } = build({
      // 01/12 02:30 UTC = 30/11 22:30 en Bolivia.
      state_changes: new Date('2026-12-01T02:30:00Z'),
      first_arrival: null,
      attend_release: '2026-11-27T15:00:00Z',
      resource_return: null,
      user_availability: null,
    });

    await expect(service.getDataSince('America/La_Paz')).resolves.toEqual({
      stateChanges: '2026-11-30',
      firstArrival: null,
      attendRelease: '2026-11-27',
      resourceReturn: null,
      userAvailability: null,
    });
  });

  it('el corte de T1.7 es la primera liberación o anulación de la bitácora, o null si no hubo ninguna', async () => {
    const withCutoff = build({ cutoff: new Date('2026-11-27T15:00:00Z') });
    await expect(withCutoff.service.getAttendReleaseCutoff()).resolves.toEqual(new Date('2026-11-27T15:00:00Z'));
    expect(withCutoff.query.mock.calls[0][0]).toContain("'Asignación anulada:%'");

    const none = build({ cutoff: null });
    await expect(none.service.getAttendReleaseCutoff()).resolves.toBeNull();
  });
});
