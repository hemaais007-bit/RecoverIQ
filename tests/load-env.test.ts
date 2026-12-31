import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { loadLocalEnv } from '../scripts/load-env.ts';

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'recoveriq-env-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('local .env loader for Node scripts', () => {
  it('returns false without throwing when .env is missing', () => {
    withTempDir((dir) => {
      assert.equal(loadLocalEnv(join(dir, '.env')), false);
    });
  });

  it('loads values from an existing .env file', () => {
    withTempDir((dir) => {
      const envPath = join(dir, '.env');
      writeFileSync(envPath, 'RECOVERIQ_TEST_FILE_ONLY=from-file\nRECOVERIQ_TEST_BOTH=from-file\n', 'utf8');
      const previousFileOnly = process.env.RECOVERIQ_TEST_FILE_ONLY;
      const previousBoth = process.env.RECOVERIQ_TEST_BOTH;
      try {
        delete process.env.RECOVERIQ_TEST_FILE_ONLY;
        process.env.RECOVERIQ_TEST_BOTH = 'from-shell';
        assert.equal(loadLocalEnv(envPath), true);
        assert.equal(process.env.RECOVERIQ_TEST_FILE_ONLY, 'from-file');
        assert.equal(process.env.RECOVERIQ_TEST_BOTH, 'from-shell');
      } finally {
        if (previousFileOnly === undefined) delete process.env.RECOVERIQ_TEST_FILE_ONLY;
        else process.env.RECOVERIQ_TEST_FILE_ONLY = previousFileOnly;
        if (previousBoth === undefined) delete process.env.RECOVERIQ_TEST_BOTH;
        else process.env.RECOVERIQ_TEST_BOTH = previousBoth;
      }
    });
  });

  it('does not swallow unrelated errors such as a path that is a directory', () => {
    withTempDir((dir) => {
      const badPath = join(dir, 'not-a-file');
      mkdirSync(badPath);
      assert.throws(() => loadLocalEnv(badPath));
    });
  });
});
