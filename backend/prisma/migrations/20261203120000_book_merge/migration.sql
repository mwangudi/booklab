-- Duplicate products can be merged: the duplicate is archived and remembers which product
-- it was merged into, so records that still name it (a branch laptop's offline sale) are
-- booked to that product.
ALTER TABLE `Book` ADD COLUMN `mergedIntoId` INTEGER NULL;
