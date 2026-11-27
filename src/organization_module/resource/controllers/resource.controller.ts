import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiParam, ApiQuery } from '@nestjs/swagger';
import { ParseUUIDPipe } from '@nestjs/common/pipes';

import { ResourceService } from '../services/resource.service';
import { CreateResourceDto } from '../dto/create-resource.dto';
import { UpdateResourceDto } from '../dto/update-resource.dto';
import { ApiResponse } from '../../../common/interfaces/responseMessage.interface';
import { AuthGuard, RolesGuard } from '../../../auth/guards';
import { GetUser } from '../../../auth/decorators';
import { ResourceEntity } from '../entities/resource.entity';
import { CorrectResourceDto, ReturnResourceDto } from '../dto/return-resource.dto';
import { CreateResourceBatchDto } from '../dto/create-resource-batch.dto';

@ApiTags('Resource')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Controller('resource')
export class ResourceController {
  constructor(private readonly resourceService: ResourceService) {}

  @ApiParam({ name: 'id', type: 'string' })
  @Get(':id')
  public async findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiResponse<ResourceEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.resourceService.findOneWithReturns(id),
    };
  }

  @Post('batch')
  public async createBatch(
    @Body() dto: CreateResourceBatchDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<ResourceEntity[]>> {
    return {
      success: true,
      statusCode: 201,
      data: await this.resourceService.createMany(dto.emergencyId, dto.items, dto.note, userId, userRole),
    };
  }

  @Post()
  public async create(
    @Body() createResourceDto: CreateResourceDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<ResourceEntity>> {
    return {
      success: true,
      statusCode: 201,
      data: await this.resourceService.create(
        createResourceDto,
        userId,
        userRole,
      ),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Patch(':id/return')
  public async returnResource(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() returnResourceDto: ReturnResourceDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<ResourceEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.resourceService.returnResource(
        id,
        returnResourceDto.amountReturned,
        userId,
        userRole,
      ),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Patch(':id/amount')
  public async correctAmount(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CorrectResourceDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<ResourceEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.resourceService.correctAmount(id, dto.amount, userId, userRole),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Patch(':id')
  public async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateResourceDto: UpdateResourceDto,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<ResourceEntity>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.resourceService.update(
        id,
        updateResourceDto,
        userId,
        userRole,
      ),
    };
  }

  @ApiParam({ name: 'id', type: 'string' })
  @Delete(':id')
  public async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser('id') userId: string,
    @GetUser('role') userRole: string,
  ): Promise<ApiResponse<null>> {
    return await this.resourceService.delete(id, userId, userRole);
  }

  @ApiParam({ name: 'emergencyId', type: 'string' })
  @Get('by-emergency/:emergencyId')
  public async findByEmergencyId(
    @Param('emergencyId', ParseUUIDPipe) emergencyId: string,
  ): Promise<ApiResponse<ResourceEntity[]>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.resourceService.findByEmergencyId(emergencyId),
    };
  }

  @ApiParam({ name: 'equipmentId', type: 'string' })
  @Get('by-equipment/:equipmentId')
  public async findByEquipmentId(
    @Param('equipmentId', ParseUUIDPipe) equipmentId: string,
  ): Promise<ApiResponse<ResourceEntity[]>> {
    return {
      success: true,
      statusCode: 200,
      data: await this.resourceService.findByEquipmentId(equipmentId),
    };
  }
}
