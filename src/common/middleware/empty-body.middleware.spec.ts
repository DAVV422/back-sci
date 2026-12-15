import { Request, Response } from 'express';
import { EmptyBodyMiddleware } from './empty-body.middleware';

describe('EmptyBodyMiddleware', () => {
  const run = (body: unknown) => {
    const req = { body } as Request;
    const next = jest.fn();
    new EmptyBodyMiddleware().use(req, {} as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    return req.body;
  };

  it('pone {} cuando la petición no trae cuerpo', () => {
    expect(run(undefined)).toEqual({});
  });

  it('no toca un cuerpo recibido', () => {
    const body = { arrivedAt: null };
    expect(run(body)).toBe(body);
  });
});
