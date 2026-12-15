-- Units of measure become a list staff can add to, instead of a fixed one in the code.
-- Products and document lines keep the unit's name, so nothing existing changes.
-- CreateTable
CREATE TABLE `Unit` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(40) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Unit_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The units the pickers offered until now, in the same order.
INSERT INTO `Unit` (`name`, `updatedAt`) VALUES
    ('Piece', CURRENT_TIMESTAMP(3)), ('Dozen', CURRENT_TIMESTAMP(3)), ('Ream', CURRENT_TIMESTAMP(3)),
    ('Quire', CURRENT_TIMESTAMP(3)), ('Carton', CURRENT_TIMESTAMP(3)), ('Box', CURRENT_TIMESTAMP(3)),
    ('Packet', CURRENT_TIMESTAMP(3)), ('Bundle', CURRENT_TIMESTAMP(3)), ('Roll', CURRENT_TIMESTAMP(3)),
    ('Set', CURRENT_TIMESTAMP(3)), ('Pair', CURRENT_TIMESTAMP(3)), ('Metre', CURRENT_TIMESTAMP(3)),
    ('Litre', CURRENT_TIMESTAMP(3)), ('Kilogram', CURRENT_TIMESTAMP(3));
