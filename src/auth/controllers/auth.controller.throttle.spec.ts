import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { AuthController } from './auth.controller';
import { AuthService } from '../services/auth.service';
import { UserService } from '../../user/services/user.service';
import { globalThrottleLimit } from '../../common/constants';

/**
 * Límite de intentos de inicio de sesión (SPEC-F1-005): 5 por IP y minuto, el sexto responde 429.
 * Antes lo probaba la suite supertest borrada en T2.5; en el E2E no se puede, porque ahí el límite
 * se sube a propósito (varios perfiles inician sesión desde la misma IP). Se levanta el controlador
 * real con la misma configuración del throttler que `AppModule`, sin base de datos.
 */
describe('AuthController — límite de intentos de login', () => {
  let app: INestApplication;
  let baseUrl: string;
  const originalAuthLimit = process.env.THROTTLE_AUTH_LIMIT;
  const authService = { login: jest.fn().mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }) };

  beforeAll(async () => {
    delete process.env.THROTTLE_AUTH_LIMIT;
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: 'short', ttl: 60000, limit: globalThrottleLimit }])],
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: UserService, useValue: {} },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    if (originalAuthLimit === undefined) delete process.env.THROTTLE_AUTH_LIMIT;
    else process.env.THROTTLE_AUTH_LIMIT = originalAuthLimit;
  });

  const login = () =>
    fetch(`${baseUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'marta@sci.test', password: 'Clave12345' }),
    });

  it('deja pasar 5 intentos por minuto y rechaza el sexto con 429 sin llegar al servicio', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await login()).status);

    expect(statuses.slice(0, 5).every((s) => s < 400)).toBe(true);
    expect(statuses[5]).toBe(429);
    expect(authService.login).toHaveBeenCalledTimes(5);
  });
});
