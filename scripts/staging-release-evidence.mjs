import { createHash } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";

import { z } from "zod";

const stagingReleaseEvidenceSchema = z
  .object({
    capturedAtUtc: z.iso.datetime(),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/),
    deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    deploymentReady: z.literal(true),
    environment: z.literal("staging"),
    migration: z.string().regex(/^\d{14}_.+\.sql$/),
    migrationRecorded: z.literal(true),
    projectRef: z.string().regex(/^[a-z]{20}$/),
    remoteSmoke: z
      .object({
        scenario: z.literal("stock-balance-over-1000"),
        status: z.literal("passed"),
      })
      .strict(),
    schemaVersion: z.literal(1),
    sourceRef: z.literal("develop"),
    stockAudit: z
      .object({
        exerciseOverLimit: z.literal(true),
        status: z.literal("passed"),
      })
      .strict(),
    treeSha: z.string().regex(/^[a-f0-9]{40}$/),
  })
  .strict();

export async function writeStagingReleaseEvidence({ evidence, filePath }) {
  const parsed = stagingReleaseEvidenceSchema.parse(evidence);
  const serialized = `${JSON.stringify(parsed, null, 2)}\n`;
  await writeFile(filePath, serialized, { encoding: "utf8", flag: "wx" });
  return {
    ...parsed,
    evidenceSha256: sha256(serialized),
  };
}

export async function readAndValidateStagingReleaseEvidence({
  commitTreeSha,
  filePath,
  migration,
  now,
  projectRef,
}) {
  if (!filePath) {
    throw new Error(
      "--staging-evidence is required for the release migration.",
    );
  }
  const stats = await lstat(filePath).catch(() => undefined);
  if (!stats?.isFile() || stats.isSymbolicLink()) {
    throw new Error("Staging release evidence is missing or invalid.");
  }
  const serialized = await readFile(filePath, "utf8");
  let json;
  try {
    json = JSON.parse(serialized);
  } catch {
    throw new Error("Staging release evidence is missing or invalid.");
  }
  const parsed = stagingReleaseEvidenceSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error("Staging release evidence is missing or invalid.");
  }

  const evidence = parsed.data;
  if (
    evidence.projectRef !== projectRef ||
    evidence.treeSha !== commitTreeSha ||
    evidence.migration !== migration
  ) {
    throw new Error(
      "Staging release evidence does not match the approved production tree.",
    );
  }
  const ageMs = now.getTime() - new Date(evidence.capturedAtUtc).getTime();
  if (ageMs < 0 || ageMs > 24 * 60 * 60 * 1_000) {
    throw new Error("Staging release evidence must be less than 24 hours old.");
  }

  return {
    ...evidence,
    evidenceSha256: sha256(serialized),
  };
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
