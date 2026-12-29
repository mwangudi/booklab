-- A website request can be answered with a quotation (December 2026). Additive: a new status
-- value at the end of the list and a nullable link.
ALTER TABLE `CustomerRequest` ADD COLUMN `quotationId` INTEGER NULL,
    MODIFY `status` ENUM('NEW', 'CONTACTED', 'INVOICED', 'CLOSED', 'CANCELLED', 'QUOTED') NOT NULL DEFAULT 'NEW';
