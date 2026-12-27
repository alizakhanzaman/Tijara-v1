-- Counts guesses against a password-reset code so it can be refused after OTP_MAX_ATTEMPTS.
ALTER TABLE `otp_verifications` ADD COLUMN `attempts` INTEGER NOT NULL DEFAULT 0;
