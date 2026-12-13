import { candidateName, type GitSource, gitUrl, repoAddress } from "@toyon/shared";
import { useEffect, useState } from "react";
import { machineChoices, moveNewProject } from "../../state/actions/machine.ts";
import { initProject, openProject } from "../../state/actions/project.ts";
import { useDispatch, useMachine, useMachines, useOtherMachines, useSock, useStore } from "../../state/context.tsx";
import { useGithubRow } from "../../state/github.ts";
import { useLocalField } from "../../state/selectors.ts";
import { NEW_PROJECT_BOX, type NewProjectState } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { Field } from "../../ui/Field.tsx";
import { Float } from "../../ui/Float.tsx";
import { GithubConnect, type GithubConnectProps } from "../../ui/GithubConnect.tsx";
import { useOnChange } from "../../ui/hooks.ts";
import { IdentityFields } from "../../ui/IdentityFields.tsx";
import { useContextMenu } from "../../ui/menu.ts";
import type { Placement } from "../../ui/place.ts";
import { tip } from "../../ui/Tooltip.tsx";
import { View } from "../../ui/View.tsx";
import { Composer } from "../chat/Composer.tsx";
import { destination, expandHome, folderName, splitTypedPath } from "../overlays/projectPicker.ts";
import { baseName, freeName, nothingYet, whyNot } from "./newProject.ts";

/** how long a name sits still before the project asks whether a folder by that name is already there */
const ASK_AFTER_MS = 150;

/** under the word it opened from, its left edge on the word's */
const UNDER: Placement = { side: "bottom", align: "start", offset: 6, flip: "both", margin: 8 };
/** over the chip it opened from, at the box's far end: the box sits low and the chip ends its row */
const OVER: Placement = { side: "top", align: "end", offset: 6, flip: "both", margin: 8 };

/**
 * The new project: one box, the composer itself. What is written in it is the project's first
 * message, and the project is named from it, so nothing is asked before the box: a person who
 * has never made a project does not know what to call one they have not described yet. The name
 * the message gives shows as a chip in the box's own row, where it can be typed over and where
 * the folder it goes in is chosen. Return makes the project and sends what was written.
 *
 * Nothing is made until return: making one takes a tenth of a second, and making it earlier would
 * leave a folder behind for every name thought better of. A git address pasted into the box, or
 * alone in it at return, is a project to clone instead, read back above the box. A folder picked
 * in Finder as the location decides the rest: an ordinary folder is the location, an empty one
 * becomes the project, and one that is already a project is offered for opening. A folder picked
 * to open is opened as it is: a project as that project, anything else as a new one started where
 * it is, with its files in the first commit.
 *
 * While git has no name and email the page greets the person by the name on their account, and
 * that name opens the two. Neither is asked for: the daemon labels a project made here with the
 * account's own, and someone who has never used git is not stopped at a question about it.
 *
 * With more than one machine listed, the machine it is made on is said ahead of the folder, and
 * pressing it lists the others. Everything here is one daemon's (the folder, the name already
 * taken, git's identity, the box and its agent), so choosing another machine brings that machine
 * on screen with this view open on it rather than pointing parts of this one at another daemon.
 */
export function NewProject({ project }: { project: NewProjectState }) {
  const dispatch = useDispatch();
  const sock = useSock();
  const repos = useStore((s) => s.repos);
  const home = useStore((s) => s.home);
  // a Finder dialog opens on the daemon's Mac, which a phone is never the screen of: it walks the
  // folders in the page instead
  const canAskFinder = useStore((s) => s.folderDialog && s.frame === "desk");
  const knowsIdentity = useStore((s) => s.gitIdentity);
  const person = useStore((s) => s.person);
  const asking = useStore((s) => s.choosingFolder);
  const chosen = useStore((s) => s.chosenFolder);
  const paths = useStore((s) => s.paths);
  const draft = useLocalField(NEW_PROJECT_BOX, "draft");
  const attached = useLocalField(NEW_PROJECT_BOX, "attachments").length > 0;
  const [identity, setIdentity] = useState({ name: person ?? "", email: "" });
  const [panel, setPanel] = useState<"identity" | "name" | null>(null);
  // held by the page and not by the panel: a sign-in ends in a browser, usually with the panel
  // shut, and what it fills is what this page sends when the project is made
  const github = useGithubRow(panel === "identity", identity, setIdentity);
  /** a folder picked as the location that is already a project */
  const [existing, setExisting] = useState<string | null>(null);
  /** what is known of the folders asked about so far, by path: the answer to one question is the
   * only thing the daemon's reply holds, and anything else that asks writes over it */
  const [there, setThere] = useState<Record<string, boolean>>({});

  const { mode, parent } = project;
  const clone = mode === "clone";
  const inPlace = mode === "init";
  const editing = project.phase === "editing";
  const where = folderName(parent, home);
  // a clone brings its own commits, so only a create or an init is labelled with what git has
  const greeting = !knowsIdentity && !clone;

  const base = baseName(
    project,
    { draft, attached },
    clone && project.url ? (gitUrl(project.url)?.name ?? null) : null,
  );
  const name = inPlace ? base.name : freeName(base, (n) => there[destination(parent, n)]);
  const dest = !inPlace && name ? destination(parent, name) : null;
  const taken = dest !== null && there[dest] === true;
  const empty = nothingYet(project, name);
  const why = empty
    ? null
    : whyNot({
        page: project,
        name,
        typed: base.typed,
        taken,
        existing: !!existing,
        where,
        email: identity.email,
      });

  // whether a folder by that name is already there, asked once the name stops changing
  useEffect(() => {
    if (!dest || dest in there) return;
    const timer = setTimeout(() => sock?.send({ t: "browse-path", path: dest }), ASK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [dest, there, sock]);
  useOnChange([paths], () => {
    if (paths.query !== dest || !paths.target) return;
    const exists = paths.target.exists === true;
    setThere((known) => (known[paths.query] === exists ? known : { ...known, [paths.query]: exists }));
  });
  // a folder made or removed since is found out by asking again: what was learned is for this
  // stay on the page, in this folder
  useOnChange([parent, project.phase], () => setThere({}));

  // the daemon's refusal of the last create, under the box that asked; the next keystroke answers it
  useOnChange([project.error], () => {
    if (project.error) dispatch({ a: "notice", id: NEW_PROJECT_BOX, text: project.error });
  });

  const deps = { sock, dispatch };
  const toBox = () => dispatch({ a: "focus-chat" });

  const submit = () => {
    if (empty || why || !editing) return;
    // what is in the box rides on the pending open and goes from the new project's own box (see
    // settleView)
    dispatch({ a: "new-project-set", v: { phase: "creating" } });
    const typedName = identity.name.trim();
    const typed = {
      // the account's own name is what the daemon would write anyway
      ...(typedName && typedName !== person ? { name: typedName } : {}),
      ...(identity.email.trim() ? { email: identity.email.trim() } : {}),
    };
    openProject(deps, {
      t: "create-repo",
      mode,
      parent: parent.trim(),
      name,
      ...(clone && project.url ? { url: project.url, ...(project.branch ? { branch: project.branch } : {}) } : {}),
      ...(greeting && (typed.name || typed.email) ? { identity: typed } : {}),
    });
  };

  /** the page turned into a clone of `source`; the box is the message for it from here */
  const toClone = (source: GitSource, typed: string) => {
    setAddress(typed);
    dispatch({
      a: "new-project-set",
      v: { mode: "clone", url: source.url, ...(source.branch ? { branch: source.branch } : { branch: undefined }) },
    });
    dispatch({ a: "set-draft", id: NEW_PROJECT_BOX, text: "" });
  };
  /** the address as it was given, to hand back as it was: a page on a branch is not its clone URL */
  const [address, setAddress] = useState<string | null>(null);
  /** text arriving whole in the empty box: a git address is the project to clone, not a message */
  const pasted = (text: string): boolean => {
    const source = editing && mode === "create" ? repoAddress(text) : null;
    if (!source) return false;
    toClone(source, text.trim());
    return true;
  };
  /** backspace in the empty box of a clone: the address is text again, to be typed over */
  const back = (): boolean => {
    if (!editing || !clone || !project.url) return false;
    dispatch({ a: "new-project-set", v: { mode: "create", url: undefined, branch: undefined } });
    dispatch({ a: "set-draft", id: NEW_PROJECT_BOX, text: address ?? project.url });
    return true;
  };
  /** return: an address alone in the box becomes the clone first, shown before anything is fetched */
  const create = () => (pasted(draft) ? undefined : submit());

  const openFolder = (path: string) => {
    // registering a project the daemon already has adds nothing, so nothing would switch to it
    const known = repos.find((r) => r.path === expandHome(path, home));
    if (known) dispatch({ a: "activate-repo", id: known.id });
    else openProject(deps, { t: "register-repo", path });
  };

  /** the same folder as this form's project, for return to make once the rest is filled in */
  const becomeProject = (path: string) => {
    const at = splitTypedPath(path);
    dispatch({ a: "new-project-set", v: { mode: "init", parent: at.parent, name: at.name } });
  };

  const choose = (purpose: "location" | "open") => {
    if (canAskFinder) {
      dispatch({ a: "choosing-folder", v: purpose });
      sock?.send({ t: "choose-folder", start: parent, purpose });
    } else if (purpose === "location") {
      dispatch({ a: "open", overlay: { kind: "choose-folder" } });
    } else {
      dispatch({ a: "open", overlay: { kind: "projects", form: "disk" } });
    }
  };

  // The answer arrives as a store change, and only the control that asked acts on it. The flag is
  // cleared here rather than by the answer: cleared first, this would read it as not asked.
  useOnChange([chosen?.seq], () => {
    if (!asking || !chosen) return;
    dispatch({ a: "choosing-folder", v: false });
    const picked = chosen.folder;
    // the dialog had the keyboard, and the box is where it goes back to
    if (!picked) return toBox();
    if (asking === "open") {
      if (picked.kind === "project") openFolder(picked.path);
      else initProject(deps, picked.path);
      return;
    }
    setExisting(picked.kind === "project" ? picked.path : null);
    if (picked.kind === "project") return;
    // an empty folder becomes the project itself, except for a clone, which needs one not there yet
    if (picked.kind === "empty" && !clone) return becomeProject(picked.path);
    dispatch({ a: "new-project-set", v: { mode: clone ? "clone" : "create", parent: picked.path } });
    toBox();
  });

  const close = () => {
    setPanel(null);
    toBox();
  };
  const closeOn = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  const shown = identity.name.trim() || person;

  return (
    <View
      anchor="line"
      // the box is the composer itself, so what is chosen in it (the agent, its model, the effort)
      // is chosen where every other first message chooses it, and what is typed and attached
      // waits in the view's own box until the project exists
      box={
        <Composer
          active={null}
          project={{
            clone,
            empty,
            why,
            busy: !editing,
            create,
            open: () => choose("open"),
            back,
            pasted,
            chip: name && (
              <span className="new-project-chip">
                <Button
                  tone="chrome"
                  mono
                  on={panel === "name"}
                  disabled={!editing}
                  {...tip(`${clone ? "Cloned into" : "Made as"} ${dest ?? name}`)}
                  onClick={() => setPanel(panel === "name" ? null : "name")}
                >
                  {name}
                </Button>
                {panel === "name" && (
                  <Float
                    className="new-project-panel"
                    anchor="parent"
                    placement={OVER}
                    onDismiss={close}
                    onKey={closeOn}
                  >
                    <ProjectPlace project={project} name={name} worked={base.typed ? null : name} onDone={close} />
                    <WhereRow project={project} where={where} choosing={asking === "location"} choose={choose} />
                  </Float>
                )}
              </span>
            ),
          }}
        />
      }
    >
      {greeting && (
        <p className="form-title">
          {shown ? "Welcome, " : "Welcome"}
          {shown && (
            <span className="new-project-who">
              <Button
                variant="word"
                disabled={!editing}
                {...tip("Your name and email, for your saves")}
                onClick={() => setPanel(panel === "identity" ? null : "identity")}
              >
                {shown}
              </Button>
              {panel === "identity" && (
                <IdentityPanel
                  identity={identity}
                  disabled={!editing}
                  github={github}
                  onChange={setIdentity}
                  onClose={close}
                  onKey={closeOn}
                />
              )}
            </span>
          )}
        </p>
      )}
      {greeting && !shown && (
        <p className="new-project-who">
          <Button
            variant="inline"
            disabled={!editing}
            onClick={() => setPanel(panel === "identity" ? null : "identity")}
          >
            add your name
          </Button>
          {panel === "identity" && (
            <IdentityPanel
              identity={identity}
              disabled={!editing}
              github={github}
              onChange={setIdentity}
              onClose={close}
              onKey={closeOn}
            />
          )}
        </p>
      )}

      {clone && (
        <p className="new-project-url">
          {project.url}
          {project.branch && <span className="hint"> on {project.branch}</span>}
        </p>
      )}
      {inPlace && <p className="hint">the folder you chose becomes the project</p>}
      {existing && (
        <p className="hint">
          the folder you chose is already a project:{" "}
          <Button variant="inline" autoFocus onClick={() => openFolder(existing)}>
            open it
          </Button>
          , or choose another
        </p>
      )}
    </View>
  );
}

/** git's name and email, behind the name the page greets by: both may stay blank, and a GitHub
 * account fills both */
function IdentityPanel({
  identity,
  disabled,
  github,
  onChange,
  onClose,
  onKey,
}: {
  identity: { name: string; email: string };
  disabled: boolean;
  /** the GitHub row; null where the daemon does not offer the sign-in */
  github: GithubConnectProps | null;
  onChange: (v: { name: string; email: string }) => void;
  onClose: () => void;
  onKey: (e: KeyboardEvent) => void;
}) {
  return (
    <Float className="new-project-panel" anchor="parent" placement={UNDER} onDismiss={onClose} onKey={onKey}>
      <p className="new-project-panel-line">Your saves are labelled with these. You can leave them blank.</p>
      <IdentityFields
        name={identity.name}
        email={identity.email}
        disabled={disabled}
        onChange={onChange}
        onEnter={onClose}
      />
      {github && <GithubConnect {...github} disabled={disabled} />}
    </Float>
  );
}

/** The project's name, to type over. Cleared, or typed back to what the page worked out, it
 * follows the message again. A folder made the project where it stands keeps its name. */
function ProjectPlace({
  project,
  name,
  worked,
  onDone,
}: {
  project: NewProjectState;
  name: string;
  /** the name the page worked out, while the one shown is that one; null once it is typed */
  worked: string | null;
  onDone: () => void;
}) {
  const dispatch = useDispatch();
  const [text, setText] = useState(name);
  // the name the page would give with none typed: what an emptied field goes back to
  const [was] = useState(worked);
  if (project.mode === "init") return <p className="new-project-panel-line">{name}</p>;
  return (
    <Field
      size="md"
      font="ui"
      rule
      autoFocus
      spellCheck={false}
      autoComplete="off"
      value={text}
      placeholder="Project name"
      onChange={(e) => {
        const typed = e.target.value;
        setText(typed);
        // a name stepped past a taken folder (`recipe-app-2`) is still the page's own
        const own = was !== null && [was, candidateName(was, 1)].includes(typed.trim());
        dispatch({ a: "new-project-set", v: { name: own ? "" : typed } });
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        onDone();
      }}
    />
  );
}

/** where it goes: the machine it is made on when there are several, and the folder, read as its
 * own name with the path on hover and the way to change it */
function WhereRow({
  project,
  where,
  choosing,
  choose,
}: {
  project: NewProjectState;
  where: string;
  choosing: boolean;
  choose: (purpose: "location") => void;
}) {
  const machines = useMachines();
  const here = useMachine();
  // read through the others' names too, so the name here follows one that arrives late (two
  // machines saying one name are told apart by their addresses)
  const severalMachines = useOtherMachines().length > 0;
  const cm = useContextMenu("new-project");
  const canAskFinder = useStore((s) => s.folderDialog && s.frame === "desk");
  const editing = project.phase === "editing";
  return (
    <span className="new-project-where">
      {severalMachines && (
        <>
          <span className="hint">on</span>
          <Button
            variant="word"
            className="new-project-machine"
            disabled={!editing}
            {...cm.dropdown(() => machineChoices(machines, (origin) => moveNewProject(machines, origin)))}
          >
            {machines.displayName(here.origin)}
          </Button>
        </>
      )}
      <span className="hint">in</span>
      <span className="new-project-parent" {...tip(project.parent)}>
        {where}
      </span>
      <IconButton
        icon="folder"
        label={canAskFinder ? "Choose in Finder" : "Choose a folder"}
        className="new-project-folder"
        on={choosing}
        disabled={!editing}
        onClick={() => choose("location")}
      />
    </span>
  );
}
