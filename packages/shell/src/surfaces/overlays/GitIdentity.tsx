import { useRef, useState } from "react";
import { useDispatch, useSock, useStore } from "../../state/context.tsx";
import { filled, useGithubRow } from "../../state/github.ts";
import { Button } from "../../ui/Button.tsx";
import { GithubConnect } from "../../ui/GithubConnect.tsx";
import { useOnChange } from "../../ui/hooks.ts";
import { IdentityFields } from "../../ui/IdentityFields.tsx";
import { Overlay } from "../../ui/Overlay.tsx";
import { emailOk } from "../center/newProject.ts";

/** Git's name and email, set with no project being made: what every later save is labelled with.
 * The fields show what git holds, asked of the daemon as the panel opens, so the pair being
 * changed is the pair on screen. Where git has no name they start with the account's. The answer
 * arrives a moment after the panel, and fills only fields nobody has typed in or filled from
 * GitHub since. */
export function GitIdentity() {
  const dispatch = useDispatch();
  const sock = useSock();
  const known = useStore((s) => s.gitIdentity);
  const person = useStore((s) => s.person);
  const held = useStore((s) => s.gitHeld);
  const [identity, setIdentity] = useState({
    name: held?.name || (known ? "" : (person ?? "")),
    email: held?.email ?? "",
  });
  const touched = useRef(false);
  const edit = (next: { name: string; email: string }) => {
    touched.current = true;
    setIdentity(next);
  };
  useOnChange([], () => {
    sock?.send({ t: "read-git-identity" });
  });
  useOnChange([held], () => {
    if (!held || touched.current) return;
    setIdentity((was) => ({ name: held.name || was.name, email: held.email || was.email }));
  });
  const github = useGithubRow(true, (account) => {
    touched.current = true;
    setIdentity((was) => filled(was, account));
  });
  const name = identity.name.trim();
  const email = identity.email.trim();
  const ready = name !== "" && email !== "" && emailOk(email);
  const save = () => {
    if (!ready) return;
    sock?.send({ t: "set-git-identity", name, email });
    dispatch({ a: "close" });
  };
  return (
    <Overlay onClose={() => dispatch({ a: "close" })} boxClass="git-identity">
      <p className="git-identity-line">Your saves are labelled with these, in every project on this machine.</p>
      <IdentityFields name={identity.name} email={identity.email} onChange={edit} onEnter={save} />
      {github && <GithubConnect {...github} />}
      <div className="git-identity-foot">
        <Button variant="outline" size="md" tone="primary" disabled={!ready} onClick={save}>
          save
        </Button>
      </div>
    </Overlay>
  );
}
