-- AlterTable
ALTER TABLE `retailers` ADD COLUMN `approved_by_admin_id` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `login_throttles` (
    `email` VARCHAR(191) NOT NULL,
    `failed_attempts` INTEGER NOT NULL DEFAULT 0,
    `last_attempt_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `locked_until` DATETIME(3) NULL,

    PRIMARY KEY (`email`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `retailers_approved_by_admin_id_fkey` ON `retailers`(`approved_by_admin_id`);

-- AddForeignKey
ALTER TABLE `retailers` ADD CONSTRAINT `retailers_approved_by_admin_id_fkey` FOREIGN KEY (`approved_by_admin_id`) REFERENCES `admins`(`admin_id`) ON DELETE SET NULL ON UPDATE CASCADE;

