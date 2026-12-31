-- Version 2 renditions add a 3840 px size and a blurred placeholder. Existing
-- photos start at 1 and are brought up to date by the boot-time sweep.
ALTER TABLE "Photo" ADD COLUMN "renditionVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Photo" ADD COLUMN "placeholder" TEXT;

CREATE INDEX "Photo_renditionVersion_idx" ON "Photo"("renditionVersion");
