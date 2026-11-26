import { isGhAuthenticated, isGhInstalled } from './gitApi';

export type GithubCliProbe =
  | { status: 'checking'; reason: string }
  | { status: 'ready'; reason: null }
  | { status: 'blocked'; reason: string };

export const GITHUB_CLI_CHECKING_REASON = 'Checking GitHub CLI (gh)…';
export const GITHUB_CLI_NOT_INSTALLED_REASON = 'GitHub CLI (gh) is not installed';
export const GITHUB_CLI_NOT_LOGGED_IN_REASON =
  'GitHub CLI (gh) is not logged in (run: gh auth login)';
export const GITHUB_CLI_INSTALL_CHECK_FAILED_REASON =
  'Cannot confirm whether GitHub CLI (gh) is installed';
export const GITHUB_CLI_LOGIN_CHECK_FAILED_REASON = 'Cannot confirm GitHub CLI (gh) login status';

/** Official install page. Shown as a link when `gh` is missing — never auto-run. */
export const GITHUB_CLI_INSTALL_URL = 'https://cli.github.com/';

/** Official docs (auth + usage). */
export const GITHUB_CLI_DOCS_URL = 'https://cli.github.com/manual/';

/** The exact command a user must run themselves; Neeko never runs `gh auth login`. */
export const GITHUB_CLI_LOGIN_COMMAND = 'gh auth login';

/** Check the machine-level gh capability without listing repository data. */
export async function probeGithubCli(): Promise<Exclude<GithubCliProbe, { status: 'checking' }>> {
  let installed: boolean;
  try {
    installed = await isGhInstalled();
  } catch {
    return { status: 'blocked', reason: GITHUB_CLI_INSTALL_CHECK_FAILED_REASON };
  }
  if (!installed) return { status: 'blocked', reason: GITHUB_CLI_NOT_INSTALLED_REASON };

  let authenticated: boolean;
  try {
    authenticated = await isGhAuthenticated();
  } catch {
    return { status: 'blocked', reason: GITHUB_CLI_LOGIN_CHECK_FAILED_REASON };
  }
  if (!authenticated) return { status: 'blocked', reason: GITHUB_CLI_NOT_LOGGED_IN_REASON };

  return { status: 'ready', reason: null };
}
