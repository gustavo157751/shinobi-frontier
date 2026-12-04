import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches, IsIn } from 'class-validator';
export class RegisterDto {
 @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
 @IsEmail() @Length(1, 254) email: string;
 @IsString() @Length(10,72) password: string;
 @IsString() @Length(3,18) @Matches(/^[A-Za-z0-9_]+$/) characterName: string;
 @IsString() @IsIn(['SHADOW_BLADE','FLAME_EYE','WIND_DANCER','WATER_CLAW','STONE_FIST']) path: string;
}
export class LoginDto {
 @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
 @IsEmail() @Length(1, 254) email: string;
 @IsString() @Length(10,72) password: string;
}
export class VerifyEmailDto {
 @IsString() @Length(64, 64) @Matches(/^[0-9a-fA-F]{64}$/) token: string;
}
export class ResendVerificationDto {
 @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
 @IsEmail() @Length(1, 254) email: string;
}
export class ChangePasswordDto {
 @IsString() @Length(10,72) currentPassword: string;
 @IsString() @Length(10,72) newPassword: string;
}
export class RequestPasswordResetDto {
 @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
 @IsEmail() @Length(1, 254) email: string;
}
export class ResetPasswordDto {
 @IsString() @Length(64, 64) @Matches(/^[0-9a-fA-F]{64}$/) token: string;
 @IsString() @Length(10,72) newPassword: string;
}
