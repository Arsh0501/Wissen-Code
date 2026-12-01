-- AlterTable
ALTER TABLE "Question" ADD COLUMN "ownerAssessmentId" INTEGER;

-- CreateIndex
CREATE INDEX "Question_ownerAssessmentId_idx" ON "Question"("ownerAssessmentId");
