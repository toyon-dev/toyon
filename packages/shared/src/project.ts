// Rules about a new project's name and source that the daemon and the shell must agree on: the
// picker offers a row, the form disables a button, and the daemon throws on the same input. Two
// copies of these rules would disagree the first time either changed.

/** The folder under home a first project goes in when there are no others to put it beside. The
 * shell offers `~/Projects` and the daemon makes this one missing parent, so the two must name it
 * the same way. */
export const PROJECTS_FOLDER = "Projects";

/** the folder most of this person's projects already live in, so a new one is offered beside them.
 * Derived rather than configured: there is no "projects directory" setting to get wrong, and no
 * assumption that anyone keeps them in ~/Projects. With no project yet there is nothing to follow,
 * and ~/Projects is offered because the daemon makes that one folder when it is not there. Here
 * because the shell offers it on the new-project page and the daemon names it on a piece that
 * starts a project, and the two must be the same folder. */
export function defaultParent(
  repos: ReadonlyArray<{ id: string; path: string }>,
  activeRepoId: string | null,
  home: string,
): string {
  const dirs = repos
    .map((r) => r.path.slice(0, r.path.lastIndexOf("/")))
    // A folder the home folder sits in is the machine's, not where this person keeps projects:
    // /Users, for someone whose home folder is itself a repository. Its other folders are other
    // people's homes, and a new project could not be made there anyway.
    .filter((dir) => dir && !holds(dir, home));
  const active = repos.find((r) => r.id === activeRepoId);
  const activeDir = active?.path.slice(0, active.path.lastIndexOf("/"));
  const counts = new Map<string, number>();
  for (const d of dirs) counts.set(d, (counts.get(d) ?? 0) + 1);
  let best = "";
  let bestCount = 0;
  for (const [dir, n] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    // ties go to the open project's own folder, then to whichever sorts first, so the answer is
    // stable rather than dependent on the order repos happened to be registered in
    const wins = n > bestCount || (n === bestCount && dir === activeDir);
    if (wins) {
      best = dir;
      bestCount = n;
    }
  }
  return best ? collapseHome(best, home) : `~/${PROJECTS_FOLDER}`;
}

/** `dir` is an ancestor of `home`, on a segment boundary; never so while the home is not known yet */
function holds(dir: string, home: string): boolean {
  return home !== "" && home.startsWith(`${dir}/`);
}

/** `/Users/k/Projects` as `~/Projects`, the way it would be typed back in. Only on a segment
 * boundary: `/Users/kshaya` is not inside `/Users/kshay`. */
export function collapseHome(abs: string, home: string): string {
  if (!home) return abs;
  return abs === home || abs.startsWith(`${home}/`) ? `~${abs.slice(home.length)}` : abs;
}

/** Control characters and DEL. `\s` does not cover them and a filesystem will happily take one, so
 * a name carrying one would render as something other than what it is everywhere it appeared.
 * Written as a code-point scan rather than a regex: the character class would need literal control
 * bytes in the source, which every editor and diff viewer renders differently. */
function hasControlChar(s: string): boolean {
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** A folder name that is safe to make, safe to pass to git, and not a surprise once it exists.
 * Returns the reason it is unusable, or null when it is fine. Unicode is allowed: a project named
 * `café` is ordinary, and the things worth refusing are structural rather than alphabetic. */
export function projectNameError(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "a project name is required";
  if (name.length > 100) return "that name is too long: keep it under 100 characters";
  if (name.includes("/") || name.includes("\\")) return "a project name cannot contain a slash";
  if (/\s/.test(name)) return "a project name cannot contain spaces";
  if (hasControlChar(name)) return "a project name cannot contain control characters";
  if (name === "." || name === "..") return `"${name}" is not a project name`;
  // a leading dash reads as a flag to git, and a leading dot hides the folder from the person who made it
  if (name.startsWith("-") || name.startsWith(".")) return "a project name cannot start with a dot or a dash";
  return null;
}

/** `https://`, `ssh://`, `git://` and the scp-like `git@host:owner/repo` form. A plain filesystem
 * path is deliberately not a URL here: the picker routes those down the path-completion branch, and
 * treating them as clone sources would make every typed folder look like a remote. */
const URL_FORM = /^(?:https?|ssh|git|file):\/\/\S+$/i;
const SCP_FORM = /^[\w.-]+@[\w.-]+:\S+$/;
/** `github.com/x/y` as a browser's address bar hands it over, scheme dropped: a dotted host, then
 * a path. A bare name has no dot and a path starts with `~`, `/` or `.`, so neither reads as one. */
const BARE_HOST_FORM = /^[\w-]+(?:\.[\w-]+)+\/\S+$/;

/** a clone source: where to clone from, the folder name to default to, and the branch to check
 * out when the URL was a page on one */
export type GitSource = { url: string; name: string; branch?: string };

/** the clone source a query names, or null if it names none */
export function gitUrl(raw: string): GitSource | null {
  const typed = raw.trim();
  const url = BARE_HOST_FORM.test(typed) ? `https://${typed}` : typed;
  if (!URL_FORM.test(url) && !SCP_FORM.test(url)) return null;
  const page = fromForgePage(url);
  const name = repoNameFrom(page?.url ?? url);
  if (!name || projectNameError(name)) return null;
  return page ? { url: page.url, name, ...(page.branch ? { branch: page.branch } : {}) } : { url, name };
}

/** what a forge's page path says past `owner/repo`: how many segments name the repository, and
 * the branch the page was on, if any */
type ForgeRead = { repo: string[]; branch?: string } | null;

/** Hosts whose page URLs people copy from the address bar in place of the clone URL: a file, a
 * branch, a pull request, the actions tab. Each is read back to the repository, and to the branch
 * when the page was on one. An unknown host is cloned as typed: a self-hosted forge's URL shape is
 * nobody's to guess here, and git says what it makes of it. */
const FORGES: Record<string, (segs: string[]) => ForgeRead> = {
  "github.com": (segs) => {
    if (segs.length < 2) return null;
    const [kind, ...rest] = segs.slice(2);
    // a branch may carry slashes, and the page people copy to mean "this branch" is its root, so
    // a tree URL is the branch whole; a folder under it reads as part of the name, and git says
    // so in its own words. A blob or commits page has a file path after the branch, so only its
    // first segment can be the branch, and a branch with a slash in it is the first segment of
    // itself: the default branch is what gets cloned then.
    const branch = kind === "tree" ? rest.join("/") : kind === "blob" || kind === "commits" ? rest[0] : undefined;
    return { repo: segs.slice(0, 2), branch };
  },
  "gitlab.com": (segs) => {
    // a group can hold subgroups, so the repository is every segment up to the `/-/` that
    // GitLab puts before a page's kind, and a URL with no `/-/` is the repository itself
    const cut = segs.indexOf("-");
    if (cut < 2) return segs.length >= 2 && cut < 0 ? { repo: segs } : null;
    const [kind, ...rest] = segs.slice(cut + 1);
    const branch = kind === "tree" ? rest.join("/") : kind === "blob" || kind === "commits" ? rest[0] : undefined;
    return { repo: segs.slice(0, cut), branch };
  },
  "codeberg.org": (segs) => {
    if (segs.length < 2) return null;
    // Gitea names what follows `src`: `src/branch/<name>/<path>`, `src/tag/...`, `src/commit/...`
    const [kind, what, ...rest] = segs.slice(2);
    const branch = kind === "src" && what === "branch" ? rest[0] : undefined;
    return { repo: segs.slice(0, 2), branch };
  },
  "bitbucket.org": (segs) => {
    if (segs.length < 2) return null;
    // `branch/<name>` is the branch's own page and may carry slashes; `src/<ref>/<path>` names a
    // branch or a commit first, and a commit is no branch to check out, so only the page is read
    const [kind, ...rest] = segs.slice(2);
    const branch = kind === "branch" ? rest.join("/") : undefined;
    return { repo: segs.slice(0, 2), branch };
  },
};

/**
 * The clone source a box of free text names, or null. Stricter than `gitUrl`, which the project
 * picker uses on a field that takes nothing but projects: here the same field takes a message,
 * and a link to any page is a thing people paste into one. So only what can be nothing else
 * reads as a repository: a page on a host that holds only repositories (with its owner and its
 * name both there), an address ending in `.git`, and the forms only git uses. Words around it
 * make it a message.
 */
export function repoAddress(text: string): GitSource | null {
  const typed = text.trim();
  if (!typed || /\s/.test(typed)) return null;
  const source = gitUrl(typed);
  if (!source) return null;
  const url = BARE_HOST_FORM.test(typed) ? `https://${typed}` : typed;
  if (SCP_FORM.test(url) || /^(?:ssh|git):\/\//i.test(url)) return source;
  if (/\.git\/?$/i.test(url.split(/[?#]/)[0] ?? "")) return source;
  return fromForgePage(url) ? source : null;
}

/** words that say nothing about what a thing is: the opening of a request, and the glue in it */
const FILLER = new Set(
  (
    "a an the for my our your that this to with i we want need would like build make create me us please of and " +
    "or which is it its can you some let lets simple small little new just really very so in on at as be have has"
  ).split(" "),
);

/** the longest a single word is kept in a name: a pasted token is not a name */
const WORD_MAX = 40;

/**
 * A folder name for a project that has only been described: the first two words of the message
 * that say what it is, lowercased and joined by a hyphen ("a recipe app for my family" is
 * `recipe-app`). Empty when the message has no such word. Letters and digits of any script count
 * as a word; the filler list is English, so another language keeps its first two words.
 */
export function projectNameFrom(message: string): string {
  const words = message.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words
    .filter((w) => !FILLER.has(w))
    .slice(0, 2)
    .map((w) => w.slice(0, WORD_MAX))
    .join("-");
}

/** the nth name to try for a project: the name itself, then `name-2`, `name-3` */
export function candidateName(base: string, n: number): string {
  return n <= 1 ? base : `${base}-${n}`;
}

/** an https URL on a known forge, read back to its repository and branch; null for anything else */
function fromForgePage(url: string): { url: string; branch?: string } | null {
  if (!/^https?:\/\//i.test(url)) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null; // not a URL the browser would have had in its bar; git gets it as typed
  }
  const read = FORGES[u.hostname.toLowerCase()]?.(u.pathname.split("/").filter(Boolean));
  if (!read) return null;
  const branch = read.branch ? decodeSegment(read.branch).replace(/\/+$/, "") : "";
  return { url: `${u.protocol}//${u.host}/${read.repo.join("/")}`, ...(branch ? { branch } : {}) };
}

function decodeSegment(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s; // a stray percent sign: the branch is read as written
  }
}

/** the last path segment, without `.git`: what `git clone` would have named the folder itself */
function repoNameFrom(url: string): string {
  // a fragment or query is never part of the repo name, and a trailing slash is a typo, not a segment
  const bare = url.split(/[?#]/)[0]?.replace(/\/+$/, "") ?? "";
  const afterHost = SCP_FORM.test(bare) ? (bare.split(":")[1] ?? "") : bare;
  const last = afterHost.split("/").pop() ?? "";
  return last.replace(/\.git$/i, "");
}
