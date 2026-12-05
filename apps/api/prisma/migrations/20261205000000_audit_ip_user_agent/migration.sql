-- Auditoria com IP e user-agent (issue #30, M10): os eventos já existiam
-- (LOGIN_FAILED, LOGOUT, PASSWORD_CHANGED, PASSWORD_RESET, #18/#20/#34),
-- mas o modelo só guardava id/userId/event/createdAt — sem dizer de onde
-- veio a tentativa. As três colunas são opcionais: eventos antigos
-- continuam válidos sem elas, e a auditoria segue melhor esforço.
-- `detail` guarda contexto sem senha (ex.: o e-mail de um login falho
-- para conta inexistente, que não tem userId para registrar).

ALTER TABLE "AccountAuditEvent" ADD COLUMN "ipAddress" VARCHAR(45);
ALTER TABLE "AccountAuditEvent" ADD COLUMN "userAgent" TEXT;
ALTER TABLE "AccountAuditEvent" ADD COLUMN "detail" VARCHAR(255);
