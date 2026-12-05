import { registerDecorator, ValidationOptions } from 'class-validator';

/** Teto do bcrypt: acima de 72 bytes a senha é truncada em silêncio. */
export const MAX_PASSWORD_BYTES = 72;

/**
 * Valida o comprimento da senha em BYTES (UTF-8), não em caracteres — o
 * `@Length(10,72)` conta caracteres, então 40 emojis passariam nele e
 * estourariam o teto do bcrypt. Uso: `@IsPasswordByteLength()`.
 */
export function IsPasswordByteLength(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isPasswordByteLength',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return (
            typeof value === 'string' &&
            Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES
          );
        },
        defaultMessage() {
          return `A senha deve ter no máximo ${MAX_PASSWORD_BYTES} bytes.`;
        },
      },
    });
  };
}
