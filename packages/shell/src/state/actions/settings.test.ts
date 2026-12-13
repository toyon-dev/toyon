import { describe, expect, test } from "bun:test";
import type { AgentInfo, GithubState, Theme } from "@toyon/shared";
import { isItem } from "../../ui/menu.ts";
import { settingsItems } from "./settings.ts";

const theme = (id: string, name: string, kind: Theme["kind"]): Theme => ({ id, name, kind }) as Theme;

describe("the settings menu", () => {
  test("names each picker's current value and groups the slot overrides last", () => {
    const items = settingsItems(
      {
        themePrefs: { mode: "system", dark: "t-dark", light: "t-light" },
        themes: [theme("t-dark", "Night", "dark"), theme("t-light", "Day", "light")],
        systemDark: true,
        daylight: null,
        agents: [{ id: "claude", name: "Claude" } as AgentInfo],
        defaultAgent: "claude",
        chatSide: "left",
        blackGround: false,
        frame: "desk",
        keepAwake: null,
        github: { accounts: [], signIn: null },
      },
      { sock: null, dispatch: () => {} },
    );
    // the topic is the palette's word for the theme cluster, the menu's rule does that job there
    const line = (i: (typeof items)[number]) =>
      isItem(i) ? `${i.topic ? `${i.topic}: ` : ""}${i.label}${i.detail ? ` [${i.detail}]` : ""}` : "|";
    expect(items.map(line)).toEqual([
      "theme… [Night]",
      "theme: light or dark… [follow system]",
      "|",
      "default agent… [Claude]",
      "|",
      "chat side [left]",
      "|",
      "git name and email…",
      "GitHub… [not connected]",
      "|",
      "theme: import a VS Code theme…",
      "theme: rescan editor themes",
      "|",
      "theme: dark slot override… [Night]",
      "theme: light slot override… [Day]",
    ]);
    expect(
      items
        .filter(isItem)
        .filter((i) => i.sub)
        .map((i) => i.id),
    ).toEqual(["theme", "appearance", "agent", "git-identity", "github", "theme-dark", "theme-light"]);
  });

  test("the keep-awake line shows where the daemon has it, naming the current value", () => {
    const row = (keepAwake: "use" | "always" | "off" | null) =>
      settingsItems(
        {
          themePrefs: { mode: "system", dark: "t-dark", light: "t-light" },
          themes: [],
          systemDark: true,
          daylight: null,
          agents: [],
          defaultAgent: "claude",
          chatSide: "left",
          blackGround: false,
          frame: "desk",
          keepAwake,
          github: null,
        },
        { sock: null, dispatch: () => {} },
      )
        .filter(isItem)
        .find((i) => i.id === "keep-awake");
    expect(row(null)).toBeUndefined();
    expect(row("use")?.detail).toBe("while in use");
    expect(row("always")?.detail).toBe("always");
    expect(row("off")?.detail).toBe("off");
  });

  test("the GitHub line names the account, and is not there where the daemon offers no sign-in", () => {
    const dispatched: unknown[] = [];
    const row = (github: GithubState | null) =>
      settingsItems(
        {
          themePrefs: { mode: "system", dark: "t-dark", light: "t-light" },
          themes: [],
          systemDark: true,
          daylight: null,
          agents: [],
          defaultAgent: "claude",
          chatSide: "left",
          blackGround: false,
          frame: "desk",
          keepAwake: null,
          github,
        },
        { sock: null, dispatch: (a) => dispatched.push(a) },
      )
        .filter(isItem)
        .find((i) => i.id === "github");
    expect(row(null)).toBeUndefined();
    const octocat = { host: "github.com", login: "octocat", name: null, email: "1+octocat@users.noreply.github.com" };
    const work = { host: "github.acme.com", login: "ada", name: null, email: null };
    expect(row({ accounts: [], signIn: null })?.detail).toBe("not connected");
    // a sign-in under way is not an account yet
    const code = {
      kind: "code",
      host: "github.com",
      code: "WDJB-MJHT",
      url: "https://github.com/login/device",
    } as const;
    expect(row({ accounts: [], signIn: code })?.detail).toBe("not connected");
    const signedIn = row({ accounts: [octocat], signIn: null });
    expect(signedIn?.detail).toBe("octocat");
    // a second host is counted, not named
    expect(row({ accounts: [octocat, work], signIn: null })?.detail).toBe("octocat +1");
    // the sign-in is in the name and email panel, under the fields it fills
    signedIn?.onClick();
    expect(dispatched).toEqual([{ a: "open", overlay: { kind: "git-identity" } }]);
  });

  test("the OLED black line is the phone's alone, beside the chat side, and flips on press", () => {
    const dispatched: unknown[] = [];
    const items = (frame: "desk" | "phone", blackGround: boolean) =>
      settingsItems(
        {
          themePrefs: { mode: "system", dark: "t-dark", light: "t-light" },
          themes: [],
          systemDark: true,
          daylight: null,
          agents: [],
          defaultAgent: "claude",
          chatSide: "left",
          blackGround,
          frame,
          keepAwake: null,
          github: null,
        },
        { sock: null, dispatch: (a) => dispatched.push(a) },
      ).filter(isItem);
    expect(items("desk", true).find((i) => i.id === "black-ground")).toBeUndefined();
    const on = items("phone", true);
    const row = on.find((i) => i.id === "black-ground");
    expect(row?.label).toBe("OLED black");
    expect(row?.detail).toBe("on");
    expect(on.map((i) => i.id).indexOf("black-ground")).toBe(on.map((i) => i.id).indexOf("chat-side") + 1);
    expect(items("phone", false).find((i) => i.id === "black-ground")?.detail).toBe("off");
    row?.onClick();
    expect(dispatched).toEqual([{ a: "toggle-black-ground" }]);
  });
});
