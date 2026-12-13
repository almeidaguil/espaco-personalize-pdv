import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  loadRemoteEnvironmentManifest,
  resolveRemoteTarget,
  validateRemoteOperation,
} from "./remote-environment-policy.mjs";
import { createSupabaseManagementClient } from "./supabase-management-client.mjs";

export async function verifyStockBalances({
  confirmation,
  environment,
  exerciseOverLimit = false,
  log = () => {},
  managementClient,
  manifest,
}) {
  if (!["staging", "production"].includes(environment)) {
    throw new Error(
      "Stock balance verification requires staging or production.",
    );
  }

  const target = resolveRemoteTarget(manifest, {
    environment,
    provider: "supabase",
  });
  if (!target.projectRef || confirmation !== target.projectRef) {
    throw new Error(`The confirmed ${environment} project ref is divergent.`);
  }

  validateRemoteOperation({
    environment,
    execute: false,
    manifest,
    operation: "read",
    provider: "supabase",
    target: toPolicyTarget(target),
  });

  if (exerciseOverLimit) {
    if (environment !== "staging") {
      throw new Error("The over-limit exercise is allowed only in staging.");
    }
    validateRemoteOperation({
      confirmation,
      environment,
      execute: true,
      manifest,
      operation: "mutate",
      provider: "supabase",
      target: toPolicyTarget(target),
    });
    await managementClient.runQuery(target.projectRef, {
      query: buildOverLimitExerciseSql(),
    });
  }

  const response = await managementClient.runReadOnlyQuery(target.projectRef, {
    query: buildStockBalanceAuditSql(),
  });
  const row = queryRows(response)?.[0];
  const report = {
    environment,
    mismatchCount: readCount(row, "mismatch_count"),
    movementCount: readCount(row, "movement_count"),
    negativeBalanceCount: readCount(row, "negative_balance_count"),
    projectedBalanceCount: readCount(row, "projected_balance_count"),
    projectRef: target.projectRef,
  };

  if (report.mismatchCount !== 0) {
    throw new Error("Stock balance projection is divergent.");
  }
  if (report.negativeBalanceCount !== 0) {
    throw new Error("Negative authoritative stock balances were found.");
  }

  log(report);
  return report;
}

export function buildStockBalanceAuditSql() {
  return `
    with movement_aggregate as (
      select
        product_id,
        sum(quantity_change)::bigint as quantity_on_hand
      from public.stock_movements
      group by product_id
    ), balance_comparison as (
      select
        movement_aggregate.product_id as aggregate_product_id,
        stock_balances.product_id as projected_product_id,
        movement_aggregate.quantity_on_hand as aggregate_quantity,
        stock_balances.quantity_on_hand as projected_quantity
      from movement_aggregate
      full outer join public.stock_balances
        on stock_balances.product_id = movement_aggregate.product_id
    )
    select
      (select count(*)::bigint from public.stock_movements) as movement_count,
      (select count(*)::bigint from public.stock_balances) as projected_balance_count,
      count(*) filter (
        where aggregate_product_id is null
          or projected_product_id is null
          or aggregate_quantity is distinct from projected_quantity
      )::bigint as mismatch_count,
      count(*) filter (
        where aggregate_quantity < 0
      )::bigint as negative_balance_count
    from balance_comparison
  `;
}

export function buildOverLimitExerciseSql() {
  return `
    begin;
    set local statement_timeout = '30s';

    create temp table stock_balance_scale_target on commit drop as
    select gen_random_uuid() as product_id;

    insert into public.products (id, name, price_in_cents)
    select product_id, 'Stock balance scale verification', 100
    from stock_balance_scale_target;

    insert into public.stock_movements (
      id,
      product_id,
      type,
      quantity_change,
      created_at
    )
    select
      gen_random_uuid(),
      product_id,
      'initial_adjustment'::public.stock_movement_type,
      2000,
      '2020-01-01T00:00:00Z'::timestamptz
    from stock_balance_scale_target;

    insert into public.stock_movements (
      id,
      product_id,
      type,
      quantity_change,
      created_at
    )
    select
      gen_random_uuid(),
      stock_balance_scale_target.product_id,
      'manual_adjustment'::public.stock_movement_type,
      -1,
      '2021-01-01T00:00:00Z'::timestamptz + (series || ' seconds')::interval
    from stock_balance_scale_target
    cross join generate_series(1, 1000) as series;

    do $verification$
    declare
      v_balance bigint;
      v_movement_count bigint;
    begin
      select stock_balances.quantity_on_hand
      into v_balance
      from public.stock_balances
      join stock_balance_scale_target
        on stock_balance_scale_target.product_id = stock_balances.product_id;

      select count(*)
      into v_movement_count
      from public.stock_movements
      join stock_balance_scale_target
        on stock_balance_scale_target.product_id = stock_movements.product_id;

      if v_balance is distinct from 1000 or v_movement_count <> 1001 then
        raise exception 'Stock balance scale verification failed.';
      end if;
    end
    $verification$;

    rollback;
  `;
}

export async function runStockBalanceVerificationCli(
  argv = process.argv.slice(2),
  {
    createManagementClient = createSupabaseManagementClient,
    environment: processEnvironment = process.env,
    loadManifest = () =>
      loadRemoteEnvironmentManifest(resolve("config/remote-environments.json")),
    log = console.log,
  } = {},
) {
  if (argv.includes("--help")) {
    log(
      "Uso: npm run ops:verify-stock-balances -- --environment <staging|production> --confirm-ref <ref> [--exercise-over-limit]",
    );
    return;
  }

  const options = parseOptions(argv);
  if (!processEnvironment.SUPABASE_ACCESS_TOKEN?.trim()) {
    throw new Error("SUPABASE_ACCESS_TOKEN is required.");
  }
  const manifest = await loadManifest();
  const managementClient = createManagementClient({
    accessToken: processEnvironment.SUPABASE_ACCESS_TOKEN,
  });
  return verifyStockBalances({
    confirmation: options.confirmation,
    environment: options.environment,
    exerciseOverLimit: options.exerciseOverLimit,
    log: (report) => log(JSON.stringify(report, null, 2)),
    managementClient,
    manifest,
  });
}

function parseOptions(argv) {
  const allowed = new Set([
    "--confirm-ref",
    "--environment",
    "--exercise-over-limit",
  ]);
  for (const argument of argv) {
    if (argument.startsWith("--") && !allowed.has(argument)) {
      throw new Error(`Unsupported option: ${argument}.`);
    }
  }
  const environment = readRequiredOption(argv, "--environment");
  const confirmation = readRequiredOption(argv, "--confirm-ref");
  return {
    confirmation,
    environment,
    exerciseOverLimit: argv.includes("--exercise-over-limit"),
  };
}

function readRequiredOption(argv, name) {
  const indexes = argv
    .map((argument, index) => (argument === name ? index : -1))
    .filter((index) => index >= 0);
  if (indexes.length !== 1) throw new Error(`${name} must be provided once.`);
  const value = argv[indexes[0] + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value.`);
  }
  return value;
}

function queryRows(response) {
  return Array.isArray(response) ? response : response?.result;
}

function readCount(row, field) {
  const value = Number(row?.[field]);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Stock balance audit returned an invalid aggregate.");
  }
  return value;
}

function toPolicyTarget(target) {
  return {
    hostname: target.hostname,
    name: target.name,
    organizationId: target.organizationId,
    projectRef: target.projectRef,
  };
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  runStockBalanceVerificationCli().catch((error) => {
    console.error(
      error instanceof Error
        ? error.message
        : "Stock balance verification failed.",
    );
    process.exitCode = 1;
  });
}
