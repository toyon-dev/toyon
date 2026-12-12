// Runs once the bundle is laid out and before it is signed. Electron's own distribution carries
// a demo app beside the real one's archive; the bundle never loads it (the app loads only its
// own archive), so it is 100 KB of someone else's code with no reason to be signed into Toyon.

const { rmSync } = require("node:fs");
const { join } = require("node:path");

module.exports = async function afterPack(context) {
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  rmSync(join(app, "Contents", "Resources", "default_app.asar"), { force: true });
};
