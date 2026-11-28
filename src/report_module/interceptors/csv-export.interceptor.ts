import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  Optional,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { AuditLogService } from '../../common/services/audit-log.service';

export interface CsvColumnDef<Row = Record<string, any>> {
  key: keyof Row & string;
  header: string;
}

export interface CsvTableSpec<Row = Record<string, any>> {
  filenamePrefix: string;
  columns: readonly CsvColumnDef<Row>[];
  rows: readonly Row[];
}

/** Prefijos que Excel interpreta como fórmula si van al comienzo de una celda. */
const FORMULA_PREFIX = /^[=+\-@]/;

/**
 * Escapa un valor para CSV con separador `;` y protege contra inyección de fórmulas (T3.1):
 * - Cualquier cadena que empiece con `=`, `+`, `-` o `@` se prefija con `'`.
 * - Si contiene `;`, `"`, `\r` o `\n`, se encierra entre comillas dobles duplicando las internas.
 */
export function formatCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text =
    value instanceof Date
      ? value.toISOString()
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);

  // Un número negativo legítimo (p. ej. "-16.5" o "-4") no es fórmula; cualquier otro texto que
  // empiece por =, +, - o @ se prefija con comilla simple.
  if (FORMULA_PREFIX.test(text) && !/^-\d+(\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }
  if (/[;"\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Construye un CSV con UTF-8 BOM (`\uFEFF`) y separador `;` para Excel en español. */
export function buildCsvContent<Row extends Record<string, any>>(
  columns: readonly CsvColumnDef<Row>[],
  rows: readonly Row[],
): string {
  const headerLine = columns.map((c) => formatCsvCell(c.header)).join(';');
  const bodyLines = rows.map((row) =>
    columns.map((c) => formatCsvCell(row?.[c.key])).join(';'),
  );
  return `\uFEFF${[headerLine, ...bodyLines].join('\r\n')}\r\n`;
}

/**
 * Cuando la petición lleva `?format=csv`, intercepta la respuesta del reporte, extrae la tabla
 * solicitada (`?table=<nombre>` o la tabla principal del endpoint), registra el intento de
 * exportación en auditoría (`export.report_csv`, T3.1 / T6.3) y envía el archivo CSV con BOM.
 */
@Injectable()
export class CsvExportInterceptor implements NestInterceptor {
  constructor(@Optional() private readonly auditLogService?: AuditLogService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { idUser?: string; roleUser?: string }>();
    const res = http.getResponse<Response>();

    const format = String(req.query?.format ?? '').trim().toLowerCase();
    if (format !== 'csv') {
      return next.handle();
    }

    return next.handle().pipe(
      mergeMap(async (payload) => {
        const envelope = payload?.data?.filters ? payload.data : payload;
        const tables: Record<string, CsvTableSpec> | undefined = envelope?.__csvTables;
        if (!tables || Object.keys(tables).length === 0) {
          throw new BadRequestException('Este reporte no tiene tablas exportables a CSV.');
        }

        const requestedTable = String(req.query?.table ?? '').trim();
        const tableKey = requestedTable || Object.keys(tables)[0];
        const spec = tables[tableKey];
        if (!spec) {
          throw new BadRequestException(
            `Tabla "${requestedTable}" no disponible. Tablas válidas: ${Object.keys(tables).join(', ')}.`,
          );
        }

        const periodSuffix =
          envelope?.filters?.from && envelope?.filters?.to
            ? `${envelope.filters.from.slice(0, 7)}`
            : new Date().toISOString().slice(0, 7);
        const filename = `${spec.filenamePrefix}-${periodSuffix}.csv`;
        const csv = buildCsvContent(spec.columns, spec.rows);

        await this.auditLogService?.log({
          userId: req.idUser,
          userRole: req.roleUser,
          eventType: 'CREATE',
          entityName: 'export.report_csv',
          newValues: {
            path: req.path,
            table: tableKey,
            filters: envelope?.filters ?? null,
          },
          ipAddress: req.ip,
        });

        res.status(200);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(csv);
        return undefined;
      }),
    );
  }
}
