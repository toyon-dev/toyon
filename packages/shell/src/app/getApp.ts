// The way from a browser tab to the Mac app. A tab on the Mac that Toyon runs on, with no app
// installed there, is offered the app: the tab is the whole of Toyon for someone who installed
// with npm, and nothing else on that Mac says there is an app to have. The daemon says whether
// one is installed, since a page cannot see that.

/** where the offer leads: the site's install section, which has the download */
export const GET_APP_URL = "https://toyon.dev/#install";

export function getAppDue(at: {
  /** this page is the Mac app's own window */
  inMacApp: boolean;
  /** the Mac app on the machine that served the page: installed, not, or not a Mac at all */
  macApp: boolean | null;
  /** the page is open on that machine, and not on a phone or another computer reaching it */
  onDaemonMachine: boolean;
}): boolean {
  return !at.inMacApp && at.macApp === false && at.onDaemonMachine;
}
