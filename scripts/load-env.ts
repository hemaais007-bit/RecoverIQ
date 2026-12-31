import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';

/**
 * Load a local .env file for Node scripts.
 *
 * - A missing file is normal (hosts often inject environment variables directly).
 * - Existing shell/environment variables are not overwritten by Node's loader.
 * - Permission or parsing errors from an existing file are not swallowed.
 */
export function loadLocalEnv(filePath: string = resolve(process.cwd(), '.env')): boolean {
  try {
    loadEnvFile(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return false;
    throw error;
  }
}
