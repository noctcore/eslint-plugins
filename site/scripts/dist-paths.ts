/**
 * Emitted files as the site names them: relative to dist/ and with `/`,
 * whatever separator the platform's paths use. check-build matches and prints
 * these, so a pattern written with `/` holds on Windows, where a walked path
 * reads `dist\rules\security\x\index.html`.
 */
import nodePath from 'node:path';

type PathModule = Pick<typeof nodePath, 'relative' | 'sep'>;

/** `<dist>/rules/security/x/index.html`, in either platform's form, as `rules/security/x/index.html`. */
export function distPath(dist: string, file: string, path: PathModule = nodePath): string {
  return path.relative(dist, file).split(path.sep).join('/');
}

const RULE_PAGE = /^rules\/[^/]+\/[^/]+\/index\.html$/;

/** Whether a dist path is a rule's page, `rules/<short>/<rule>/index.html`. */
export function isRulePage(path: string): boolean {
  return RULE_PAGE.test(path);
}
