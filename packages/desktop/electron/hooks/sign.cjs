// How the app's files are signed. electron-builder gives every file in the bundle the app's own
// entitlements, or one file of "inherited" ones, and has no say per file. The bundle holds three
// kinds of program that need different answers under the hardened runtime: bun, which compiles
// JavaScript as it runs and loads other people's native add-ons; git, ripgrep and the terminal
// library, which need nothing; and Electron's own, which electron-builder already knows. So this
// stands in for its signing step, and adds one question in front of its answer for each file.

const { join } = require("node:path");
const { signAsync } = require("@electron/osx-sign");

const plist = (name) => join(__dirname, "..", "resources", `entitlements.${name}.plist`);

/** what this file is signed with, where electron-builder's own answer is not the right one */
function ours(file) {
  if (file.endsWith("/Contents/Resources/bin/bun")) return { entitlements: plist("bun"), hardenedRuntime: true };
  if (file.includes("/Contents/Resources/git/") || file.includes("/Contents/Resources/toyon/node_modules/")) {
    return { entitlements: plist("none"), hardenedRuntime: true };
  }
  // A build with no certificate: the app and its own framework have no team in common for the
  // hardened runtime to match them by, so Electron's programs are signed with that check off.
  if (process.env.TOYON_SIGN_ADHOC === "1") return { entitlements: plist("adhoc"), hardenedRuntime: true };
  return {};
}

module.exports = async function sign(options) {
  const theirs = options.optionsForFile;
  await signAsync({
    ...options,
    optionsForFile: (file) => ({ ...(theirs ? theirs(file) : {}), ...ours(file) }),
  });
};
