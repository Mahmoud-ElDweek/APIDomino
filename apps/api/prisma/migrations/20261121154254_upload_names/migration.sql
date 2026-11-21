-- AlterTable
ALTER TABLE "analyses" ADD COLUMN     "base_name" TEXT NOT NULL DEFAULT 'base.yaml',
ADD COLUMN     "head_name" TEXT NOT NULL DEFAULT 'head.yaml';
