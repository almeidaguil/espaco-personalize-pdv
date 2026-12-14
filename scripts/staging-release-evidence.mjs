import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

const stagingReleaseEvidenceSchema = z
  .object({
    capturedAtUtc: z.iso.datetime(),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/),
    deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    deploymentReady: z.literal(true),
    deploymentUrl: z.string().url(),
    environment: z.literal("staging"),
    migration: z.string().regex(/^\d{14}_.+\.sql$/),
    migrationRecorded: z.literal(true),
    projectRef: z.string().regex(/^[a-z]{20}$/),
    remoteSmoke: z
      .object({
        bypassesAfter: z.literal(0),
        commitSha: z.string().regex(/^[a-f0-9]{40}$/),
        deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
        deploymentUrl: z
          .string()
          .url()
          .refine((value) => new URL(value).hostname.endsWith(".vercel.app")),
        scenario: z.literal("stock-balance-over-1000"),
        sourceRef: z.literal("develop"),
        status: z.literal("passed"),
      })
      .strict(),
    schemaVersion: z.literal(1),
    sourceRef: z.literal("develop"),
    stockAudit: z
      .object({
        exerciseOverLimit: z.literal(true),
        mismatchCount: z.literal(0),
        movementCount: z.number().int().nonnegative(),
        negativeBalanceCount: z.literal(0),
        projectedBalanceCount: z.number().int().nonnegative(),
        status: z.literal("passed"),
      })
      .strict(),
    treeSha: z.string().regex(/^[a-f0-9]{40}$/),
  })
  .strict();

export async function writeStagingReleaseEvidence({
  evidence,
  filePath,
  signEvidence,
}) {
  if (typeof signEvidence !== "function") {
    throw new Error("A staging evidence signer is required.");
  }
  const parsed = stagingReleaseEvidenceSchema.parse(evidence);
  const serialized = `${JSON.stringify(parsed, null, 2)}\n`;
  await writeFile(filePath, serialized, { encoding: "utf8", flag: "wx" });
  try {
    await signEvidence({ filePath, serialized });
    const signature = await lstat(`${filePath}.sig`).catch(() => undefined);
    if (!signature?.isFile() || signature.isSymbolicLink()) {
      throw new Error("Staging release evidence signature is missing.");
    }
  } catch (error) {
    await rm(filePath, { force: true });
    await rm(`${filePath}.sig`, { force: true });
    throw error;
  }
  return {
    ...parsed,
    evidenceSha256: sha256(serialized),
  };
}

export async function readAndValidateStagingReleaseEvidence({
  allowedSigners,
  commitTreeSha,
  filePath,
  migration,
  now,
  projectRef,
  verifySignature,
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
  if (!allowedSigners?.trim() || typeof verifySignature !== "function") {
    throw new Error(
      "Trusted staging release signature verification is required.",
    );
  }
  await verifySignature({ allowedSigners, filePath, serialized });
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
    evidence.migration !== migration ||
    evidence.remoteSmoke.commitSha !== evidence.commitSha ||
    evidence.remoteSmoke.deploymentId !== evidence.deploymentId ||
    evidence.remoteSmoke.deploymentUrl !== evidence.deploymentUrl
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

export async function signStagingReleaseEvidence({
  environment,
  filePath,
  runCommand,
}) {
  const gitEnvironment = cleanSigningEnvironment(environment);
  const signingKey = runCommand("git", ["config", "--get", "user.signingkey"], {
    environment: gitEnvironment,
  });
  if (signingKey.status !== 0 || !signingKey.stdout.trim()) {
    throw new Error("Unable to resolve the release signing key.");
  }
  const signed = runCommand(
    "ssh-keygen",
    [
      "-Y",
      "sign",
      "-f",
      signingKey.stdout.trim(),
      "-n",
      "roberto-release",
      filePath,
    ],
    { environment: gitEnvironment },
  );
  if (signed.status !== 0) {
    throw new Error("Unable to sign the staging release evidence.");
  }
}

export async function verifyStagingReleaseEvidenceSignature({
  allowedSigners,
  environment,
  filePath,
  runCommand,
  serialized,
  tempRoot = () => mkdtemp(join(tmpdir(), "pdv-release-signers-")),
}) {
  const signature = await lstat(`${filePath}.sig`).catch(() => undefined);
  if (!signature?.isFile() || signature.isSymbolicLink()) {
    throw new Error(
      "Staging release evidence signature is missing or invalid.",
    );
  }
  const root = await tempRoot();
  try {
    const allowedSignersPath = join(root, "allowed-signers");
    await writeFile(allowedSignersPath, allowedSigners, "utf8");
    const verified = runCommand(
      "ssh-keygen",
      [
        "-Y",
        "verify",
        "-f",
        allowedSignersPath,
        "-I",
        "roberto-release",
        "-n",
        "roberto-release",
        "-s",
        `${filePath}.sig`,
      ],
      {
        environment: cleanSigningEnvironment(environment),
        input: serialized,
      },
    );
    if (verified.status !== 0) {
      throw new Error("Staging release evidence signature is not trusted.");
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function cleanSigningEnvironment(environment) {
  const result = { ...environment };
  for (const name of [
    "SUPABASE_ACCESS_TOKEN",
    "SUPABASE_DB_PASSWORD",
    "SUPABASE_SECRET_KEY",
    "VERCEL_OIDC_TOKEN",
    "VERCEL_TOKEN",
  ]) {
    delete result[name];
  }
  return result;
}
