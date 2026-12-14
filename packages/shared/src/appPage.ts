// What the Mac app and the shell say to each other about pages. A browser shows its own page in
// a frame whose page did not load, and keeps a popup in the profile the frame is signed in to. The
// app's window has neither: it tells the shell when a frame went blank, and it shows a page in a
// window of its own when the shell or a preview asks for a popup.

/** the event the Mac app sends into the shell: `detail` is an `AppPageNote` */
export const APP_PAGE_EVENT = "toyon:page";

export type AppPageNote =
  /** A frame of the shell's went to a page that did not load, so the frame is blank. `home` is
   * the origin the frame was first opened at, which is how the shell knows which of its frames it
   * is. `refused`: the page answered and does not let another page frame it. */
  | { t: "lost"; home: string; url: string; refused: boolean }
  /** that frame has a page on it again */
  | { t: "found"; home: string }
  /** a window the app showed a page in was closed */
  | { t: "window-closed" };

/** What the shell opens a page with to have the Mac app show it in a window. The app keeps a
 * popup and sends every other new page to the browser. The page is someone else's, so it gets no
 * handle on the shell and is not told its address. */
export const APP_WINDOW_FEATURES = "popup,noopener,noreferrer,width=1100,height=800";
