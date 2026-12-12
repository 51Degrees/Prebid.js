import { createHash } from 'crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';

/**
 * A store for the TDL Verify cache that keeps each copy as a file under a
 * directory the build ignores. Each address becomes one file, named by a hash of
 * the address so any address is a safe file name. A read that finds no file, or a
 * file that cannot be read, answers undefined, so the cache treats it as nothing
 * kept.
 *
 * @param {string} dir the directory copies are kept in
 * @returns {{get:function, set:function, delete:function}}
 */
export function fileStore(dir) {
  const fileFor = (key) => join(dir, `${createHash('sha256').update(key).digest('hex')}.json`);
  return {
    get(key) {
      try {
        return JSON.parse(readFileSync(fileFor(key), 'utf8'));
      } catch (e) {
        return undefined;
      }
    },
    set(key, value) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(fileFor(key), JSON.stringify(value));
    },
    delete(key) {
      try {
        unlinkSync(fileFor(key));
      } catch (e) {
        // Nothing to remove.
      }
    },
  };
}
