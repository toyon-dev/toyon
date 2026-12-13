import { useState } from "react";
import { useDispatch, useSock, useStore } from "../../state/context.tsx";
import { filled, useGithubRow } from "../../state/github.ts";
import { Button } from "../../ui/Button.tsx";
import { GithubConnect } from "../../ui/GithubConnect.tsx";
import { IdentityFields } from "../../ui/IdentityFields.tsx";
import { Overlay } from "../../ui/Overlay.tsx";
import { emailOk } from "../center/newProject.ts";

/** Git's name and email, set with no project being made: what every later save is labelled with.
 * The shell is never told what git holds, only whether it holds a pair, so the fields start with
 * the account's name where git has none and empty where it has one to replace. */
export function GitIdentity() {
  const dispatch = useDispatch();
  const sock = useSock();
  const known = useStore((s) => s.gitIdentity);
  const person = useStore((s) => s.person);
  const [identity, setIdentity] = useState({ name: known ? "" : (person ?? ""), email: "" });
  const github = useGithubRow(true, (account) => setIdentity((was) => filled(was, account)));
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
      <IdentityFields name={identity.name} email={identity.email} onChange={setIdentity} onEnter={save} />
      {github && <GithubConnect {...github} />}
      <div className="git-identity-foot">
        <Button variant="outline" size="md" tone="primary" disabled={!ready} onClick={save}>
          save
        </Button>
      </div>
    </Overlay>
  );
}
