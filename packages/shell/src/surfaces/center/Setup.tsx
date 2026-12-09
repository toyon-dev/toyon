import {
  type ConfigFileKind,
  configFileKind,
  configSibling,
  DEFAULT_LAND_ROUTE,
  DEFAULT_MERGE_METHOD,
  isOwned,
  keepsCopiesApart,
  LAND_ROUTES,
  type LandRoute,
  landPolicy,
  MERGE_METHODS,
  type MergeMethod,
  methodToWrite,
  PR_MERGERS,
  type PrMerger,
  type RepoInfo,
  type RunProc,
} from "@toyon/shared";
import { Fragment, useEffect, useState } from "react";
import { useSock, useStore, useStoreInstance } from "../../state/context.tsx";
import { openSource } from "../../state/openSource.ts";
import { trunkOf } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { ChipPicker } from "../../ui/ChipPicker.tsx";
import { Field, TextArea } from "../../ui/Field.tsx";
import { FormRow } from "../../ui/FormRow.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { tip } from "../../ui/Tooltip.tsx";
import { View } from "../../ui/View.tsx";
import { keepApartPrompt, setupFixPrompt } from "./fixPrompt.ts";
import { entryParts, type From, type ProcRest, runEntries, SHARING, startLine, tierHint } from "./setupHints.ts";

/** `from`: who runs it, as the file says it (`auto` when the file says nothing: main runs it when
 * Toyon can place its files). `rest` is what else the file's long form carries, written back as
 * it was. */
type Proc = { id: number; name: string; cmd: string; from: From; rest: ProcRest };

/** rows are added and removed while the form is open, so each carries an identity of its own */
let nextProcId = 1;
const proc = (name: string, cmd: string, from: From = "auto", rest: Proc["rest"] = {}): Proc => ({
  id: nextProcId++,
  name,
  cmd,
  from,
  rest,
});
/** a row from the file's entry, whichever form it took */
function procOf(name: string, entry: RunProc | string): Proc {
  const { cmd, from, rest } = entryParts(entry);
  return proc(name, cmd, from, rest);
}

/** committed or kept local: the one setup answer that is about the file rather than the project.
 * Said as the outcome, since the file names alone (settings.json, settings.local.json) do not say
 * which of them git will list. */
const FILE_KINDS: { id: ConfigFileKind; label: string; description: string }[] = [
  { id: "shared", label: "committed", description: "in the repo; everyone who opens it gets these settings" },
  { id: "local", label: "kept local", description: "in a file git never sees; for when only you use Toyon here" },
];

const AGENT_TIP = "The agent reads the repo and writes the settings file; the daemon picks it up as soon as it lands";

/** shown in place of the preview while a repo's detected config is unconfirmed: nothing is
 * spawned for its worktrees until the person says how the project installs and starts.
 *
 * The first time it is a question and its answer in one line: what `start` will run, read from the
 * detector's guess, with the form that holds it folded behind `settings`. The detector has usually
 * found the commands, and a person who has not is better served by the agent than by seven rows to
 * fill in, so the two moves are the two buttons: `start`, and the agent, which leads when there is
 * nothing to start. Whether the guess works is found by running it; a server that does not come
 * up says so where the preview would be, with the agent and this form one press away. Reopened
 * for a configured repo it is the form, since editing is what it was opened for. */
export function Setup({ repo, onClose }: { repo: RepoInfo; onClose?: () => void }) {
  const sock = useSock();
  const store = useStoreInstance();
  const clientId = useStore((s) => s.clientId);
  // the repo's main checkout, whose files the pane opens and whose settings the daemon watches: a
  // row of its own while the repo is unconfirmed (no spare stands in for it yet), which is when
  // the pane is forced; reopened later, the trunk still names its record for the files
  const main = useStore((s) => s.rows.find((r) => isOwned(r) && r.id === trunkOf(s, repo.id)?.id) ?? null);
  const trunkId = useStore((s) => trunkOf(s, repo.id)?.id ?? null);
  // reopened for a configured repo: esc leaves it, the way every other overlay does
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // read once: the form remounts on a fresh guess (see Center), so mount is the guess
  const [guessed] = useState(() => Object.keys(repo.config.run).length > 0);
  const [procs, setProcs] = useState<Proc[]>(() => {
    const detected = Object.entries(repo.config.run).map(([name, entry]) => procOf(name, entry));
    return detected.length > 0 ? detected : [proc("web", "")];
  });
  const [install, setInstall] = useState(() => (repo.config.setup ?? []).join("\n"));
  const [teardown, setTeardown] = useState(() => (repo.config.teardown ?? []).join("\n"));
  const [check, setCheck] = useState(() => repo.config.check ?? "");
  // how work lands: the route only matters with somewhere to push, the method always
  const [land, setLand] = useState<LandRoute>(() => landPolicy(repo.config).land);
  // who merges the pull request: one answer of three, and the command where it is a command
  const [merger, setMerger] = useState<PrMerger>(() => {
    const policy = landPolicy(repo.config);
    return policy.mergeWith ? "command" : policy.automerge ? "github" : "you";
  });
  const [mergeWith, setMergeWith] = useState(() => repo.config.land?.mergeWith ?? "");
  const [merge, setMerge] = useState<MergeMethod | "default">(() => landPolicy(repo.config).merge ?? "default");
  // which file of the pair the save writes. The daemon's default is already in `configFile`:
  // the file that is there, else committed in a project toyon made and local in one that was
  // opened, where a team that does not use toyon should never find a file it did not ask for.
  const [kind, setKind] = useState<ConfigFileKind>(() => configFileKind(repo.configFile));
  // the form, behind `settings` until asked for; what is typed in it stays when it folds again
  const [open, setOpen] = useState(!!onClose);
  const file = configSibling(repo.configFile, kind);
  // the route row is only drawn with an origin, so without one the PR route is never in force
  const onPr = !!repo.remote && land === "pr";
  // the command stands where GitHub's merge would, so the merge row asks for it and not a method
  const byCommand = onPr && merger === "command";
  const multi = procs.length > 1;
  const canStart = procs.some((p) => p.name.trim() && p.cmd.trim());
  // the agent's button is there until the repo is confirmed: it leads while there is nothing to
  // start, and stands quiet beside `start` once there is
  const askable = !!main && !onClose;
  const agent = askable ? main : null;
  const agentLeads = askable && !canStart;

  const edit = (i: number, patch: Partial<Proc>) => setProcs(procs.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  const lines = (text: string) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  const setupLines = () => lines(install);
  const teardownLines = () => lines(teardown);
  // keys the pane does not edit (preview) survive a hand-written file; a value at its
  // default leaves the file rather than being written out, so the file stays as short as it was
  const edited = (): typeof repo.config => {
    const { check: _check, land: _land, teardown: _teardown, ...rest } = repo.config;
    const route = repo.remote ? land : DEFAULT_LAND_ROUTE;
    // a command picked and left empty is nobody's answer: the file says nothing, which is "you"
    const command = route === "pr" && merger === "command" ? mergeWith.trim() : "";
    // the command decides how the commits arrive, so a method beside it would promise nothing
    const method = command ? undefined : methodToWrite(route, merge, repo.config.land?.method);
    const landing = {
      ...(route !== DEFAULT_LAND_ROUTE ? { route } : {}),
      ...(route === "pr" && merger === "github" ? { automerge: true } : {}),
      ...(command ? { mergeWith: command } : {}),
      ...(method ? { method } : {}),
    };
    return {
      ...rest,
      setup: setupLines(),
      ...(teardownLines().length > 0 ? { teardown: teardownLines() } : {}),
      ...(check.trim() ? { check: check.trim() } : {}),
      ...(Object.keys(landing).length > 0 ? { land: landing } : {}),
    };
  };
  const start = () => {
    sock?.send({
      t: "confirm-config",
      repoId: repo.id,
      config: {
        ...edited(),
        run: runEntries(procs),
      },
      kind,
    });
    onClose?.();
  };
  // a library, a CLI, a backend with no HTTP server: nothing to preview, everything else works.
  // Confirmed with no procs so the pane stops asking and the worktrees get their agents.
  const nothingToRun = () => {
    sock?.send({ t: "confirm-config", repoId: repo.id, config: { ...edited(), run: {} }, kind });
    onClose?.();
  };
  // in a worktree, like any other work: a settings file written there is adopted while the repo is
  // unconfirmed, and a fix to the code itself (a server that ignores PORT) lands with its branch
  const askAgent = () =>
    sock?.send({
      t: "create-worktree",
      clientId,
      repoId: repo.id,
      prompt: setupFixPrompt(repo, file, { setup: setupLines(), run: runEntries(procs) }),
    });
  // the tree names a database or a compose stack, and nothing in the form names the worktree: the
  // copies will share it, migrations included. Toyon cannot write the recipe (it does not know
  // what a database is), so the line says what will happen and hands the writing to the agent.
  const services = repo.services;
  const apart =
    [install, teardown, ...procs.flatMap((p) => [p.cmd, ...(p.rest.setup ?? []), ...(p.rest.teardown ?? [])])].some(
      (c) => c.includes("TOYON_WORKTREE"),
    ) || keepsCopiesApart(repo.config);
  const sharedWhat = services
    ? [
        services.envUrl ? `the database at ${services.envUrl.name} in ${services.envUrl.file}` : null,
        services.compose ? `the stack in ${services.compose}` : null,
      ]
        .filter(Boolean)
        .join(" and ")
    : "";
  const shared = procs.filter((p, i) => i > 0 && p.from !== "copy" && p.name.trim()).map((p) => p.name.trim());
  const askApart = () =>
    services &&
    sock?.send({
      t: "create-worktree",
      clientId,
      repoId: repo.id,
      prompt: keepApartPrompt(repo, file, services, shared),
    });

  const serves = procs.some((p) => p.rest.view !== "terminal");
  const said = startLine(lines(install), procs);
  const procRow = (p: Proc, i: number) => (
    <div className="setup-proc" key={p.id}>
      {multi && (
        <Field
          size="md"
          rule
          className="setup-name"
          value={p.name}
          placeholder="name"
          {...tip("Process name, shown in the status bar")}
          onChange={(e) => edit(i, { name: e.target.value })}
        />
      )}
      <Field
        size="md"
        rule
        className="setup-cmd"
        value={p.cmd}
        placeholder="npm run dev"
        onChange={(e) => edit(i, { cmd: e.target.value })}
      />
      {multi && <IconButton icon="close" label="Remove" onClick={() => setProcs(procs.filter((_, j) => j !== i))} />}
      {/* who runs it, under its line: main for everyone by default when Toyon can place its files,
          and the file's word when it has one; the hint says what the saved file comes to */}
      {/* a terminal command is every worktree's own by the file's word, so there is nothing to
          choose: the line says where it shows */}
      {p.rest.view === "terminal" && (
        <div className="setup-source">
          <span className="hint">shown in a terminal</span>
        </div>
      )}
      {multi && i > 0 && p.rest.view !== "terminal" && (
        <div className="setup-source">
          <ChipPicker<From>
            className="form-pick"
            answer
            value={p.from}
            options={SHARING}
            onChange={(from) => edit(i, { from })}
            hint="whether main runs it once for every worktree"
            placeholder="who runs it"
          />
          {(() => {
            const hint = tierHint(p.name, p.cmd, p.from, repo);
            return hint ? <span className="hint">{hint}</span> : null;
          })()}
        </div>
      )}
    </div>
  );

  // a library, a CLI run by hand, a backend with no page: the project is set up with nothing to run
  const noServer = (
    <Button
      {...tip("This project has no dev server: chat, changes and the terminal work, the preview stays empty")}
      onClick={nothingToRun}
    >
      no dev server
    </Button>
  );
  // one primary, and it is the one that fits the form: the agent while there is nothing to start,
  // start once there is a command. A swap, since a disabled start beside the agent was a button
  // with nothing to say.
  const lead =
    agent && agentLeads ? (
      <Button variant="outline" size="lg" disabled={agent.agent !== "idle"} {...tip(AGENT_TIP)} onClick={askAgent}>
        let the agent work it out
      </Button>
    ) : (
      <Button
        variant="outline"
        size="lg"
        disabled={!canStart}
        {...(onClose ? tip("Restarts every worktree of this repo. Other keys in the file are kept.") : {})}
        onClick={start}
      >
        {onClose ? "save + restart" : "start"} <Icon name="forward" className="icon-inline" />
      </Button>
    );

  return (
    <View>
      <p className="form-title">how does {repo.name} start?</p>
      {services && !apart && (
        <p className="hint setup-shared-note">
          Worktrees will share {sharedWhat}, migrations included.{" "}
          <Button variant="inline" disabled={!main} onClick={askApart}>
            ask the agent to keep them apart
          </Button>
        </p>
      )}
      {open ? (
        <>
          <FormRow label="install" hint="once per new worktree; one command per line">
            <TextArea
              size="md"
              rule
              rows={Math.max(1, install.split("\n").length)}
              value={install}
              placeholder="bun install"
              onChange={(e) => setInstall(e.target.value)}
            />
          </FormRow>

          <FormRow label="remove" hint="once when a worktree goes, before its directory does; one command per line">
            <TextArea
              size="md"
              rule
              rows={Math.max(1, teardown.split("\n").length)}
              value={teardown}
              placeholder='dropdb --if-exists "app_$TOYON_WORKTREE"'
              onChange={(e) => setTeardown(e.target.value)}
            />
          </FormRow>

          <FormRow label="check" hint="runs after each of the agent's turns; the work lands only when it passes">
            <Field
              size="md"
              rule
              value={check}
              placeholder="bun run check"
              onChange={(e) => setCheck(e.target.value)}
            />
          </FormRow>

          {/* one route per repo: the land word everywhere does this. Without an origin there is only
          landing here, so the row would be a choice of one. On the PR route a second chip says who
          presses merge: one answer of a few, so a chip like its neighbours and not a switch. */}
          {repo.remote && (
            <FormRow label="land" hint="where a worktree's finished work goes; one way per repo">
              <div className="form-picks">
                <ChipPicker<LandRoute>
                  className="form-pick"
                  answer
                  value={land}
                  options={LAND_ROUTES.map((r) => ({ id: r.id, label: r.name, description: r.description }))}
                  onChange={setLand}
                  hint="where the work goes"
                  placeholder="where work lands"
                />
                {onPr && (
                  <ChipPicker<PrMerger>
                    answer
                    value={merger}
                    options={PR_MERGERS.map((m) => ({ id: m.id, label: m.name, description: m.description }))}
                    onChange={setMerger}
                    hint="who merges the pull request"
                    placeholder="who merges it"
                  />
                )}
              </div>
            </FormRow>
          )}

          {/* unset shows as what it does: a rebase here. On GitHub unset follows the repo's own
          allowed methods, which is none of the three, so there it is a row of its own. */}
          {byCommand && (
            <FormRow
              label="merge"
              hint="the command that lands the pull request; it runs in the worktree once the pull request is open, without waiting on GitHub's checks"
            >
              <Field
                size="md"
                rule
                value={mergeWith}
                placeholder="gh pr merge --admin --squash"
                onChange={(e) => setMergeWith(e.target.value)}
              />
            </FormRow>
          )}
          {!byCommand && (
            <FormRow
              label="merge"
              hint={
                onPr
                  ? "how GitHub merges the pull request; only what the repo allows"
                  : "how the commits arrive on main"
              }
            >
              <div className="form-picks">
                <ChipPicker<MergeMethod | "default">
                  className="form-pick"
                  answer
                  value={merge === "default" && !onPr ? DEFAULT_MERGE_METHOD : merge}
                  options={[
                    ...(onPr
                      ? [
                          {
                            id: "default" as const,
                            label: "what the repo allows",
                            description:
                              "the repo's allowed methods on GitHub: squash, else a merge commit, else rebase",
                          },
                        ]
                      : []),
                    ...MERGE_METHODS.map((m) => ({ id: m.id, label: m.name, description: m.description })),
                  ]}
                  onChange={setMerge}
                  hint="how the commits arrive on main"
                  placeholder="how the commits arrive"
                />
              </div>
            </FormRow>
          )}

          {/* one row for every command, each with what is its own under it, and one line closing the
          list: the way to add to it where the next command would start, and what is true of every
          command at the line's far end. The row's own markup rather than FormRow, whose label
          names one control: this row holds a list of them. */}
          <div className="form-row">
            <span className="form-label">start</span>
            <div className="form-control">
              <div className="setup-procs">{procs.map(procRow)}</div>
              {/* a repo with one command has nothing to share: said where a second one's chip would be */}
              {!multi && <span className="hint">one command: every worktree runs its own</span>}
              <div className="setup-close">
                <Button tone="quiet" className="form-pick" onClick={() => setProcs([...procs, proc("", "")])}>
                  <Icon name="plus" className="icon-inline" /> another process
                </Button>
                <span className="hint">
                  {/* true of every server, and of no terminal command: said while there is a server */}
                  {serves && (
                    <>
                      must listen on <code {...tip("Toyon sets a different port for each worktree")}>$PORT</code>
                    </>
                  )}
                  {/* where the guess came from, and the way to it: the file opens in the editor pane
                  under this view, so the script the person meant is a copy and a paste away */}
                  {repo.guess && trunkId && (
                    <>
                      {serves ? " · from " : "from "}
                      <Button
                        variant="inline"
                        mono
                        {...tip(`open ${repo.guess} in the editor pane`)}
                        onClick={() => openSource(store, sock, trunkId, repo.guess ?? "", 1)}
                      >
                        {repo.guess}
                      </Button>
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>

          {/* the file the save writes, the way the new-project form shows the folder it makes; the
          repo is named in the title, so the path is only the file. The chip is the one choice
          about that file and the name after it is what the choice comes to, so the two read as one
          phrase, "kept local, .toyon/settings.local.json", with what it means for the repo under. */}
          <FormRow label="file" hint={FILE_KINDS.find((k) => k.id === kind)?.description}>
            <div className="form-picks">
              <ChipPicker<ConfigFileKind>
                className="form-pick"
                answer
                value={kind}
                options={FILE_KINDS}
                onChange={setKind}
                hint="whether the settings file is committed with the repo or kept out of git"
                placeholder="committed or kept local"
              />
              <span className="form-sign">{file}</span>
            </div>
          </FormRow>
        </>
      ) : (
        // the answer to the title, read rather than filled in: the commands `start` will run, and
        // the file the guess came from, which opens beside this view. With nothing to run there is
        // no line: the button under the title already says what happens next.
        said.length > 0 && (
          <p className="setup-guess">
            {said.map((p) => (
              <Fragment key={`${p.join}${p.cmd}`}>
                {p.join}
                <code>{p.cmd}</code>
              </Fragment>
            ))}
            {repo.guess && trunkId && (
              <span className="hint">
                {" · from "}
                <Button
                  variant="inline"
                  mono
                  {...tip(`open ${repo.guess} in the editor pane`)}
                  onClick={() => openSource(store, sock, trunkId, repo.guess ?? "", 1)}
                >
                  {repo.guess}
                </Button>
              </span>
            )}
          </p>
        )
      )}

      {onClose ? (
        // reopened, it is a form being edited: the ways out and the save close it at the far edge
        <div className="form-knobs setup-foot">
          <Button onClick={onClose}>cancel</Button>
          {noServer}
          {lead}
        </div>
      ) : (
        // the first time, the next move starts where the title does, and the form's fold keeps
        // the far edge to itself
        <div className="setup-moves setup-foot">
          {lead}
          {/* quiet beside `start`: the guess is a press away from running, and the agent is for
              the person who would rather have the repo read first */}
          {agent && !agentLeads && (
            <Button disabled={agent.agent !== "idle"} {...tip(AGENT_TIP)} onClick={askAgent}>
              let the agent work it out
            </Button>
          )}
          <span className="setup-aside">
            {/* an answer for the person filling the form in, so it is only there with the form:
                the agent says the same of a repo with nothing to run, and beside a guessed start
                command it read as a verdict on the repo */}
            {open && !guessed && noServer}
            {/* a word that says which way it goes, since a seat under it would read as one more
                answer */}
            <Button
              tone="quiet"
              className="setup-fold"
              aria-expanded={open}
              {...tip("Install, check, landing and the other commands, as the settings file will hold them")}
              onClick={() => setOpen(!open)}
            >
              {open ? "hide settings" : "settings"}
            </Button>
          </span>
        </div>
      )}
    </View>
  );
}
