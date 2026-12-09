import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Res, UploadedFile, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { GetUser, RolesAccess } from '../../../auth/decorators';
import { AuthGuard, RolesGuard } from '../../../auth/guards';
import { ROLES } from '../../../common/constants';
import { ApiResponse } from '../../../common/interfaces/responseMessage.interface';
import { ImageUpload } from '../../../common/services/images/image-upload.options';
import { sendStoredObject } from '../../../common/services/storage/stored-files';
import {
  SetEmergencyImageLimitsDto,
  SetOfficialImagesDto,
  UpdateEmergencyImageDto,
  UploadEmergencyImageDto,
} from '../dto/emergency-image.dto';
import { EmergencyImageList, EmergencyImageService, EmergencyImageView } from '../services/emergency-image.service';
import { EmergencyImagePurgeService } from '../services/emergency-image-purge.service';

/** Imágenes de la emergencia (fase 8). Los permisos finos los resuelve el servicio. */
@ApiTags('EmergencyImage')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Controller()
export class EmergencyImageController {
  constructor(
    private readonly service: EmergencyImageService,
    private readonly purge: EmergencyImagePurgeService,
  ) {}

  @ApiParam({ name: 'id', description: 'Emergencia' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        caption: { type: 'string', maxLength: 300 },
        clientGeneratedId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @ApiOperation({ summary: 'Subir una imagen (asignado activo o manager+, emergencia pendiente o activa)' })
  @Post('emergency/:id/images')
  @ImageUpload()
  async upload(
    @Param('id', ParseUUIDPipe) emergencyId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadEmergencyImageDto,
    @GetUser('id') userId: string,
    @GetUser('role') role: string,
  ): Promise<ApiResponse<EmergencyImageView>> {
    const data = await this.service.upload(emergencyId, file, dto, { id: userId, role });
    return { success: true, statusCode: 201, message: 'Imagen guardada.', data };
  }

  @ApiParam({ name: 'id', description: 'Emergencia' })
  @ApiOperation({ summary: 'Imágenes vigentes, contadores, límites y permisos de quien consulta' })
  @Get('emergency/:id/images')
  async list(
    @Param('id', ParseUUIDPipe) emergencyId: string,
    @GetUser('id') userId: string,
    @GetUser('role') role: string,
  ): Promise<ApiResponse<EmergencyImageList>> {
    return { success: true, statusCode: 200, data: await this.service.list(emergencyId, { id: userId, role }) };
  }

  @ApiParam({ name: 'id', description: 'Emergencia' })
  @ApiOperation({ summary: 'Elegir las imágenes oficiales (solo el CI): reemplaza la selección' })
  @Put('emergency/:id/images/official')
  async setOfficial(
    @Param('id', ParseUUIDPipe) emergencyId: string,
    @Body() dto: SetOfficialImagesDto,
    @GetUser('id') userId: string,
    @GetUser('role') role: string,
  ): Promise<ApiResponse<EmergencyImageList>> {
    const data = await this.service.setOfficial(emergencyId, dto.imageIds, { id: userId, role });
    return { success: true, statusCode: 200, message: 'Selección guardada.', data };
  }

  @ApiParam({ name: 'id', description: 'Emergencia' })
  @ApiOperation({ summary: 'Límites propios de esta emergencia (solo suadmin; null vuelve a los del sistema)' })
  @RolesAccess(ROLES.SUADMIN)
  @Patch('emergency/:id/images/limits')
  async setLimits(
    @Param('id', ParseUUIDPipe) emergencyId: string,
    @Body() dto: SetEmergencyImageLimitsDto,
    @GetUser('id') userId: string,
    @GetUser('role') role: string,
  ): Promise<ApiResponse<EmergencyImageList>> {
    const data = await this.service.setLimits(emergencyId, dto, { id: userId, role });
    return { success: true, statusCode: 200, message: 'Límites guardados.', data };
  }

  @ApiParam({ name: 'id', description: 'Imagen' })
  @ApiOperation({ summary: 'La imagen (WebP). Requiere sesión; no hay URL pública' })
  @Get('emergency-image/:id/file')
  async file(@Param('id', ParseUUIDPipe) id: string, @GetUser('id') userId: string, @GetUser('role') role: string, @Res() res: Response): Promise<void> {
    sendStoredObject(res, await this.service.getFile(id, 'file', { id: userId, role }), { contentType: 'image/webp', cache: 'private, max-age=3600' });
  }

  @ApiParam({ name: 'id', description: 'Imagen' })
  @ApiOperation({ summary: 'La miniatura (WebP, 480 px)' })
  @Get('emergency-image/:id/thumb')
  async thumb(@Param('id', ParseUUIDPipe) id: string, @GetUser('id') userId: string, @GetUser('role') role: string, @Res() res: Response): Promise<void> {
    sendStoredObject(res, await this.service.getFile(id, 'thumb', { id: userId, role }), { contentType: 'image/webp', cache: 'private, max-age=3600' });
  }

  @ApiParam({ name: 'id', description: 'Imagen' })
  @ApiOperation({ summary: 'Cambiar la descripción (quien la subió o el CI)' })
  @Patch('emergency-image/:id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEmergencyImageDto,
    @GetUser('id') userId: string,
    @GetUser('role') role: string,
  ): Promise<ApiResponse<EmergencyImageView>> {
    return { success: true, statusCode: 200, data: await this.service.updateCaption(id, dto.caption, { id: userId, role }) };
  }

  @ApiParam({ name: 'id', description: 'Imagen' })
  @ApiOperation({ summary: 'Borrar (quien la subió o el CI, con la emergencia abierta)' })
  @Delete('emergency-image/:id')
  async remove(@Param('id', ParseUUIDPipe) id: string, @GetUser('id') userId: string, @GetUser('role') role: string): Promise<ApiResponse<null>> {
    await this.service.remove(id, { id: userId, role });
    return { success: true, statusCode: 200, message: 'Imagen borrada.', data: null };
  }

  @ApiOperation({ summary: 'Correr ahora el borrado de las no oficiales vencidas (solo suadmin; corre solo a las 03:00)' })
  @RolesAccess(ROLES.SUADMIN)
  @HttpCode(200)
  @Post('emergency-images/purge-expired')
  async purgeExpired(): Promise<ApiResponse<{ emergencies: number; images: number }>> {
    return { success: true, statusCode: 200, data: await this.purge.run() };
  }
}
