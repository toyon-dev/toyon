// What the Mac app carries that the lockfile does not pin. bun, ripgrep and the terminal library
// are npm packages, and scripts/desktop-resources.ts checks them against bun.lock. git is not on
// npm: it comes from GitHub's own portable build, the one GitHub Desktop ships, and is pinned here
// by the checksum its release publishes beside each file.

export type Arch = "arm64" | "x64";

export const GIT = {
  version: "2.56.1",
  /** the dugite-native build of that version */
  build: "238326e",
  /** where the exact source is, which the app's notices point at (git is GPLv2) */
  source: "https://github.com/git/git/archive/refs/tags/v2.56.1.tar.gz",
  /** how that source was built into what the app carries */
  recipe: "https://github.com/desktop/dugite-native/tree/v2.56.1",
  assets: {
    arm64: {
      name: "dugite-native-v2.56.1-238326e-macOS-arm64.tar.gz",
      sha256: "a882ec6882416b57d212a22bac845ae27944f96cf73453a864f6a12c17863a79",
    },
    x64: {
      name: "dugite-native-v2.56.1-238326e-macOS-x64.tar.gz",
      sha256: "3fdb0c2f102fe0273d64b5d5fb77315c19f2b4648a154593723cb9ed98f2bc7d",
    },
  },
} as const;

export const gitUrl = (arch: Arch): string =>
  `https://github.com/desktop/dugite-native/releases/download/v${GIT.version}/${GIT.assets[arch].name}`;

/** the oldest macOS the app runs on, which every program inside it has to run on too */
export const MIN_MACOS = "13.0";
