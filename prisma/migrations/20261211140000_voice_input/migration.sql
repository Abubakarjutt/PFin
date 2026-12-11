-- Voice input in the AI chat (local speech-to-text). Additive and idempotent:
-- an install that came from the full-history database already has these columns.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "voiceInputEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "voiceModel" TEXT NOT NULL DEFAULT 'small';
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "voiceLanguage" TEXT NOT NULL DEFAULT 'auto';
