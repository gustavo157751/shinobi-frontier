import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches, IsIn } from 'class-validator';
import { IsPasswordByteLength } from './password.validator';

/**
 * Regra de senha nova (issue #30, M9): ao menos 10 caracteres, com ao menos
 * uma letra e um número, e no máximo 72 BYTES — o bcrypt trunca em 72 bytes
 * e o `@Length` conta caracteres, então 40 emojis passariam nele e
 * estourariam o teto. A regra vale para a senha nova (registro, troca e
 * redefinição). O login e a senha atual da troca mantêm só o comprimento:
 * contas criadas antes desta regra podem ter senhas sem número, e exigir
 * composição no login as trancaria para fora.
 *
 * Checagem contra senhas vazadas (ex.: Have I Been Pwned) fica adiada:
 * exige um serviço externo e não entra neste PR.
 */
const NEW_PASSWORD_MATCHES = /(?=.*[A-Za-z])(?=.*\d)/;
const NEW_PASSWORD_MESSAGE = 'A senha deve conter ao menos uma letra e um número.';

export class RegisterDto {
 @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
 @IsEmail() @Length(1, 254) email: string;
 @IsString() @Length(10,72) @Matches(NEW_PASSWORD_MATCHES, { message: NEW_PASSWORD_MESSAGE }) @IsPasswordByteLength() password: string;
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
 @IsString() @Length(10,72) @Matches(NEW_PASSWORD_MATCHES, { message: NEW_PASSWORD_MESSAGE }) @IsPasswordByteLength() newPassword: string;
}
export class RequestPasswordResetDto {
 @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
 @IsEmail() @Length(1, 254) email: string;
}
export class ResetPasswordDto {
 @IsString() @Length(64, 64) @Matches(/^[0-9a-fA-F]{64}$/) token: string;
 @IsString() @Length(10,72) @Matches(NEW_PASSWORD_MATCHES, { message: NEW_PASSWORD_MESSAGE }) @IsPasswordByteLength() newPassword: string;
}
