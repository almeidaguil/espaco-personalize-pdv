import { describe, expect, it, vi } from "vitest";

import manifestFixture from "../config/remote-environments.json";
import {
  buildOverLimitExerciseSql,
  buildStockBalanceAuditSql,
  runStockBalanceVerificationCli,
  verifyStockBalances,
} from "./verify-stock-balances.mjs";

describe("stock balance verification", () => {
  it("rejects a project ref that differs from the environment manifest", async () => {
    await expect(
      verifyStockBalances({
        confirmation: "aaaaaaaaaaaaaaaaaaaa",
        environment: "staging",
        managementClient: createManagementClient(),
        manifest: manifestFixture,
      }),
    ).rejects.toThrow(/project ref/i);
  });

  it("fails closed when the management credential is absent", async () => {
    await expect(
      runStockBalanceVerificationCli(
        [
          "--environment",
          "staging",
          "--confirm-ref",
          manifestFixture.supabase.targets.staging.projectRef,
        ],
        {
          createManagementClient: vi.fn(),
          environment: { NODE_ENV: "test" },
          loadManifest: async () => manifestFixture as never,
          log: vi.fn(),
        },
      ),
    ).rejects.toThrow(/SUPABASE_ACCESS_TOKEN/);
  });

  it("refuses the mutating scale exercise in production", async () => {
    const managementClient = createManagementClient();

    await expect(
      verifyStockBalances({
        confirmation: manifestFixture.supabase.targets.production.projectRef,
        environment: "production",
        exerciseOverLimit: true,
        managementClient,
        manifest: manifestFixture,
      }),
    ).rejects.toThrow(/staging/i);
    expect(managementClient.runQuery).not.toHaveBeenCalled();
    expect(managementClient.runReadOnlyQuery).not.toHaveBeenCalled();
  });

  it("runs the staging scale exercise in one rolled-back transaction", async () => {
    const managementClient = createManagementClient();

    const report = await verifyStockBalances({
      confirmation: manifestFixture.supabase.targets.staging.projectRef,
      environment: "staging",
      exerciseOverLimit: true,
      managementClient,
      manifest: manifestFixture,
    });

    expect(report).toEqual({
      environment: "staging",
      mismatchCount: 0,
      movementCount: 1100,
      negativeBalanceCount: 0,
      projectedBalanceCount: 99,
      projectRef: manifestFixture.supabase.targets.staging.projectRef,
    });
    expect(managementClient.runQuery).toHaveBeenCalledOnce();
    const exercise = managementClient.runQuery.mock.calls[0]?.[1].query;
    expect(exercise).toMatch(/\bbegin\b/i);
    expect(exercise).toMatch(/generate_series\(1, 1000\)/i);
    expect(exercise).toMatch(/stock_balances/i);
    expect(exercise).toMatch(/\brollback\b/i);
    expect(exercise.trim().toLowerCase().endsWith("rollback;")).toBe(true);
  });

  it("uses one consistent aggregate audit and rejects divergences", async () => {
    const managementClient = createManagementClient({ mismatch_count: 2 });
    const log = vi.fn();

    await expect(
      verifyStockBalances({
        confirmation: manifestFixture.supabase.targets.production.projectRef,
        environment: "production",
        log,
        managementClient,
        manifest: manifestFixture,
      }),
    ).rejects.toThrow(/divergent/i);
    expect(managementClient.runQuery).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();

    const auditSql = buildStockBalanceAuditSql();
    expect(auditSql).toMatch(/full outer join/i);
    expect(auditSql).toMatch(/mismatch_count/i);
    expect(auditSql).toMatch(/negative_balance_count/i);
    expect(auditSql.match(/select/gi)?.length).toBeGreaterThan(1);
  });

  it("builds a staging exercise that cannot persist fixtures", () => {
    const sql = buildOverLimitExerciseSql();
    expect(sql).toMatch(/create temp table/i);
    expect(sql).toMatch(/raise exception/i);
    expect(sql.trim().toLowerCase().endsWith("rollback;")).toBe(true);
  });
});

function createManagementClient(overrides: Record<string, number> = {}) {
  return {
    runQuery: vi.fn(async (projectRef: string, request: { query: string }) => {
      void projectRef;
      void request;
      return [];
    }),
    runReadOnlyQuery: vi.fn(async (projectRef: string) => {
      void projectRef;
      return [
        {
          mismatch_count: 0,
          movement_count: 1100,
          negative_balance_count: 0,
          projected_balance_count: 99,
          ...overrides,
        },
      ];
    }),
  };
}
