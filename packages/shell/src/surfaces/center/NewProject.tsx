import { projectNameError } from "@toyon/shared";
import { useEffect, useRef, useState } from "react";
import { machineChoices, moveNewProject } from "../../state/actions/machine.ts";
import { initProject, openProject } from "../../state/actions/project.ts";
import { useDispatch, useMachine, useMachines, useOtherMachines, useSock, useStore } from "../../state/context.tsx";
import { NEW_PROJECT_BOX, type NewProjectState } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { Field } from "../../ui/Field.tsx";
import { useOnChange } from "../../ui/hooks.ts";
import { useContextMenu } from "../../ui/menu.ts";
import { tip } from "../../ui/Tooltip.tsx";
import { View } from "../../ui/View.tsx";
import { Composer } from "../chat/Composer.tsx";
import { destination, expandHome, folderName, splitTypedPath } from "../overlays/projectPicker.ts";

/** how long the name sits still before the project asks whether a folder by that name is already there */
const ASK_AFTER_MS = 150;

/** enough of an email for git to label work with; git itself checks nothing */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** the name is sized to what is in it, with room to start typing in: a title with its folder beside
 * it, rather than a field stretched across the project with the folder pushed to the far edge */
const NAME_MIN = 14;

/**
 * The new project: a title, where it goes, and at the foot the box its first message is written
 * in. Written rather than filled in, so no heading, labels or boxes above the title; the box is
 * the composer itself, so the agent, model and effort are its chips, and return makes the project
 * and sends what was written as its first message.
 *
 * Nothing is made until return: making one takes a tenth of a second, and making it earlier would
 * leave a folder behind for every name thought better of. A folder picked in Finder as the
 * location decides the rest: an ordinary folder is the location, an empty one becomes the
 * project, and one that is already a project is offered for opening. A folder picked to open is
 * opened as it is: a project as that project, anything else as a new one started where it is,
 * with its files in the first commit. Git's name and email sit under the title when git has none,
 * since they are asked once ever and are not what this project is about.
 *
 * With more than one machine listed, the machine it is made on is said ahead of the folder, and
 * pressing it lists the others. Everything here is one daemon's (the folder, the name already
 * taken, git's identity, the box and its agent), so choosing another machine brings that machine
 * on screen with this view open on it rather than pointing parts of this one at another daemon.
 */
export function NewProject({ project }: { project: NewProjectState }) {
  const dispatch = useDispatch();
  const sock = useSock();
  const machines = useMachines();
  const here = useMachine();
  // read through the others' names too, so the name here follows one that arrives late (two
  // machines saying one name are told apart by their addresses)
  const severalMachines = useOtherMachines().length > 0;
  const cm = useContextMenu("new-project");
  const repos = useStore((s) => s.repos);
  const home = useStore((s) => s.home);
  // a Finder dialog opens on the daemon's Mac, which a phone is never the screen of: it walks the
  // folders in the page instead
  const canAskFinder = useStore((s) => s.folderDialog && s.frame === "desk");
  const knowsIdentity = useStore((s) => s.gitIdentity);
  const asking = useStore((s) => s.choosingFolder);
  const chosen = useStore((s) => s.chosenFolder);
  const paths = useStore((s) => s.paths);
  const [identity, setIdentity] = useState({ name: "", email: "" });
  /** a folder picked as the location that is already a project */
  const [existing, setExisting] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const { mode, name, parent } = project;
  const clone = mode === "clone";
  const inPlace = mode === "init";
  const editing = project.phase === "editing";
  const typed = name.trim();
  // a folder made the project where it stands keeps the name it already has, spaces and all; an empty
  // field is where the project starts, not a mistake to flag
  const nameError = inPlace || !typed ? null : projectNameError(name);
  const dest = !inPlace && typed && !nameError ? destination(parent, typed) : null;
  const where = folderName(parent, home);
  const taken = dest !== null && paths.query === dest && paths.target?.exists === true;
  // a clone brings its own commits, so only a create or an init needs git to know who is making it
  const askIdentity = !knowsIdentity && !clone;
  // both may stay blank: the daemon labels a project made here with the account's own. An email
  // that was started still has to be one.
  const identityOk = !askIdentity || identity.email.trim() === "" || EMAIL.test(identity.email.trim());
  const typedIdentity = {
    ...(identity.name.trim() ? { name: identity.name.trim() } : {}),
    ...(identity.email.trim() ? { email: identity.email.trim() } : {}),
  };
  // why return cannot make it yet, said under the box on the press
  const why = !editing
    ? null
    : existing
      ? "the folder you chose is already a project: open it, or choose another"
      : !inPlace && !typed
        ? "name the project first"
        : (nameError ??
          (taken
            ? `${where} already has a folder called ${typed}`
            : !identityOk
              ? "that email is not an address"
              : null));

  // whether a folder by that name is already there, asked once the name stops changing
  useEffect(() => {
    if (!dest) return;
    const timer = setTimeout(() => sock?.send({ t: "browse-path", path: dest }), ASK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [dest, sock]);

  // back from a refused create, or from the first-run screen: the keyboard goes back to the name
  useOnChange([project.phase], () => {
    if (project.phase === "editing") nameRef.current?.focus();
  });

  // the daemon's refusal of the last create, under the box that asked; the next keystroke answers it
  useOnChange([project.error], () => {
    if (project.error) dispatch({ a: "notice", id: NEW_PROJECT_BOX, text: project.error });
  });

  const deps = { sock, dispatch };

  const submit = () => {
    if (why || !editing) return;
    // what is in the box rides on the pending open and goes from the new project's own box (see
    // settleView)
    dispatch({ a: "new-project-set", v: { phase: "creating" } });
    openProject(deps, {
      t: "create-repo",
      mode,
      parent: parent.trim(),
      name: typed,
      ...(clone && project.url ? { url: project.url, ...(project.branch ? { branch: project.branch } : {}) } : {}),
      ...(askIdentity && (typedIdentity.name || typedIdentity.email) ? { identity: typedIdentity } : {}),
    });
  };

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
    // the dialog had the keyboard, and the name is where it goes back to
    if (!picked) {
      nameRef.current?.focus();
      return;
    }
    if (asking === "open") {
      if (picked.kind === "project") openFolder(picked.path);
      // a folder that is no project yet becomes one where it is, opened at once when git can
      // commit; with no identity yet the form takes it over, since that is where the name and
      // email are asked
      else if (askIdentity) becomeProject(picked.path);
      else initProject(deps, picked.path);
      return;
    }
    setExisting(picked.kind === "project" ? picked.path : null);
    if (picked.kind === "project") return;
    // an empty folder becomes the project itself, except for a clone, which needs one not there yet
    if (picked.kind === "empty" && !clone) {
      becomeProject(picked.path);
      return;
    }
    dispatch({ a: "new-project-set", v: { mode: clone ? "clone" : "create", parent: picked.path } });
    nameRef.current?.focus();
  });

  // a folder that is already a project carries the way in; the rest are words
  const hint = inPlace
    ? "the folder you chose becomes the project"
    : existing
      ? null
      : taken
        ? `${where} already has a folder called ${typed}`
        : nameError;

  return (
    <View
      anchor="line"
      // the box at the foot is the composer itself, so what is chosen under it (the agent, its model,
      // the effort) is chosen where every other first message chooses it, and what is typed and
      // attached waits in the view's own box until the project exists
      foot={
        <div className="composer view-foot">
          <Composer active={null} project={{ name: typed, why, busy: !editing, create: submit }} />
        </div>
      }
    >
      {clone && (
        <p className="new-project-url">
          {project.url}
          {project.branch && <span className="hint"> on {project.branch}</span>}
        </p>
      )}

      <div className="form-head">
        {inPlace ? (
          <p className="form-title">{name}</p>
        ) : (
          <Field
            ref={nameRef}
            bare
            font="lead"
            className="new-project-field"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            value={name}
            placeholder="Project name"
            disabled={!editing}
            // the box follows what is in it, so the folder beside it stays beside it rather than
            // being pushed to the far edge of a field stretched across the project
            style={{ width: `${Math.max(name.length + 1, NAME_MIN)}ch` }}
            onChange={(e) => dispatch({ a: "new-project-set", v: { name: e.target.value } })}
            // enter in a title goes to the body, the way it does in anything else with a title
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              dispatch({ a: "focus-chat" });
            }}
          />
        )}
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
          <span className="new-project-parent" {...tip(parent)}>
            {where}
          </span>
          <IconButton
            icon="folder"
            label={canAskFinder ? "Choose in Finder" : "Choose a folder"}
            className="new-project-folder"
            on={asking === "location"}
            disabled={!editing}
            onClick={() => choose("location")}
          />
        </span>
      </div>

      {hint && <p className="hint">{hint}</p>}
      {existing && (
        <p className="hint">
          the folder you chose is already a project:{" "}
          <Button variant="inline" autoFocus onClick={() => openFolder(existing)}>
            open it
          </Button>
          , or choose another
        </p>
      )}

      {/* under the title rather than in the box: this is asked once ever, and it is about git
          rather than about the project being written here */}
      {askIdentity && (
        <>
          <div className="new-project-identity">
            <Field
              size="md"
              font="ui"
              rule
              value={identity.name}
              placeholder="Your name"
              autoComplete="name"
              disabled={!editing}
              onChange={(e) => setIdentity({ ...identity, name: e.target.value })}
            />
            <Field
              size="md"
              font="ui"
              rule
              type="email"
              value={identity.email}
              placeholder="Email"
              autoComplete="email"
              disabled={!editing}
              onChange={(e) => setIdentity({ ...identity, email: e.target.value })}
            />
          </div>
          <p className="hint">git labels the work you save with these; left blank, it uses this Mac's account</p>
        </>
      )}

      {!clone && editing && (
        <Button tone="quiet" className="new-project-open" onClick={() => choose("open")}>
          or open a folder you already have
        </Button>
      )}
    </View>
  );
}
