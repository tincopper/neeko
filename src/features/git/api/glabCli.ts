import { isGlabAuthenticated, isGlabInstalled } from './gitApi';

export type GlabProbe =
  | { status: 'checking'; reason: string }
  | { status: 'ready'; reason: null }
  | { status: 'blocked'; reason: string };

export const GLAB_CHECKING_REASON = 'Checking GitLab CLI (glab)…';
export const GLAB_NOT_INSTALLED_REASON = 'GitLab CLI (glab) is not installed';
export const GLAB_NOT_LOGGED_IN_REASON =
  'GitLab CLI (glab) is not logged in (run: glab auth login)';
export const GLAB_INSTALL_CHECK_FAILED_REASON =
  'Cannot confirm whether GitLab CLI (glab) is installed';
export const GLAB_LOGIN_CHECK_FAILED_REASON = 'Cannot confirm GitLab CLI (glab) login status';

/** Official install page (upstream README#installation). Shown as a link, never auto-run. */
export const GLAB_INSTALL_URL = 'https://gitlab.com/gitlab-org/cli#installation';

/** Official docs. */
export const GLAB_DOCS_URL = 'https://gitlab.com/gitlab-org/cli';

/** The exact command a user must run themselves; Neeko never runs `glab auth login`. */
export const GLAB_LOGIN_COMMAND = 'glab auth login';

/**
 * Check the machine-level `glab` capability without listing repository data.
 *
 * Deliberately **not cached**: the Integrations page has a "Check again" action, and a cache
 * would make a freshly installed CLI keep reporting "not installed" until restart.
 */
export async function probeGlabCli(): Promise<Exclude<GlabProbe, { status: 'checking' }>> {
  let installed: boolean;
  try {
    installed = await isGlabInstalled();
  } catch {
    return { status: 'blocked', reason: GLAB_INSTALL_CHECK_FAILED_REASON };
  }
  if (!installed) return { status: 'blocked', reason: GLAB_NOT_INSTALLED_REASON };

  let authenticated: boolean;
  try {
    authenticated = await isGlabAuthenticated();
  } catch {
    return { status: 'blocked', reason: GLAB_LOGIN_CHECK_FAILED_REASON };
  }
  if (!authenticated) return { status: 'blocked', reason: GLAB_NOT_LOGGED_IN_REASON };

  return { status: 'ready', reason: null };
}
