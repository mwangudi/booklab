-- An invoice can name the quotation it was made from (Make invoice on a quotation).
-- Additive: existing invoices have none.
-- AlterTable
ALTER TABLE `Invoice` ADD COLUMN `quotationId` INTEGER NULL;

-- CreateIndex
CREATE INDEX `Invoice_quotationId_idx` ON `Invoice`(`quotationId`);

-- AddForeignKey
ALTER TABLE `Invoice` ADD CONSTRAINT `Invoice_quotationId_fkey` FOREIGN KEY (`quotationId`) REFERENCES `Quotation`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
