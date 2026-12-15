import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

/**
 * Express 5 deja `req.body` en `undefined` cuando la petición no trae cuerpo (Express 4 ponía `{}`).
 * Los endpoints con todos los datos opcionales (marcar arribo, liberar personal, devolver un
 * vehículo) se pueden llamar sin cuerpo, y sin esto su DTO llegaría `undefined`.
 */
@Injectable()
export class EmptyBodyMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    req.body ??= {};
    next();
  }
}
