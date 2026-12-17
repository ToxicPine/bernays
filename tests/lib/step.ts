/** Run dependent E2E steps in order and identify the failing step. */
export async function step(name: string, run: () => void | Promise<void>) {
  try {
    await run();
  } catch (cause) {
    throw new Error(name, { cause });
  }
}
