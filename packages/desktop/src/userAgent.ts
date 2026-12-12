import { APP_UA_TOKEN } from "@toyon/shared";

/** The user agent the Mac app's pages are given. Electron's default names Electron and the app
 * between the engine and Safari tokens, and a site that sees either serves it as something other
 * than a browser, so both come out. What is added is the one token the shell knows its window by
 * (shell/index.html). The setting is the whole app's, so a previewed page sees that token too:
 * otherwise it reads as Chrome. */
export function appUserAgent(fallback: string, appName: string, version: string): string {
  const drop = (ua: string, product: string) =>
    ua.replace(new RegExp(` ${product.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\S+`), "");
  return `${drop(drop(fallback, "Electron"), appName)} ${APP_UA_TOKEN}/${version}`;
}
