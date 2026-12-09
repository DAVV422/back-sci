import { Repository, SelectQueryBuilder } from 'typeorm';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcrypt';

import {
  CreateUserDto,
  UpdateUserDto,
  UpdateUserStatusDto,
  UpdateProfileDto,
  AdminUserDto,
  BulkUpdateGradeDto,
  UserQueryDto,
} from '../dto/';
import { UserEntity } from '../entities/user.entity';
import { RefreshTokenEntity } from '../../auth/entities/refresh-token.entity';
import { handlerError } from '../../common/utils/handlerError.utils';
import { setDbActor } from '../../common/utils/db-actor.util';
import { QueryDto } from '../../common/dto/query.dto';
import {
  ApiResponse,
  PaginatedResult,
} from '../../common/interfaces/responseMessage.interface';
import {
  USER_ALLOWED_ATTRS,
  validateAllowedAttrs,
} from '../../common/decorators/allowed-query-attrs.decorator';
import { FRONTEND_ROUTES, ROLES } from '../../common/constants';
import { EmailService } from '../../common/services/email.service';
import { AuthTokenService } from '../../auth/services/auth-token.service';
import { AuthTokenType } from '../../auth/entities/auth-token.entity';
import { IStorageService, StoredObject } from '../../common/interfaces/storage.interface';
import { profileImageUrl, profileKey } from '../../common/services/storage/storage-keys';
import { ImageProcessingService, imageInputFrom, processedFileName } from '../../common/services/images/image-processing.service';

/** Entrada del directorio de personal (`GET /user/directory`). */
export interface UserDirectoryEntry {
  id: string;
  name: string;
  lastName: string;
  grade?: string;
  isOperational: boolean;
}

@Injectable()
export class UserService {
  private readonly logger = new Logger('UserService');

  constructor(
    @InjectRepository(UserEntity)
    private readonly userRepository: Repository<UserEntity>,
    @InjectRepository(RefreshTokenEntity)
    private readonly refreshTokenRepository: Repository<RefreshTokenEntity>,
    private readonly emailService: EmailService,
    @Inject(forwardRef(() => AuthTokenService))
    private readonly authTokenService: AuthTokenService,
    private readonly configService: ConfigService,
    @Inject('STORAGE_SERVICE')
    private readonly storageService: IStorageService,
    private readonly imageProcessing: ImageProcessingService,
  ) { }

  private applyUserFilters(
    query: SelectQueryBuilder<UserEntity>,
    queryDto: UserQueryDto,
  ): void {
    const {
      attr,
      value,
      search,
      name,
      lastName,
      email,
      role,
      grade,
      isActive,
      isOperational,
    } = queryDto;

    // 1. Retrocompatibilidad: attr y value dinámico
    if (attr) {
      validateAllowedAttrs(attr, USER_ALLOWED_ATTRS);
      if (value !== undefined && value !== null && value !== '') {
        query.andWhere(`user.${attr} ILIKE :value`, {
          value: `%${value}%`,
        });
      }
    }

    // 2. Búsqueda global por texto (search)
    if (search && search.trim() !== '') {
      query.andWhere(
        '(user.name ILIKE :search OR user.lastName ILIKE :search OR user.email ILIKE :search)',
        { search: `%${search.trim()}%` },
      );
    }

    // 3. Filtros específicos combinables
    if (name && name.trim() !== '') {
      query.andWhere('user.name ILIKE :filterName', {
        filterName: `%${name.trim()}%`,
      });
    }

    if (lastName && lastName.trim() !== '') {
      query.andWhere('user.lastName ILIKE :filterLastName', {
        filterLastName: `%${lastName.trim()}%`,
      });
    }

    if (email && email.trim() !== '') {
      query.andWhere('user.email ILIKE :filterEmail', {
        filterEmail: `%${email.trim()}%`,
      });
    }

    if (role) {
      query.andWhere('user.role = :filterRole', {
        filterRole: (role as string).toLowerCase(),
      });
    }

    if (grade && grade.trim() !== '') {
      query.andWhere('user.grade ILIKE :filterGrade', {
        filterGrade: `%${grade.trim()}%`,
      });
    }

    if (isActive !== undefined) {
      query.andWhere('user.isActive = :filterIsActive', {
        filterIsActive: isActive,
      });
    }

    if (isOperational !== undefined) {
      query.andWhere('user.isOperational = :filterIsOperational', {
        filterIsOperational: isOperational,
      });
    }
  }

  public async findAll(
    queryDto: UserQueryDto,
    currentUserRole?: string,
  ): Promise<PaginatedResult<UserEntity>> {
    this.logger.log(`[findAll] Consultando lista de usuarios con filtros.`);
    try {
      const { limit, offset, order } = queryDto;
      const query = this.userRepository.createQueryBuilder('user');
      if (limit) query.take(limit);
      if (offset) query.skip(offset);
      if (order)
        query.orderBy('user.createdAt', order.toLocaleUpperCase() as any);

      this.applyUserFilters(query, queryDto);

      query.andWhere('user.is_deleted = false');
      if (currentUserRole?.toLowerCase() !== ROLES.SUADMIN) {
        query.andWhere('user.role != :suadminRole', { suadminRole: ROLES.SUADMIN });
      }
      const [items, total] = await query.getManyAndCount();
      this.logger.log(`[findAll] Usuarios encontrados: total=${total}, devueltos=${items.length}`);
      return { items, total };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /**
   * Directorio mínimo para asignar personal o traspasar el mando: lo usa el CI aunque su rol
   * global sea `basic` (el listado completo `GET /user` es manager+). Solo cuentas activas y
   * solo datos de identificación: sin correo, teléfono ni rol.
   */
  public async searchDirectory(term: string, limit = 8): Promise<UserDirectoryEntry[]> {
    const search = term?.trim() ?? '';
    try {
      const query = this.userRepository
        .createQueryBuilder('user')
        .select(['user.id', 'user.name', 'user.lastName', 'user.grade', 'user.isOperational'])
        .where('user.is_deleted = false')
        .andWhere('user.is_active = true')
        .andWhere('user.role != :suadminRole', { suadminRole: ROLES.SUADMIN });
      // Sin texto lista a todo el personal activo, para elegir sin escribir (asignar personal).
      if (search) {
        query.andWhere(
          "(user.name ILIKE :term OR user.last_name ILIKE :term OR CONCAT(user.name, ' ', user.last_name) ILIKE :term OR user.grade ILIKE :term)",
          // Comodines de LIKE escapados: "%" o "_" se buscan literalmente.
          { term: `%${search.replace(/[%_\\]/g, '\\$&')}%` },
        );
      }
      const users = await query
        .orderBy('user.is_operational', 'DESC')
        .addOrderBy('user.name', 'ASC')
        .addOrderBy('user.last_name', 'ASC')
        .take(Math.min(Math.max(limit, 1), 200))
        .getMany();
      return users.map(({ id, name, lastName, grade, isOperational }) => ({ id, name, lastName, grade, isOperational }));
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async findAllAdmin(
    queryDto: UserQueryDto,
    currentUserRole?: string,
  ): Promise<PaginatedResult<AdminUserDto>> {
    this.logger.log(`[findAllAdmin] Consultando lista de usuarios con auditoría para SUADMIN/ADMIN.`);
    try {
      const { limit, offset, order } = queryDto;
      const query = this.userRepository.createQueryBuilder('user');
      if (limit) query.take(limit);
      if (offset) query.skip(offset);
      if (order)
        query.orderBy('user.createdAt', order.toLocaleUpperCase() as any);

      this.applyUserFilters(query, queryDto);

      query.andWhere('user.is_deleted = false');
      if (currentUserRole?.toLowerCase() !== ROLES.SUADMIN) {
        query.andWhere('user.role != :suadminRole', { suadminRole: ROLES.SUADMIN });
      }
      const [items, total] = await query.getManyAndCount();
      const adminUsers = items.map((user) => new AdminUserDto(user));
      this.logger.log(`[findAllAdmin] Usuarios de auditoría encontrados: total=${total}, devueltos=${adminUsers.length}`);
      return { items, total };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async createUser(
    createUserDto: CreateUserDto,
    currentUserRole?: string,
    file?: Express.Multer.File,
    actorId?: string,
  ): Promise<UserEntity> {
    if (createUserDto.role && typeof createUserDto.role === 'string') {
      createUserDto.role = (createUserDto.role as string).toLowerCase() as ROLES;
    }
    if (createUserDto.role === ROLES.SUADMIN && currentUserRole?.toLowerCase() !== ROLES.SUADMIN) {
      throw new ForbiddenException('No tienes permisos para crear un usuario Super Administrador.');
    }
    this.logger.log(`[createUser] Creando nuevo usuario. email=${createUserDto.email}, role=${createUserDto.role}`);
    try {
      if (file) {
        try {
          createUserDto.urlImage = await this.saveProfileImage(file);
        } catch (error: any) {
          this.logger.warn(
            `[createUser] Error al guardar imagen de perfil: ${error?.message}. Se continuará la creación con urlImage=null.`,
          );
          createUserDto.urlImage = null;
        }
      }

      const rawPassword = createUserDto.password || randomBytes(12).toString('hex') + '!1A';
      createUserDto.password = await this.encryptPassword(rawPassword);
      if (createUserDto.birthdate) {
        createUserDto.birthdate = new Date(createUserDto.birthdate);
      }

      const requireEmailActivation =
        this.configService.get<string>('REQUIRE_EMAIL_ACTIVATION') === 'true';
      const isActive = createUserDto.isActive ?? !requireEmailActivation;
      const isOperational = createUserDto.isOperational ?? true;

      // La contraseña la puso quien crea la cuenta, así que hay que cambiarla en el primer ingreso
      // (decisión 6). Se puede eximir explícitamente: lo hacen el seeder inicial, los datos de
      // demostración y la preparación de las pruebas, que entran con contraseñas conocidas a
      // propósito. Si la cuenta nace sin activar, la contraseña la elegirá la persona al activarla.
      const mustChangePassword = isActive && (createUserDto.mustChangePassword ?? true);

      await this.writeWithActor(actorId, (repo) => repo.save({
        ...createUserDto,
        isActive,
        isOperational,
        mustChangePassword,
        // Si nace activa, ya entró en funcionamiento: así no se confunde más adelante con una
        // cuenta pendiente si alguien la suspende.
        activatedAt: isActive ? new Date() : null,
      }));

      const created = await this.findOneBy({ key: 'email', value: createUserDto.email });

      if (!isActive) {
        await this.enviarInvitacion(created, 'cuenta nueva');
      } else {
        this.logger.log(`[createUser] Usuario creado directamente activo. id=${created.id}`);
      }
      return created;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /**
   * Cambia la contraseña de la propia cuenta. Exige la actual: sin eso, una sesión robada podría
   * cambiarla y dejar fuera a su dueño. Al terminar se cierran las demás sesiones.
   */
  public async changeOwnPassword(
    id: string,
    actual: string,
    nueva: string,
  ): Promise<{ message: string }> {
    this.logger.log(`[changeOwnPassword] Cambio de contraseña propia. userId=${id}`);
    try {
      const user = await this.findOne(id);

      const coincide = await bcrypt.compare(actual, user.password);
      if (!coincide) {
        this.logger.warn(`[changeOwnPassword] Contraseña actual incorrecta. userId=${id}`);
        throw new BadRequestException('La contraseña actual no es correcta.');
      }
      if (await bcrypt.compare(nueva, user.password)) {
        throw new BadRequestException('La contraseña nueva debe ser distinta de la actual.');
      }

      await this.escribirContrasena(id, nueva);
      this.logger.log(`[changeOwnPassword] Contraseña cambiada. userId=${id}`);
      return { message: 'Contraseña actualizada. Se cerraron tus demás sesiones.' };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /** Activa la cuenta con la contraseña que eligió la persona desde el enlace de invitación. */
  public async activateWithPassword(id: string, password: string): Promise<void> {
    const user = await this.findOne(id);
    await this.escribirContrasena(id, password, {
      isActive: true,
      activatedAt: user.activatedAt ?? new Date(),
    });
    this.logger.log(`[activateWithPassword] Cuenta activada. userId=${id}`);
  }

  /** Fija la contraseña elegida desde «¿Olvidaste tu contraseña?». */
  public async resetPassword(id: string, password: string): Promise<void> {
    await this.escribirContrasena(id, password);
    this.logger.log(`[resetPassword] Contraseña restablecida. userId=${id}`);
  }

  /**
   * Único punto donde se escribe una contraseña. Siempre apaga `mustChangePassword`: en los tres
   * caminos que llegan aquí (cambio propio, activación y restablecimiento) la eligió la persona, no
   * un tercero, así que ya no hay nada que forzar.
   */
  private async escribirContrasena(
    id: string,
    password: string,
    extra: Partial<UserEntity> = {},
  ): Promise<void> {
    await this.userRepository.update(id, {
      ...extra,
      password: await this.encryptPassword(password),
      mustChangePassword: false,
    });

    // Quien conociera la contraseña anterior no debe seguir dentro con una sesión abierta.
    await this.refreshTokenRepository.update(
      { user: { id }, isRevoked: false },
      { isRevoked: true },
    );
  }

  public async findSessions(userId: string): Promise<Array<{
    id: string;
    client: string;
    deviceName: string | null;
    deviceId?: string | null;
    lastUsedAt: Date | null;
    createdAt: Date;
    expiresAt: Date;
  }>> {
    const sessions = await this.refreshTokenRepository.find({
      where: { user: { id: userId }, isRevoked: false },
      order: { lastUsedAt: 'DESC', createdAt: 'DESC' },
    });
    const now = new Date();
    return sessions
      .filter((s) => s.expiresAt > now)
      .map((s) => ({
        id: s.id,
        client: s.client || 'web',
        deviceName: s.deviceName || (s.client === 'mobile' ? 'Dispositivo móvil' : 'Navegador web'),
        deviceId: s.deviceId,
        lastUsedAt: s.lastUsedAt || s.createdAt,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
      }));
  }

  public async revokeSession(userId: string, sessionId: string, actorRole?: string): Promise<void> {
    const session = await this.refreshTokenRepository.findOne({
      where: { id: sessionId },
      relations: ['user'],
    });
    if (!session) {
      throw new NotFoundException('Sesión no encontrada.');
    }
    const role = actorRole?.toLowerCase();
    if (session.user?.id !== userId && role !== ROLES.ADMIN && role !== ROLES.SUADMIN) {
      throw new ForbiddenException('No tienes permiso para cerrar esta sesión.');
    }
    session.isRevoked = true;
    await this.refreshTokenRepository.save(session);
  }

  /**
   * Una cuenta está **pendiente de activación** solo si nunca llegó a funcionar: no basta con que
   * `isActive` sea falso, porque eso también es cierto de una cuenta suspendida o eliminada, y a
   * esas no se les puede mandar una invitación para volver a entrar.
   */
  public static pendienteDeActivacion(user: UserEntity): boolean {
    return !user.isDeleted && !user.isActive && !user.activatedAt;
  }

  /**
   * Reenvía la invitación de una cuenta que todavía no se activó. Solo para administradores: se
   * identifica por id (no por correo) y puede dar detalle, porque quien llama ya está autenticado.
   */
  public async resendActivation(
    id: string,
    currentUserRole?: string,
  ): Promise<{ message: string }> {
    this.logger.log(`[resendActivation] Reenvío de invitación solicitado. id=${id}`);
    try {
      const user = await this.findOne(id, currentUserRole);

      // El orden de los mensajes importa: una cuenta eliminada no debe distinguirse de una que no
      // existe, para no confirmar que ahí hubo alguien.
      if (user.isDeleted) {
        this.logger.warn(`[resendActivation] Intento sobre una cuenta eliminada. id=${id}`);
        throw new NotFoundException('Usuario no encontrado.');
      }
      if (user.isActive) {
        throw new BadRequestException('La cuenta ya está activa: no hay invitación que reenviar.');
      }
      if (!UserService.pendienteDeActivacion(user)) {
        throw new BadRequestException(
          'La cuenta está suspendida, no pendiente de activación. Para devolverle el acceso, habilítala; ' +
            'si olvidó su contraseña, debe usar «¿Olvidaste tu contraseña?».',
        );
      }

      await this.enviarInvitacion(user, 'reenvío solicitado por un administrador');
      return { message: 'Invitación reenviada.' };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /**
   * Emite un enlace de activación nuevo y lo envía. Emitirlo invalida los anteriores
   * (`AuthTokenService.createToken` revoca los no usados), así que esta es también la forma de
   * reemplazar una invitación que se fue a una dirección equivocada.
   */
  private async enviarInvitacion(user: UserEntity, motivo: string): Promise<void> {
    const expiryHours =
      Number(this.configService.get<number>('ACTIVATION_TOKEN_EXPIRY_HOURS')) || 72;
    const rawToken = await this.authTokenService.createToken(
      user,
      AuthTokenType.ACTIVATION,
      expiryHours,
    );

    const frontendUrl =
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:4200';
    const activationUrl = `${frontendUrl}${FRONTEND_ROUTES.ACTIVATE_ACCOUNT}?token=${rawToken}`;

    await this.emailService.sendActivationEmail(
      user.email,
      `${user.name} ${user.lastName}`,
      activationUrl,
    );
    this.logger.log(`[enviarInvitacion] Invitación enviada (${motivo}). userId=${user.id}`);
  }

  /**
   * Escribe el usuario con el actor fijado en la transacción, para que el trigger del historial de
   * disponibilidad (`user_availability_change`, T1.6) sepa quién cambió `is_operational`. Sin actor
   * (seeder, pruebas) escribe directo: la fila del historial se crea igual, sin `changed_by`.
   */
  private async writeWithActor<T>(
    actorId: string | undefined,
    write: (repo: Repository<UserEntity>) => Promise<T>,
  ): Promise<T> {
    if (!actorId) return write(this.userRepository);
    return this.userRepository.manager.transaction(async (manager) => {
      await setDbActor(manager, actorId);
      return write(manager.getRepository(UserEntity));
    });
  }

  public async findOne(id: string, currentUserRole?: string): Promise<UserEntity> {
    this.logger.log(`[findOne] Buscando usuario por ID. id=${id}`);
    try {
      const user: UserEntity = await this.userRepository.findOne({
        where: { id },
      });
      if (!user) {
        this.logger.warn(`[findOne] Usuario no encontrado. id=${id}`);
        throw new NotFoundException('Usuario no encontrado.');
      }
      if (
        user.role === ROLES.SUADMIN &&
        currentUserRole &&
        currentUserRole.toLowerCase() !== ROLES.SUADMIN
      ) {
        this.logger.warn(
          `[findOne] Acceso denegado: intento de consultar un SUADMIN por rol no autorizado. id=${id}`,
        );
        throw new NotFoundException('Usuario no encontrado.');
      }
      return user;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async findByEmail(email: string): Promise<UserEntity> {
    this.logger.log(`[findByEmail] Buscando usuario por email. email=${email}`);
    try {
      const user: UserEntity = await this.userRepository.findOne({
        where: { email },
      });
      if (!user) {
        this.logger.warn(`[findByEmail] Usuario no encontrado. email=${email}`);
        throw new NotFoundException('Usuario no encontrado.');
      }
      return user;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async update(
    id: string,
    updateUserDto: UpdateUserDto,
    currentUserRole?: string,
    file?: Express.Multer.File,
    actorId?: string,
  ): Promise<UserEntity> {
    if (updateUserDto.role && typeof updateUserDto.role === 'string') {
      updateUserDto.role = (updateUserDto.role as string).toLowerCase() as ROLES;
    }
    this.logger.log(`[update] Actualizando datos de usuario (ADMIN). id=${id}`);
    try {
      const user: UserEntity = await this.findOne(id);
      if (user.role === ROLES.SUADMIN && currentUserRole?.toLowerCase() !== ROLES.SUADMIN) {
        throw new ForbiddenException('No tienes permisos para modificar a un usuario Super Administrador.');
      }
      if (updateUserDto.role === ROLES.SUADMIN && currentUserRole?.toLowerCase() !== ROLES.SUADMIN) {
        throw new ForbiddenException('No tienes permisos para asignar el rol Super Administrador.');
      }

      // Regla de negocio: Admin/Suadmin puede editar email, role, isActive, isOperational, grade (y password)
      const allowedUpdates: Partial<UserEntity> = {};
      if (updateUserDto.email !== undefined) allowedUpdates.email = updateUserDto.email;
      if (updateUserDto.role !== undefined) allowedUpdates.role = updateUserDto.role;
      if (updateUserDto.isActive !== undefined) allowedUpdates.isActive = updateUserDto.isActive;
      if (updateUserDto.isOperational !== undefined) allowedUpdates.isOperational = updateUserDto.isOperational;
      if (updateUserDto.grade !== undefined) allowedUpdates.grade = updateUserDto.grade;
      // La contraseña no se toca desde aquí (decisión 10): el administrador solo asigna la inicial
      // al crear la cuenta. Después la cambia su dueño, o se restablece por correo. Así nadie más
      // que la persona puede reemplazarla.

      if (file) {
        try {
          const oldUrl = user.urlImage;
          allowedUpdates.urlImage = await this.saveProfileImage(file);
          await this.deleteProfileImage(oldUrl);
        } catch (error: any) {
          this.logger.warn(
            `[update] Error al guardar imagen de perfil: ${error?.message}.`,
          );
        }
      }

      // El enlace de activación ya enviado apunta a la dirección anterior. Si se corrige el correo
      // de una cuenta pendiente, hay que matarlo ANTES de cambiarlo: si no, quien recibió la
      // invitación en el buzón equivocado puede fijar la contraseña de esta cuenta. Se revoca
      // primero para que un fallo posterior deje la cuenta sin enlace, nunca con el enlace viejo.
      const correoCorregido =
        allowedUpdates.email !== undefined && allowedUpdates.email !== user.email;
      const seActivaAhora = allowedUpdates.isActive === true;
      const reinvitar =
        correoCorregido && !seActivaAhora && UserService.pendienteDeActivacion(user);

      if (reinvitar) {
        await this.authTokenService.revokeUnusedTokens(user.id, AuthTokenType.ACTIVATION);
      }

      // Si la cuenta entra en funcionamiento ahora y es la primera vez, queda marcada: así una
      // suspensión posterior no la vuelve a parecer una cuenta nueva.
      if (seActivaAhora && !user.activatedAt) {
        allowedUpdates.activatedAt = new Date();
      }

      const userUpdated = await this.writeWithActor(actorId, (repo) => repo.update(user.id, allowedUpdates));
      if (userUpdated.affected === 0) {
        this.logger.warn(`[update] Usuario no actualizado. id=${id}`);
        throw new NotFoundException('Usuario no actualizado.');
      }
      this.logger.log(`[update] Usuario actualizado exitosamente. id=${id}`);

      const actualizado = await this.findOne(id);
      if (reinvitar) {
        await this.enviarInvitacion(actualizado, 'correo corregido');
      }

      return actualizado;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async updateProfile(
    id: string,
    updateProfileDto: UpdateProfileDto,
    file?: Express.Multer.File,
  ): Promise<UserEntity> {
    this.logger.log(`[updateProfile] Actualizando perfil propio. id=${id}`);
    try {
      const user = await this.findOne(id);
      const editableFields: Partial<UserEntity> = {
        ...(updateProfileDto.name !== undefined && {
          name: updateProfileDto.name,
        }),
        ...(updateProfileDto.lastName !== undefined && {
          lastName: updateProfileDto.lastName,
        }),
        ...(updateProfileDto.cellphone !== undefined && {
          cellphone: updateProfileDto.cellphone,
        }),
        ...(updateProfileDto.birthdate !== undefined && {
          birthdate: updateProfileDto.birthdate,
        }),
        ...(updateProfileDto.urlImage !== undefined && {
          urlImage: updateProfileDto.urlImage,
        }),
        ...(updateProfileDto.mapType !== undefined && {
          mapType: updateProfileDto.mapType,
        }),
      };

      if (file) {
        try {
          const oldUrl = user?.urlImage;
          editableFields.urlImage = await this.saveProfileImage(file);
          await this.deleteProfileImage(oldUrl);
        } catch (error: any) {
          this.logger.warn(
            `[updateProfile] Error al guardar imagen de perfil: ${error?.message}. Se mantiene la previa.`,
          );
        }
      }

      const userUpdated = await this.userRepository.update(id, editableFields);
      if (userUpdated.affected === 0) {
        this.logger.warn(`[updateProfile] Perfil no actualizado. id=${id}`);
        throw new BadRequestException('Perfil no actualizado.');
      }
      this.logger.log(`[updateProfile] Perfil actualizado exitosamente. id=${id}`);
      return await this.findOne(id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /** Foto de perfil por nombre de archivo (`GET /api/user/image/:filename`, público). */
  public async getProfileImage(filename: string): Promise<StoredObject> {
    return this.storageService.get(profileKey(filename));
  }

  /** Valida que sea una imagen real, la guarda con nombre nuevo y devuelve su URL pública. */
  private async saveProfileImage(file: Express.Multer.File): Promise<string> {
    const processed = await this.imageProcessing.process(imageInputFrom(file), 'avatar');
    const fileName = processedFileName('profile', processed.image);
    await this.storageService.put(profileKey(fileName), processed.image.buffer);
    return profileImageUrl(fileName);
  }

  private async deleteProfileImage(url: string | null | undefined): Promise<void> {
    if (url && url.startsWith(profileImageUrl(''))) {
      await this.storageService.delete(profileKey(url.slice(profileImageUrl('').length)));
    }
  }

  public async updateStatus(
    id: string,
    updateUserStatusDto: UpdateUserStatusDto,
    currentUserRole?: string,
    actorId?: string,
  ): Promise<UserEntity> {
    const operationalValue =
      updateUserStatusDto.isOperational !== undefined
        ? updateUserStatusDto.isOperational
        : (updateUserStatusDto.isActive ?? true);

    this.logger.log(`[updateStatus] Cambiando estado operativo de usuario. id=${id}, isOperational=${operationalValue}`);
    try {
      const user = await this.findOne(id);
      if (user.role === ROLES.SUADMIN && currentUserRole?.toLowerCase() !== ROLES.SUADMIN) {
        throw new ForbiddenException('No tienes permisos para modificar a un usuario Super Administrador.');
      }
      const userUpdated = await this.writeWithActor(actorId, (repo) =>
        repo.update(id, { isOperational: operationalValue }),
      );
      if (userUpdated.affected === 0) {
        this.logger.warn(`[updateStatus] No se pudo cambiar estado operativo. id=${id}`);
        throw new BadRequestException(
          'No se pudo cambiar el estado operativo del usuario.',
        );
      }
      this.logger.log(`[updateStatus] Estado operativo actualizado con éxito. id=${id}, isOperational=${operationalValue}`);
      return await this.findOne(id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async delete(
    id: string,
    currentUserRole?: string,
  ): Promise<ApiResponse<null>> {
    this.logger.log(`[delete] Desactivando/eliminando usuario (soft-delete). id=${id}`);
    try {
      const user = await this.findOne(id);
      if (user.role === ROLES.SUADMIN && currentUserRole?.toLowerCase() !== ROLES.SUADMIN) {
        throw new ForbiddenException('No tienes permisos para eliminar a un usuario Super Administrador.');
      }
      user.isDeleted = true;
      const deletedUser = await this.userRepository.update(user.id, user);
      if (deletedUser.affected === 0) {
        this.logger.warn(`[delete] Usuario no eliminado. id=${id}`);
        throw new BadRequestException('Usuario no eliminado.');
      }
      this.logger.log(`[delete] Usuario eliminado exitosamente. id=${id}`);
      return {
        success: true,
        statusCode: 200,
        message: 'Usuario eliminado.',
        data: null,
      };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async findOneBy({
    key,
    value,
  }: {
    key: keyof CreateUserDto;
    value: any;
  }) {
    try {
      const user: UserEntity = await this.userRepository.findOne({
        where: { [key]: value },
      });
      if (!user) throw new NotFoundException('Usuario no encontrado.');
      return user;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /**
   * Usuario de una petición ya autenticada (lo llama `AuthGuard`). Comprueba el estado de la cuenta
   * en cada petición y no solo al iniciar sesión: si no, eliminar o suspender a alguien lo dejaba
   * trabajando con su token hasta que expirara, hasta 8 horas después.
   */
  public async findOneAuth(id: string): Promise<UserEntity> {
    try {
      const user: UserEntity = await this.userRepository.findOne({
        where: { id },
      });
      if (!user)
        throw new UnauthorizedException(
          'Usuario asociado al token no encontrado.',
        );
      if (user.isDeleted || !user.isActive) {
        throw new UnauthorizedException('La cuenta ya no tiene acceso.');
      }
      return user;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async bulkUpdateGrades(
    dto: BulkUpdateGradeDto,
    currentUserRole?: string,
  ): Promise<{
    summary: { total: number; successful: number; failed: number };
    results: Array<{
      userId: string;
      success: boolean;
      grade?: string;
      message?: string;
      error?: string;
    }>;
  }> {
    this.logger.log(
      `[bulkUpdateGrades] Procesando actualización masiva de grados institucionales. currentUserRole=${currentUserRole}`,
    );

    const operations: Array<{ userId: string; grade?: string }> = [];

    if (dto.userIds && Array.isArray(dto.userIds) && dto.userIds.length > 0) {
      for (const userId of dto.userIds) {
        operations.push({ userId, grade: dto.grade });
      }
    }

    if (dto.users && Array.isArray(dto.users) && dto.users.length > 0) {
      for (const item of dto.users) {
        operations.push({
          userId: item.userId,
          grade: item.grade !== undefined ? item.grade : dto.grade,
        });
      }
    }

    if (operations.length === 0) {
      throw new BadRequestException(
        'Debes proporcionar al menos un usuario para actualizar el grado institucional.',
      );
    }

    const results: Array<{
      userId: string;
      success: boolean;
      grade?: string;
      message?: string;
      error?: string;
    }> = [];

    const roleLower = currentUserRole?.toLowerCase();

    for (const op of operations) {
      try {
        if (op.grade === undefined) {
          results.push({
            userId: op.userId,
            success: false,
            error: 'No se especificó el grado a asignar para este usuario.',
          });
          continue;
        }

        const user = await this.userRepository.findOne({
          where: { id: op.userId, isDeleted: false },
        });

        if (!user) {
          results.push({
            userId: op.userId,
            success: false,
            error: 'Usuario no encontrado o dado de baja.',
          });
          continue;
        }

        // Restricciones de jerarquía:
        // 1. admin no puede modificar el grado de un suadmin
        if (roleLower === ROLES.ADMIN && user.role === ROLES.SUADMIN) {
          results.push({
            userId: op.userId,
            success: false,
            error:
              'No tienes permisos para modificar el grado de un usuario Super Administrador.',
          });
          continue;
        }

        // 2. manager no puede modificar el grado de un admin ni suadmin
        if (
          roleLower === ROLES.MANAGER &&
          (user.role === ROLES.SUADMIN || user.role === ROLES.ADMIN)
        ) {
          results.push({
            userId: op.userId,
            success: false,
            error:
              'Un manager solo puede modificar el grado institucional de usuarios con rol basic, advanced o manager.',
          });
          continue;
        }

        await this.userRepository.update(op.userId, { grade: op.grade });

        results.push({
          userId: op.userId,
          success: true,
          grade: op.grade,
          message: 'Grado institucional actualizado exitosamente.',
        });
      } catch (err: any) {
        results.push({
          userId: op.userId,
          success: false,
          error:
            err?.message || 'Error inesperado al procesar la actualización.',
        });
      }
    }

    const successful = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;

    return {
      summary: {
        total: results.length,
        successful,
        failed,
      },
      results,
    };
  }

  async countUsers(): Promise<number> {
    return await this.userRepository.count();
  }

  private async encryptPassword(password: string): Promise<string> {
    const saltRounds = Number(this.configService.get<string>('HASH_SALT')) || 10;
    return bcrypt.hash(password, saltRounds);
  }
}
