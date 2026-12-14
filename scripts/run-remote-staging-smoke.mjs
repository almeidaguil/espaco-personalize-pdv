import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  loadRemoteEnvironmentManifest,
  parseRemoteEnvironmentManifest,
  resolveRemoteTarget,
  validateRemoteOperation,
} from "./remote-environment-policy.mjs";
import { resolveRemoteStagingSmokeEnvironment } from "./remote-staging-smoke-environment.mjs";
import { runCliCommand } from "./run-cli-command.mjs";
import { createVercelManagementClient } from "./vercel-management-client.mjs";

const commitShaPattern = /^[a-f0-9]{40}$/;
const deploymentIdPattern = /^dpl_[A-Za-z0-9]+$/;

/**
 * @param {{
 *   args?: string[],
 *   environment: any,
 *   manifest: any,
 *   protectionClient?: any,
 *   runCommand?: (command: string, args: string[], options: { environment: any, timeoutMs: number }) => { status: number, stderr: string, stdout: string },
 *   secretGenerator?: () => string,
 * }} parameters
 */
export async function runManagedRemoteStagingSmoke({
  args = [],
  environment,
  manifest,
  protectionClient,
  runCommand = runCliCommand,
  secretGenerator = () => randomBytes(16).toString("hex"),
}) {
  const parsedManifest = parseRemoteEnvironmentManifest(manifest);
  const target = resolveRemoteTarget(parsedManifest, {
    environment: "staging",
    provider: "vercel",
  });
  const options = parseArguments(args);
  if (!options.execute) {
    return {
      mode: "dry-run",
      nextAction: `rerun with --execute --confirm-project ${target.projectId}`,
      projectId: target.projectId,
    };
  }
  validateRemoteOperation({
    confirmation: options.confirmation,
    environment: "staging",
    execute: true,
    manifest: parsedManifest,
    operation: "mutate",
    provider: "vercel",
    target: {
      orgId: target.orgId,
      projectId: target.projectId,
      projectName: target.projectName,
    },
  });
  const smokeEnvironmentBase = { ...environment };
  delete smokeEnvironmentBase.VERCEL_AUTOMATION_BYPASS_SECRET;
  delete smokeEnvironmentBase.VERCEL_TOKEN;
  delete smokeEnvironmentBase.STAGING_SMOKE_DEPLOYMENT_URL;
  if (options.deploymentUrl) {
    smokeEnvironmentBase.E2E_BASE_URL = options.deploymentUrl;
    smokeEnvironmentBase.STAGING_SMOKE_DEPLOYMENT_URL = options.deploymentUrl;
  }

  resolveRemoteStagingSmokeEnvironment(
    {
      ...smokeEnvironmentBase,
      VERCEL_AUTOMATION_BYPASS_SECRET: "preflight-placeholder",
    },
    parsedManifest,
    { expectedBaseUrl: options.deploymentUrl },
  );

  const client =
    protectionClient ??
    createVercelManagementClient({ authToken: environment.VERCEL_TOKEN });
  if (options.deploymentId) {
    const deployment = await client.getDeployment(
      options.deploymentId,
      target.orgId,
    );
    assertSmokeDeployment(deployment, options, target);
  }
  const readProtection = () =>
    client.getProject(target.projectId, target.orgId);
  const initialProtection = await readProtection();
  assertVercelAuthentication(initialProtection);
  if (Object.keys(initialProtection?.protectionBypass ?? {}).length !== 0) {
    throw new Error("A Vercel automation bypass is already active.");
  }

  const bypassSecret = secretGenerator();
  if (!/^[A-Za-z0-9]{32}$/.test(bypassSecret ?? "")) {
    throw new Error("Unable to generate a temporary Vercel bypass.");
  }
  let operationFailure;
  let cleanupFailure;
  let bypassAttempted = false;

  try {
    bypassAttempted = true;
    await client.createAutomationBypass({
      orgId: target.orgId,
      projectId: target.projectId,
      secret: bypassSecret,
    });
    let createdProtection;
    try {
      createdProtection = await readProtection();
    } catch {
      throw new Error("Unable to inspect the created Vercel bypass.");
    }
    assertVercelAuthentication(createdProtection);
    assertExpectedBypass(createdProtection?.protectionBypass, bypassSecret);

    const smokeEnvironment = {
      ...smokeEnvironmentBase,
      VERCEL_AUTOMATION_BYPASS_SECRET: bypassSecret,
    };
    resolveRemoteStagingSmokeEnvironment(smokeEnvironment, parsedManifest, {
      expectedBaseUrl: options.deploymentUrl,
    });
    const smoke = runCommand(
      process.execPath,
      [
        "node_modules/@playwright/test/cli.js",
        "test",
        "--config",
        "playwright.remote-staging.config.ts",
      ],
      { environment: smokeEnvironment, timeoutMs: 450_000 },
    );
    if (smoke.status !== 0) {
      throw new Error("Remote staging smoke failed.");
    }
  } catch (error) {
    operationFailure = error;
  } finally {
    if (bypassAttempted) {
      try {
        await client.revokeAutomationBypass({
          orgId: target.orgId,
          projectId: target.projectId,
          secret: bypassSecret,
        });
      } catch {
        cleanupFailure = new Error(
          "The temporary Vercel bypass could not be removed.",
        );
      }
    }

    try {
      const finalProtection = await readProtection();
      assertVercelAuthentication(finalProtection);
      if (Object.keys(finalProtection?.protectionBypass ?? {}).length !== 0) {
        cleanupFailure = new Error(
          "Vercel protection cleanup left an active bypass.",
        );
      } else {
        cleanupFailure = undefined;
      }
    } catch {
      cleanupFailure = new Error("Unable to verify Vercel protection cleanup.");
    }
  }

  if (cleanupFailure && operationFailure) {
    throw new AggregateError(
      [operationFailure, cleanupFailure],
      `Remote staging smoke did not complete: ${cleanupFailure.message}`,
    );
  }
  if (cleanupFailure) throw cleanupFailure;
  if (operationFailure) throw operationFailure;
  return {
    bypassesAfter: 0,
    ...(options.deploymentId
      ? {
          commitSha: options.commitSha,
          deploymentId: options.deploymentId,
          deploymentUrl: options.deploymentUrl,
          sourceRef: options.sourceRef,
        }
      : {}),
    smokeStatus: "passed",
  };
}

function assertSmokeDeployment(deployment, options, target) {
  const deploymentId = deployment?.uid ?? deployment?.id;
  const deploymentUrl = deployment?.url?.startsWith("http")
    ? deployment.url
    : `https://${deployment?.url}`;
  if (
    deploymentId !== options.deploymentId ||
    deployment?.name !== target.projectName ||
    deployment?.readyState !== "READY" ||
    deploymentUrl !== options.deploymentUrl ||
    deployment?.gitSource?.sha !== options.commitSha ||
    deployment?.gitSource?.ref !== options.commitSha ||
    deployment?.gitSource?.repoId !== target.repositoryId ||
    deployment?.meta?.roberto_environment !== "staging" ||
    deployment?.meta?.roberto_source_ref !== options.sourceRef ||
    deployment?.meta?.roberto_commit_sha !== options.commitSha
  ) {
    throw new Error("Remote smoke deployment identity is divergent.");
  }
}

function assertExpectedBypass(protectionBypass = {}, expectedSecret) {
  const entries = Object.entries(protectionBypass);
  if (
    entries.length !== 1 ||
    entries[0][0] !== expectedSecret ||
    entries[0][1]?.scope !== "automation-bypass"
  ) {
    throw new Error("Vercel did not return exactly one temporary bypass.");
  }
}

function assertVercelAuthentication(project) {
  if (project?.ssoProtection?.deploymentType !== "all_except_custom_domains") {
    throw new Error("Vercel Authentication must remain active during smoke.");
  }
}

function parseArguments(args) {
  const confirmationIndex = args.indexOf("--confirm-project");
  const deploymentId = readOption(args, "--deployment-id");
  const deploymentUrl = readOption(args, "--deployment-url");
  const sourceRef = readOption(args, "--source-ref");
  const commitSha = readOption(args, "--commit-sha");
  const identityValues = [deploymentId, deploymentUrl, sourceRef, commitSha];
  if (identityValues.some(Boolean) && identityValues.some((value) => !value)) {
    throw new Error("Remote smoke deployment identity must be complete.");
  }
  if (
    deploymentId &&
    (!deploymentIdPattern.test(deploymentId) ||
      !commitShaPattern.test(commitSha) ||
      sourceRef !== "develop" ||
      !isHttpsVercelUrl(deploymentUrl))
  ) {
    throw new Error("Remote smoke deployment identity is invalid.");
  }
  return {
    commitSha,
    confirmation:
      confirmationIndex === -1 ? undefined : args[confirmationIndex + 1],
    deploymentId,
    deploymentUrl,
    execute: args.includes("--execute"),
    sourceRef,
  };
}

function readOption(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function isHttpsVercelUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(".vercel.app") &&
      url.href === new URL("/", url).href
    );
  } catch {
    return false;
  }
}

async function runCli() {
  const manifest = await loadRemoteEnvironmentManifest(
    resolve("config/remote-environments.json"),
  );
  const result = await runManagedRemoteStagingSmoke({
    args: process.argv.slice(2),
    environment: process.env,
    manifest,
  });
  console.log(JSON.stringify(result));
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  runCli().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Remote staging smoke failed.",
    );
    process.exitCode = 1;
  });
}
