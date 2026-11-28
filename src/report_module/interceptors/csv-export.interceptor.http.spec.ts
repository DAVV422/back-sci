import { Controller, Get, INestApplication, Logger, UseInterceptors } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CsvExportInterceptor } from './csv-export.interceptor';

@UseInterceptors(CsvExportInterceptor)
@Controller('demo')
class DemoReportController {
  @Get()
  get() {
    const envelope: any = { filters: { from: '2026-11-01', to: '2026-11-30' }, dataSince: {}, data: { items: [] } };
    Object.defineProperty(envelope, '__csvTables', {
      enumerable: false,
      value: {
        items: {
          filenamePrefix: 'reporte-demo',
          columns: [{ key: 'name', header: 'Nombre' }],
          rows: [{ name: 'Ñandú' }, { name: '=1+1' }],
        },
      },
    });
    return envelope;
  }
}

/**
 * El CSV por HTTP real: una sola respuesta, sin errores de «headers already sent» en el servidor
 * (el interceptor no debe enviar la respuesta por su cuenta y dejar que Nest la envíe otra vez).
 */
describe('CsvExportInterceptor — respuesta HTTP', () => {
  let app: INestApplication;
  let baseUrl: string;
  const errors: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DemoReportController],
      providers: [CsvExportInterceptor],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    jest.spyOn(Logger.prototype, 'error').mockImplementation((msg: any) => {
      errors.push(String(msg));
    });
    process.on('warning', (w) => errors.push(String(w)));
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => app?.close());

  it('envía un solo CSV con BOM, «;» y fórmulas neutralizadas, y el JSON sigue funcionando', async () => {
    const res = await fetch(`${baseUrl}/demo?format=csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="reporte-demo-2026-11.csv"');
    const body = Buffer.from(await res.arrayBuffer());
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(body.toString('utf8')).toBe('﻿Nombre\r\nÑandú\r\n\'=1+1\r\n');

    const json = await fetch(`${baseUrl}/demo`);
    expect(json.status).toBe(200);
    expect((await json.json()).filters.from).toBe('2026-11-01');

    await new Promise((r) => setTimeout(r, 50));
    expect(errors.filter((e) => /headers|ERR_/i.test(e))).toEqual([]);
  });
});
