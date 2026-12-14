const commitShaPattern = /^[a-f0-9]{40}$/;
const migrationPathPattern = /^supabase\/migrations\/(\d{14}_.+\.sql)$/;

export async function readSupabaseReleaseTreeFromGit({
  commitSha,
  environment,
  runCommand,
}) {
  if (!commitShaPattern.test(commitSha ?? "")) {
    throw new Error("An exact release commit SHA is required.");
  }

  const gitEnvironment = cleanGitEnvironment(environment);
  const listing = runCommand(
    "git",
    [
      "ls-tree",
      "-r",
      "--name-only",
      commitSha,
      "--",
      "config/release-allowed-signers",
      "supabase/config.toml",
      "supabase/migrations",
    ],
    { environment: gitEnvironment },
  );
  assertGitCommand(listing, "Unable to read the approved release tree.");

  const paths = listing.stdout
    .split(/\r?\n/)
    .map((path) => path.trim())
    .filter(Boolean);
  if (!paths.includes("supabase/config.toml")) {
    throw new Error("The approved release tree has no Supabase config.");
  }
  if (!paths.includes("config/release-allowed-signers")) {
    throw new Error("The approved release tree has no trusted release signer.");
  }

  const migrationPaths = paths
    .filter((path) => migrationPathPattern.test(path))
    .sort();
  if (migrationPaths.length === 0) {
    throw new Error("The approved release tree has no migrations.");
  }

  const configToml = readGitBlob({
    commitSha,
    environment: gitEnvironment,
    path: "supabase/config.toml",
    runCommand,
  });
  const releaseAllowedSigners = readGitBlob({
    commitSha,
    environment: gitEnvironment,
    path: "config/release-allowed-signers",
    runCommand,
  });
  const migrations = migrationPaths.map((path) => ({
    contents: readGitBlob({
      commitSha,
      environment: gitEnvironment,
      path,
      runCommand,
    }),
    fileName: path.match(migrationPathPattern)[1],
  }));

  return { configToml, migrations, releaseAllowedSigners };
}

function readGitBlob({ commitSha, environment, path, runCommand }) {
  const result = runCommand("git", ["show", `${commitSha}:${path}`], {
    environment,
  });
  assertGitCommand(result, `Unable to read ${path} from the release commit.`);
  return result.stdout;
}

function assertGitCommand(result, message) {
  if (result.status !== 0) throw new Error(message);
}

export function cleanGitEnvironment(environment) {
  const result = { ...environment, GIT_NO_REPLACE_OBJECTS: "1" };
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
