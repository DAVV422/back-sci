import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomUUID, createHash } from 'node:crypto';

import { AuthTokenEntity, AuthTokenType } from '../entities/auth-token.entity';
import { UserEntity } from '../../user/entities/user.entity';

/**
 * Qué se le dice a la persona cuando su enlace no sirve, según para qué era. Antes los dos tipos
 * decían «token de activación», también al recuperar la contraseña. La invitación la reenvía el
 * administrador (ya no hay reenvío público); la recuperación se vuelve a pedir desde el login.
 */
export const INVALID_TOKEN_MESSAGES: Record<AuthTokenType, { invalid: string; expired: string }> = {
  [AuthTokenType.ACTIVATION]: {
    invalid: 'El enlace de activación es inválido o ya ha sido utilizado.',
    expired: 'El enlace de activación venció. Pide al administrador que te reenvíe la invitación.',
  },
  [AuthTokenType.PASSWORD_RECOVERY]: {
    invalid:
      'El enlace de recuperación es inválido o ya ha sido utilizado. Pide uno nuevo desde «¿Olvidaste tu contraseña?».',
    expired: 'El enlace de recuperación venció. Pide uno nuevo desde «¿Olvidaste tu contraseña?».',
  },
};

@Injectable()
export class AuthTokenService {
  private readonly logger = new Logger('AuthTokenService');

  constructor(
    @InjectRepository(AuthTokenEntity)
    private readonly authTokenRepository: Repository<AuthTokenEntity>,
  ) {}

  async createToken(
    user: UserEntity,
    type: AuthTokenType,
    expiryHours: number,
  ): Promise<string> {
    this.logger.log(`[createToken] Generando token de tipo ${type} para el usuario id=${user.id}`);
    
    // Revocar tokens anteriores no usados de este tipo para el usuario
    await this.revokeUnusedTokens(user.id, type);

    const rawToken = randomUUID();
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + expiryHours);

    const authToken = this.authTokenRepository.create({
      user,
      tokenHash,
      type,
      expiresAt,
      isUsed: false,
    });

    await this.authTokenRepository.save(authToken);
    this.logger.log(`[createToken] Token ${type} guardado exitosamente. Expiración=${expiresAt.toISOString()}`);
    return rawToken;
  }

  async validateToken(
    rawToken: string,
    type: AuthTokenType,
  ): Promise<AuthTokenEntity> {
    this.logger.log(`[validateToken] Validando token de tipo ${type}`);
    const tokenHash = this.hashToken(rawToken);

    const authToken = await this.authTokenRepository.findOne({
      where: { tokenHash, type, isUsed: false },
      relations: ['user'],
    });

    if (!authToken) {
      this.logger.warn(`[validateToken] Token no encontrado o ya utilizado. type=${type}`);
      throw new BadRequestException(INVALID_TOKEN_MESSAGES[type].invalid);
    }

    if (authToken.expiresAt < new Date()) {
      this.logger.warn(`[validateToken] Token expirado. expiresAt=${authToken.expiresAt.toISOString()}`);
      throw new BadRequestException(INVALID_TOKEN_MESSAGES[type].expired);
    }

    this.logger.log(`[validateToken] Token válido para el usuario id=${authToken.user.id}`);
    return authToken;
  }

  async markAsUsed(authToken: AuthTokenEntity): Promise<void> {
    this.logger.log(`[markAsUsed] Marcando token id=${authToken.id} como utilizado.`);
    authToken.isUsed = true;
    await this.authTokenRepository.save(authToken);
  }

  /**
   * Invalida los tokens vigentes de un tipo. Se usa al corregir el correo de una cuenta sin
   * activar: el enlace ya enviado apuntaba a la dirección equivocada y debe morir antes de que la
   * cuenta pase a tener otro dueño.
   */
  async revokeUnusedTokens(userId: string, type: AuthTokenType): Promise<number> {
    const resultado = await this.authTokenRepository.update(
      { user: { id: userId }, type, isUsed: false },
      { isUsed: true },
    );
    const revocados = resultado.affected ?? 0;
    if (revocados > 0) {
      this.logger.log(`[revokeUnusedTokens] ${revocados} token(s) ${type} invalidados. userId=${userId}`);
    }
    return revocados;
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
