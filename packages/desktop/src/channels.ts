// The names the Mac app's main process and the script it preloads into its window agree on. A file
// of its own with nothing imported: the preload is bundled whole into every load of the window.

/** the shell asks for the app's pointer on a point of one preview */
export const POINT_CHANNEL = "toyon:point";
