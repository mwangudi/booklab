-- A product stocked in pieces can also be sold and received by the pack (Dozen of 12, Box of 50).
-- Additive: every existing line has a pack size of 1, which is how it has always counted.
-- CreateTable
CREATE TABLE `ProductPack` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `bookId` INTEGER NOT NULL,
    `unit` VARCHAR(40) NOT NULL,
    `size` INTEGER NOT NULL,
    `price` DECIMAL(10, 2) NULL,
    `priceWholesale` DECIMAL(10, 2) NULL,
    `priceSchool` DECIMAL(10, 2) NULL,

    UNIQUE INDEX `ProductPack_bookId_unit_key`(`bookId`, `unit`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ProductPack` ADD CONSTRAINT `ProductPack_bookId_fkey` FOREIGN KEY (`bookId`) REFERENCES `Book`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE `SaleItem` ADD COLUMN `packPrice` DECIMAL(12, 2) NULL,
    ADD COLUMN `packSize` INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN `packUnit` VARCHAR(40) NULL;

-- AlterTable
ALTER TABLE `InvoiceItem` ADD COLUMN `packSize` INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE `QuotationItem` ADD COLUMN `packSize` INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE `GoodsReceiptItem` ADD COLUMN `packSize` INTEGER NOT NULL DEFAULT 1;
