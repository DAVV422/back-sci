import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsEmail, IsOptional, IsEnum, IsUUID } from 'class-validator';
import { IAuth } from '../interfaces/auth.interface';

export class AuthDTO implements IAuth {
  @ApiProperty({
    example: 'diego@live.com',
    type: String,
    description: 'Correo electrónico',
  })
  @IsNotEmpty()
  @IsEmail()
  email: string;

  @ApiProperty({
    example: '123456789',
    type: String,
    description: 'Contraseña del usuario',
  })
  @IsNotEmpty()
  @IsString()
  password: string;

  @ApiProperty({
    example: 'web',
    enum: ['web', 'mobile'],
    description: 'Tipo de cliente (web: 7 días, mobile: 90 días)',
    required: false,
  })
  @IsOptional()
  @IsEnum(['web', 'mobile'])
  client?: 'web' | 'mobile';

  @ApiProperty({
    example: '01b9bbf4-41a6-4820-abd4-9df61a2d6356',
    description: 'Identificador estable del dispositivo',
    required: false,
  })
  @IsOptional()
  @IsUUID()
  deviceId?: string;

  @ApiProperty({
    example: 'Galaxy A54',
    description: 'Nombre del dispositivo para listado de sesiones',
    required: false,
  })
  @IsOptional()
  @IsString()
  deviceName?: string;
}
