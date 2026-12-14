import { describe, expect, test, vi } from "vitest";

import { readSupabaseReleaseTreeFromGit } from "./git-release-tree.mjs";

const commitSha = "a".repeat(40);

describe("readSupabaseReleaseTreeFromGit", () => {
  test("reads config and migrations from the immutable commit without exposing secrets", async () => {
    const runCommand = vi.fn(
      (_command: string, args: string[], options: { environment: object }) => {
        expect(options.environment).not.toHaveProperty("SUPABASE_DB_PASSWORD");
        expect(options.environment).not.toHaveProperty("VERCEL_TOKEN");
        expect(options.environment).toHaveProperty(
          "GIT_NO_REPLACE_OBJECTS",
          "1",
        );
        if (args[0] === "ls-tree") {
          return {
            status: 0,
            stderr: "",
            stdout: [
              "config/release-allowed-signers",
              "supabase/config.toml",
              "supabase/migrations/20260101000000_first.sql",
              "supabase/migrations/20260202000000_second.sql",
            ].join("\n"),
          };
        }
        const path = args[1].split(":", 2)[1];
        return {
          status: 0,
          stderr: "",
          stdout:
            path === "supabase/config.toml"
              ? 'project_id = "approved"\n'
              : path === "config/release-allowed-signers"
                ? "roberto-release ssh-ed25519 trusted-key\n"
                : `-- ${path}\n`,
        };
      },
    );

    await expect(
      readSupabaseReleaseTreeFromGit({
        commitSha,
        environment: {
          PATH: "git-path",
          SUPABASE_DB_PASSWORD: "secret",
          VERCEL_TOKEN: "secret",
        },
        runCommand,
      }),
    ).resolves.toEqual({
      configToml: 'project_id = "approved"\n',
      migrations: [
        {
          contents: "-- supabase/migrations/20260101000000_first.sql\n",
          fileName: "20260101000000_first.sql",
        },
        {
          contents: "-- supabase/migrations/20260202000000_second.sql\n",
          fileName: "20260202000000_second.sql",
        },
      ],
      releaseAllowedSigners: "roberto-release ssh-ed25519 trusted-key\n",
    });
    expect(runCommand).toHaveBeenCalledWith(
      "git",
      expect.arrayContaining([commitSha]),
      expect.any(Object),
    );
  });
});
