ALTER TABLE "Assessment" ADD COLUMN "recordReplay" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AssessmentSession" ADD COLUMN "recordReplay" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "ReplayFrame" (
  "id" SERIAL PRIMARY KEY,
  "sessionId" INTEGER NOT NULL REFERENCES "AssessmentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "questionId" INTEGER NOT NULL,
  "languageId" INTEGER NOT NULL,
  "code" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ReplayFrame_sessionId_questionId_id_idx" ON "ReplayFrame"("sessionId","questionId","id");
