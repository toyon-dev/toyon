import { useRef } from "react";
import { Field } from "./Field.tsx";
import { useOnChange } from "./hooks.ts";
import "./identity-fields.css";

/** Git's name and email, side by side: what a person's saves are labelled with. The same two
 * fields wherever they are set, on a first project's page and from the palette afterwards. */
export function IdentityFields({
  name,
  email,
  disabled,
  onChange,
  onEnter,
}: {
  name: string;
  email: string;
  disabled?: boolean;
  onChange: (v: { name: string; email: string }) => void;
  /** return in either field: the two are done */
  onEnter?: () => void;
}) {
  const first = useRef<HTMLInputElement>(null);
  // after the panel holding them is on screen: a box still hidden cannot take the caret
  useOnChange([], () => {
    first.current?.focus();
    first.current?.select();
  });
  const done = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || !onEnter) return;
    e.preventDefault();
    onEnter();
  };
  return (
    <div className="identity-fields">
      <Field
        ref={first}
        size="md"
        font="ui"
        rule
        value={name}
        placeholder="Name"
        autoComplete="name"
        spellCheck={false}
        disabled={disabled}
        onChange={(e) => onChange({ name: e.target.value, email })}
        onKeyDown={done}
      />
      <Field
        size="md"
        font="ui"
        rule
        type="email"
        value={email}
        placeholder="Email"
        autoComplete="email"
        spellCheck={false}
        disabled={disabled}
        onChange={(e) => onChange({ name, email: e.target.value })}
        onKeyDown={done}
      />
    </div>
  );
}
