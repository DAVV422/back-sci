import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

import { ApiErrorResponse } from '../interfaces/responseMessage.interface';

/** multer (vía `FileInterceptor`) responde en inglés: se traducen sus mensajes conocidos. */
const MULTER_MESSAGES: Record<string, string> = {
  'File too large': 'El archivo es demasiado grande.',
  'Too many files': 'Envía un solo archivo por petición.',
  'Unexpected field': 'El archivo debe ir en el campo "file".',
  'Unexpected file field': 'El archivo debe ir en el campo "file".',
  'Unexpected end of form': 'La subida se cortó antes de terminar. Intenta de nuevo.',
};

/** Nest rodea el mensaje de multer: «Multipart: …» delante y « - <campo>» detrás. */
function translateMulter(message: string): string {
  const original = message.replace(/^Multipart: /, '').replace(/ - .*$/, '');
  return MULTER_MESSAGES[original] ?? message;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { traceId?: string }>();

    const traceId = request.traceId;

    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const exceptionResponse =
      exception instanceof HttpException
        ? exception.getResponse()
        : { message: 'Internal server error', error: 'Internal Server Error' };

    const raw = this.extractMessage(exceptionResponse, statusCode);
    const message = typeof raw === 'string' ? translateMulter(raw) : raw;
    const error = this.extractError(exceptionResponse, statusCode);

    const body: ApiErrorResponse = {
      success: false,
      statusCode,
      message,
      error,
      timestamp: new Date().toISOString(),
      path: request.url,
      traceId,
    };

    // Un 4xx es funcionamiento normal (sin permisos, no encontrado, datos inválidos); solo un 5xx
    // es un fallo del servidor. Registrarlo todo como error dejaba los fallos reales sepultados.
    const resumen = `[${traceId}] ${request.method} ${request.url} - ${statusCode} - ${JSON.stringify(message)}`;
    const quien = (request as Request & { idUser?: string }).idUser;
    const linea = quien ? `${resumen} - userId=${quien}` : resumen;

    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(linea, exception instanceof Error ? exception.stack : undefined);
    } else {
      this.logger.warn(linea);
    }

    response.status(statusCode).json(body);
  }

  private extractMessage(
    exceptionResponse: unknown,
    statusCode: number,
  ): string | string[] {
    if (
      typeof exceptionResponse === 'object' &&
      exceptionResponse !== null &&
      !Array.isArray(exceptionResponse)
    ) {
      const res = exceptionResponse as Record<string, unknown>;
      if (res.message !== undefined) return res.message as string | string[];
    }
    return HttpStatus[statusCode] || 'Internal server error';
  }

  private extractError(exceptionResponse: unknown, statusCode: number): string {
    if (
      typeof exceptionResponse === 'object' &&
      exceptionResponse !== null &&
      !Array.isArray(exceptionResponse)
    ) {
      const res = exceptionResponse as Record<string, unknown>;
      if (typeof res.error === 'string') return res.error;
    }
    return HttpStatus[statusCode] || 'Internal Server Error';
  }
}
