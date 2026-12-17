// tests/lib/config.ts
// E2E test configuration

import { z } from "zod";

export const E2EConfigSchema = z.object({
  browserbaseApiKey: z.string().min(1),
  browserbaseProjectId: z.string().min(1),
  browserbaseContextId: z.string().min(1),
  databaseUrl: z.string().min(1),
  flyAppName: z.string().default("virtual-bernays"),
  testTimeout: z.number().default(120_000),
  browserTimeout: z.number().default(60_000),
});

export const LocalTestConfigSchema = z.object({
  headless: z.boolean().default(false),
  userDataDir: z.string().optional(),
});

export type LocalTestConfig = z.infer<typeof LocalTestConfigSchema>;

export type E2EConfig = z.infer<typeof E2EConfigSchema>;

const loadEnvFile = async (path: string): Promise<void> => {
  try {
    const content = await Bun.file(path).text();
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key && !Bun.env[key]) {
        Bun.env[key] = value;
      }
    }
  } catch {
    // .env doesn't exist
  }
};

// Map config fields to their env var names
const ENV_VAR_NAMES: Record<string, string> = {
  browserbaseApiKey: "BROWSERBASE_API_KEY",
  browserbaseProjectId: "BROWSERBASE_PROJECT_ID",
  browserbaseContextId: "BROWSERBASE_CONTEXT_ID",
  databaseUrl: "DATABASE_URL",
  flyAppName: "FLY_APP_NAME",
  testTimeout: "E2E_TEST_TIMEOUT",
  browserTimeout: "E2E_BROWSER_TIMEOUT",
  headless: "HEADLESS",
  userDataDir: "USER_DATA_DIR",
};

const loadEnvAndParse = async () => {
  const projectRoot = new URL("../..", import.meta.url).pathname;
  await loadEnvFile(`${projectRoot}/.env`);
  await loadEnvFile(`${projectRoot}/.env.test`);

  return E2EConfigSchema.safeParse({
    browserbaseApiKey: Bun.env.BROWSERBASE_API_KEY ?? "",
    browserbaseProjectId: Bun.env.BROWSERBASE_PROJECT_ID ?? "",
    browserbaseContextId: Bun.env.BROWSERBASE_CONTEXT_ID ?? "",
    databaseUrl: Bun.env.DATABASE_URL ?? "",
    flyAppName: Bun.env.FLY_APP_NAME ?? "virtual-bernays",
    testTimeout: parseInt(Bun.env.E2E_TEST_TIMEOUT ?? "120000", 10),
    browserTimeout: parseInt(
      Bun.env.E2E_BROWSER_TIMEOUT ?? "60000",
      10,
    ),
  });
};

/**
 * Load config, throwing if required values are missing.
 */
export const loadConfig = async (): Promise<E2EConfig> => {
  const result = await loadEnvAndParse();
  if (result.success) {
    return result.data;
  }

  // Check which required env vars are missing
  const requiredVars = [
    "BROWSERBASE_API_KEY",
    "BROWSERBASE_PROJECT_ID",
    "BROWSERBASE_CONTEXT_ID",
    "DATABASE_URL",
  ];

  const missing = requiredVars.filter((v) => !Bun.env[v]);

  if (missing.length > 0) {
    throw new Error(
      `E2E config missing required environment variables:\n` +
        missing.map((v) => `  - ${v}`).join("\n") +
        `\n\nSet these in your environment or in .env/.env.test files.`,
    );
  }

  // If all required vars are set but validation still failed, show Zod errors
  const errors = result.error.issues
    .map((i) => {
      const field = i.path[0] as string;
      const envVar = ENV_VAR_NAMES[field] ?? field;
      return `  - ${envVar}: ${i.message}`;
    })
    .join("\n");

  throw new Error(`E2E config validation failed:\n${errors}`);
};

/**
 * Load local test config, throwing if required values are missing.
 */
export const loadLocalTestConfig = async (): Promise<LocalTestConfig> => {
  const projectRoot = new URL("../..", import.meta.url).pathname;
  await loadEnvFile(`${projectRoot}/.env`);
  await loadEnvFile(`${projectRoot}/.env.test`);

  const result = LocalTestConfigSchema.safeParse({
    headless: Bun.env.HEADLESS === "true",
    userDataDir: Bun.env.USER_DATA_DIR || undefined,
  });

  if (result.success) {
    return result.data;
  }

  const errors = result.error.issues
    .map((i) => {
      const field = i.path[0] as string;
      const envVar = ENV_VAR_NAMES[field] ?? field;
      return `  - ${envVar}: ${i.message}`;
    })
    .join("\n");

  throw new Error(`Local Test Config Validation Error:\n${errors}`);
};

export const validateDatabase = async (url: string): Promise<void> => {
  const postgres = await import("postgres").then((m) => m.default);
  const sql = postgres(url, { max: 1 });
  try {
    await sql`SELECT 1`;
  } finally {
    await sql.end({ timeout: 5 });
  }
};

export const validateBrowserbase = async (
  apiKey: string,
  projectId: string,
): Promise<void> => {
  const res = await fetch(
    `https://www.browserbase.com/v1/projects/${projectId}`,
    { headers: { "X-BB-API-Key": apiKey } },
  );
  if (!res.ok) {
    throw new Error(`Browserbase API error: ${res.status}`);
  }
};
