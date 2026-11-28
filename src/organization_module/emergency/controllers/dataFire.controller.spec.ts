import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { RolesGuard } from '../../../auth/guards';
import { ROLES } from '../../../common/constants';
import { DataFireController } from './dataFire.controller';

describe('DataFireController — RolesGuard (T2.3)', () => {
  const guard = new RolesGuard(new Reflector());
  const methods: (keyof DataFireController)[] = [
    'createDataFire',
    'findAll',
    'findOne',
    'update',
    'findByEmergencyId',
    'delete',
  ];

  const contextFor = (method: keyof DataFireController, roleUser: ROLES): ExecutionContext =>
    ({
      getHandler: () => DataFireController.prototype[method],
      getClass: () => DataFireController,
      switchToHttp: () => ({ getRequest: () => ({ roleUser }) }),
    }) as unknown as ExecutionContext;

  it.each([ROLES.BASIC, ROLES.ADVANCED, ROLES.MANAGER])(
    'rechaza al rol %s con 403 en las seis rutas',
    (role) => {
      for (const method of methods) {
        expect(() => guard.canActivate(contextFor(method, role))).toThrow(ForbiddenException);
      }
    },
  );

  it.each([ROLES.ADMIN, ROLES.SUADMIN])('permite al rol %s en las seis rutas', (role) => {
    for (const method of methods) {
      expect(guard.canActivate(contextFor(method, role))).toBe(true);
    }
  });
});
